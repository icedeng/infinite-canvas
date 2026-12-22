import { createParser } from "eventsource-parser";
import { ModelExecutionError, type ModelStreamEvent } from "@infinite-canvas/shared/model-http";
import type { ModelAdapter } from "./types";

type Request = (path: string, body: object, signal?: AbortSignal | null) => Promise<Response>;
const unavailable = async (): Promise<never> => { throw new ModelExecutionError("MODEL_CONFIG_MISSING", "该媒体协议尚未开放"); };

export function createCloudModels(projectId: string, request: Request, revision: () => number | undefined): ModelAdapter {
    async function submit(path: string, body: object, signal?: AbortSignal | null) {
        const { channelWrites } = await import("@workbench/stores/use-config-store");
        await channelWrites.flush();
        signal?.throwIfAborted();
        const response = await request(path, { ...body, projectId, revision: revision() }, signal);
        if (!response.ok) {
            const result = await response.json().catch(() => null);
            throw new ModelExecutionError("MODEL_FAILED", result?.error ?? `请求失败（HTTP ${response.status}）`);
        }
        return response;
    }
    return {
        generateImages: unavailable, generateAudio: unavailable, createVideoTask: unavailable, queryVideoTask: unavailable,
        async generateText({ call, messages }, options) {
            const input = messages.map(({ role, content }) => ({
                role, content: typeof content === "string" ? content : content.map(part => {
                    if (part.type === "text") return part;
                    if (!part.image_url.storageKey) throw new ModelExecutionError("MODEL_REFERENCE_MISSING");
                    return { type: "image_url", storageKey: part.image_url.storageKey };
                }),
            }));
            await options.beforeSubmit?.();
            const response = await submit("/models/execute", {
                groupId: call.groupId, model: call.model, scriptId: call.scriptId, messages: input, reasoningEffort: call.reasoningEffort,
            }, options.signal);
            if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw new ModelExecutionError("MODEL_FAILED");
            let result: string | undefined;
            const parser = createParser({ onEvent(event) {
                const data = JSON.parse(event.data) as ModelStreamEvent<string>;
                if (data.type === "error") throw new ModelExecutionError("MODEL_FAILED", data.message);
                if (data.type === "text") options.onEvent(data);
                if (data.type === "result") result = data.result;
            } });
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    parser.feed(value);
                }
            } finally { reader.releaseLock(); }
            if (result === undefined) throw new ModelExecutionError("SCRIPT_TEXT_INCOMPLETE");
            return result;
        },
        async fetchText(config, protocol, _url, init) {
            if (protocol !== "responses" && protocol !== "chat-completions") throw new ModelExecutionError("MODEL_CONFIG_MISSING");
            return submit("/models/chat", {
                groupId: config.groupId, model: config.model,
                scriptId: protocol === "responses" ? "openai-text" : "openai-chat-text",
                body: JSON.parse(String(init?.body)),
            }, init?.signal);
        },
    };
}
