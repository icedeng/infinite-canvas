import { once } from "node:events";
import { json } from "node:stream/consumers";
import { createParser } from "eventsource-parser";
import { Router, type Response } from "express";
import { z } from "zod";
import { buildModelApiUrl } from "@infinite-canvas/model-runtime/script";
import { cloudTextScripts, type GenerationSubmission } from "@infinite-canvas/shared/wayvia";
import { config } from "./config.js";
import { connection, disconnected } from "./channels.js";
import { db, transaction } from "./db.js";
import { account, ApiError } from "./session.js";
import { operationSignal, upstream } from "./upstream.js";
import { checkGeneration } from "./quotas.js";
import { metrics } from "./operations.js";

export const models = Router();
const identity = z.object({
    groupId: z.string().min(1), model: z.string().min(1), scriptId: z.enum(cloudTextScripts),
    revision: z.number().int(), projectId: z.string().min(1).nullable(),
});
const text = identity.extend({
    reasoningEffort: z.enum(["auto", "low", "medium", "high", "xhigh"]),
    messages: z.array(z.object({
        role: z.enum(["system", "assistant", "user"]),
        content: z.union([z.string(), z.array(z.discriminatedUnion("type", [
            z.object({ type: z.literal("text"), text: z.string() }).strict(),
            z.object({ type: z.literal("image_url"), storageKey: z.string().min(1) }).strict(),
        ]))]),
    }).strict()).nonempty(),
}).strict();
const chat = identity.extend({
    body: z.object({
        model: z.string(), stream: z.boolean().optional(), messages: z.array(z.record(z.unknown())).optional(),
        input: z.array(z.record(z.unknown())).optional(), instructions: z.string().optional(),
        tools: z.array(z.object({ type: z.literal("function") }).passthrough()).optional(),
        tool_choice: z.unknown().optional(), parallel_tool_calls: z.boolean().optional(),
        reasoning: z.unknown().optional(), reasoning_effort: z.string().optional(),
        stream_options: z.object({ include_usage: z.boolean() }).optional(),
    }),
}).strict();

type TextRequest = z.infer<typeof text> | z.infer<typeof chat>;

// 只保留本轮用户输入，排除历史、系统指令、工具消息和内部上下文压缩请求。
function textSubmission(input: TextRequest, assets: WeakMap<object, string>): GenerationSubmission | null {
    if ("body" in input && !input.body.stream) return null;
    const messages = "body" in input ? (input.scriptId === "openai-text" ? input.body.input : input.body.messages) : input.messages;
    const content = messages?.filter(message => message.role === "user").at(-1)?.content;
    const parts = Array.isArray(content) ? content : [];
    const prompt = typeof content === "string" ? content : parts
        .filter(part => ["text", "input_text"].includes(part.type) && typeof part.text === "string")
        .map(part => part.text).join("\n");
    const references = parts.filter(part => assets.has(part)).map(part => assets.get(part)!);
    const effort = "body" in input
        ? input.body.reasoning_effort ?? z.object({ effort: z.string() }).safeParse(input.body.reasoning).data?.effort
        : input.reasoningEffort;
    return { prompt, references, options: effort ? { reasoningEffort: effort } : {} };
}

async function imageUrl(user: string, key: string, part: object, assets: WeakMap<object, string>) {
    const { rows: [asset] } = await db.query(`SELECT id,profile_id,object_key FROM canvas.visible_assets WHERE user_id=$1
        AND collection='images' AND storage_key=$2 AND object_key IS NOT NULL`, [user, key]);
    if (!asset || !process.env.CANVAS_S3_ORIGINS) throw new ApiError(422, "参考图片不可用");
    assets.set(part, asset.id);
    const { storage, profile } = await import("./storage.js");
    const store = storage(await profile(asset.profile_id));
    try { return await store.read(asset.object_key); }
    finally { store.close(); }
}

async function requestBody(input: TextRequest, user: string, assets: WeakMap<object, string>) {
    const responses = input.scriptId === "openai-text";
    if ("body" in input) {
        const { body } = input;
        if (body.model !== input.model || !(responses ? body.input : body.messages)) throw new ApiError(400, "聊天协议与模型不匹配");
        const messages = (responses ? body.input : body.messages)!;
        for (const message of messages) {
            if (responses && !["message", "function_call", "function_call_output", "reasoning", undefined].includes(message.type as string)) {
                throw new ApiError(400, "不支持此消息类型");
            }
            if (!Array.isArray(message.content)) continue;
            for (const part of message.content) {
                if (["image_url", "input_image"].includes(part?.type)) {
                    const key = responses ? part.image_url : part.image_url?.url;
                    if (typeof key !== "string" || !/^(image|draft-media):/.test(key)) throw new ApiError(422, "聊天仅支持本人已保存的参考图");
                    const url = await imageUrl(user, key, part, assets);
                    part.image_url = responses ? url : { url };
                } else if (!["text", "input_text", "output_text", "refusal"].includes(part?.type)) {
                    throw new ApiError(400, "不支持此消息内容");
                }
            }
        }
        return { ...body, store: false };
    }
    const messages = await Promise.all(input.messages.map(async message => ({
        role: message.role,
        content: typeof message.content === "string" ? message.content : await Promise.all(message.content.map(async part => {
            if (part.type === "text") return { type: responses ? message.role === "assistant" ? "output_text" : "input_text" : "text", text: part.text };
            const url = await imageUrl(user, part.storageKey, part, assets);
            return responses ? { type: "input_image", image_url: url } : { type: "image_url", image_url: { url } };
        })),
    })));
    return {
        model: input.model, stream: true, store: false,
        ...(responses ? { input: messages } : { messages }),
        ...(input.reasoningEffort === "auto" ? {} : responses ? { reasoning: { effort: input.reasoningEffort } } : { reasoning_effort: input.reasoningEffort }),
    };
}

async function finish(id: string, status: string, body: string, problem?: string) {
    await transaction(async client => {
        const saved = await client.query(`UPDATE canvas.generation_tasks SET status=$2, ended_at=now(), problem=$3
            WHERE id=$1 AND status='running' RETURNING user_id`, [id, status, problem]);
        if (body && saved.rowCount) await client.query(`INSERT INTO canvas.task_outputs (user_id,task_id,ordinal,body)
            VALUES ($1,$2,0,$3)`, [saved.rows[0].user_id, id, body]);
    });
}

function send(res: Response, data: unknown) {
    return res.write(`data: ${JSON.stringify(data)}\n\n`);
}

models.post(["/execute", "/chat"], async (req, res) => {
    const user = await account(req);
    const agent = req.path === "/chat";
    const input = agent ? chat.parse(req.body) : text.parse(req.body);
    const closed = disconnected(res);
    const signal = operationSignal(config.CANVAS_TEXT_SECONDS, closed);
    const responses = input.scriptId === "openai-text";
    const assets = new WeakMap<object, string>();
    const body = await requestBody(input, user.id, assets);
    const submission = textSubmission(input, assets);
    const { task, channel } = await transaction(async client => {
        const owner = await account(req,client);
        const kind = agent ? "chat" : "text";
        await checkGeneration(client,owner.id,kind);
        const channel = await connection(owner.id,input.groupId,input.revision,input,client);
        const { rows: [task] } = await client.query(`INSERT INTO canvas.generation_tasks (user_id,project_id,kind,model,script_id,status,request_id,channel_id,provider_host,text_input)
            SELECT $1::uuid,$2::text,$3,$4,$5,'running',$6,$7,$8,$9::jsonb WHERE $2::text IS NULL OR EXISTS (
                SELECT 1 FROM canvas.projects WHERE user_id=$1 AND project_id=$2 AND deleted_at IS NULL) RETURNING id`,
        [owner.id,input.projectId,kind,input.model,input.scriptId,res.locals.requestId,channel.channelId,channel.host,submission]);
        if (!task) throw new ApiError(404, "画布不存在");
        return { task, channel };
    });
    const { base, key } = channel;
    const url = new URL(buildModelApiUrl(base, responses ? "/responses" : "/chat/completions"));
    res.set("X-Canvas-Task", task.id);
    let output = "";
    let complete = false;
    try {
        const response = await upstream(url, channel, signal, body);
        if (!body.stream) {
            const result = JSON.parse(JSON.stringify(await json(response)).replaceAll(key, "[已隐藏]"));
            if (result.error) throw new ApiError(502, "上游未完成回复");
            output = responses ? (result.output ?? []).filter((item: { type: string }) => item.type === "message")
                .flatMap((item: { content: { type: string; text: string }[] }) => item.content.filter(part => part.type === "output_text").map(part => part.text)).join("")
                : result.choices?.[0]?.message?.content ?? "";
            if (typeof output !== "string") throw new ApiError(502, "模型响应格式不正确");
            // 非流式调用用于工作台压缩私人对话，管理端仅登记调用，不展示内部摘要。
            await finish(task.id, "completed", "");
            return void res.json(result);
        }
        res.set({ "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" });
        metrics.streams++;
        res.once("close", () => { metrics.streams--; });
        res.flushHeaders();
        let drain = false;
        const parser = createParser({ onEvent(event) {
            if (event.data === "[DONE]") return;
            const data = JSON.parse(event.data, (_name, value) => typeof value === "string" ? value.replaceAll(key, "[已隐藏]") : value);
            if (data.error || ["error", "response.failed", "response.incomplete"].includes(data.type)) throw new ApiError(502, "上游回复未完成");
            const choice = data.choices?.[0];
            if (["length", "content_filter"].includes(choice?.finish_reason)) throw new ApiError(502, "回复被上游截断");
            const delta = responses ? data.type === "response.output_text.delta" && data.delta : choice?.delta?.content;
            if (typeof delta === "string" && delta) {
                output += delta;
                if (!agent && !send(res, { type: "text", text: output.replaceAll(key, "[已隐藏]") })) drain = true;
            }
            if (responses && data.type === "response.output_text.done" && !output && typeof data.text === "string") output = data.text;
            if (responses && data.type === "response.completed" && !output && Array.isArray(data.response?.output)) {
                for (const item of data.response.output) if (item.type === "message" && Array.isArray(item.content)) {
                    for (const part of item.content) if (part.type === "output_text" && typeof part.text === "string") output += part.text;
                }
            }
            if (responses ? data.type === "response.completed" : ["stop", "tool_calls", "function_call"].includes(choice?.finish_reason)) complete = true;
            if (agent && !send(res, data)) drain = true;
        } });
        response.setEncoding("utf8");
        for await (const chunk of response) {
            parser.feed(chunk);
            if (drain) { await once(res, "drain", { signal }); drain = false; }
        }
        if (!complete || (!agent && !output)) throw new ApiError(502, "模型响应不完整");
        await finish(task.id, "completed", output.replaceAll(key, "[已隐藏]"));
        if (agent) res.write("data: [DONE]\n\n");
        else send(res, { type: "result", result: output.replaceAll(key, "[已隐藏]") });
        res.end();
    } catch (error) {
        const reason = closed.aborted ? "客户端已断开" : signal.aborted ? "模型请求超时" : error instanceof ApiError ? error.message : "模型连接失败或返回格式无效";
        await finish(task.id, signal.aborted || output ? "interrupted" : "failed", output.replaceAll(key, "[已隐藏]"), reason);
        if (closed.aborted) return;
        if (!res.headersSent) throw new ApiError(error instanceof ApiError ? error.status : signal.aborted ? 504 : 502, reason);
        send(res, agent ? { error: { message: reason } } : { type: "error", message: reason });
        res.end();
    }
});
