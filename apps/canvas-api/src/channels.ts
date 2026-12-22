import { Router, type Response } from "express";
import { json } from "node:stream/consumers";
import { z } from "zod";
import { channelsSchema, type ModelChannel } from "@infinite-canvas/shared/channels";
import { channelDefaults, cloudScripts, type CloudChannels } from "@infinite-canvas/shared/wayvia";
import { buildModelApiUrl } from "@infinite-canvas/model-runtime/script";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";
import { seal, unseal } from "./vault.js";
import { checkSite } from "./site.js";
import { checkPolicy, modelBase, operationSignal, readPolicy, upstream } from "./upstream.js";

export const channels = Router();
export const policies = Router();
const context = (user: string, channel: string, group: string, base: string) => JSON.stringify(["channel:v1", user, channel, group, base]);
const identifier = z.string().regex(/^[\w-]+$/);
const unique = (values: string[]) => new Set(values).size === values.length;
const settings = z.object({
    revision: z.number().int().nonnegative(), channels: channelsSchema, defaults: channelDefaults,
    removeKeys: z.array(identifier).optional().default([]),
}).strict();

channels.get("/", async (req, res) => {
    const user = await account(req);
    const { rows } = await db.query<CloudChannels>("SELECT channels, revision, defaults FROM canvas.channel_settings WHERE user_id = $1", [user.id]);
    res.json(rows[0] ?? { channels: [{ id: "default", name: "默认渠道", baseUrl: "", groups: [] }], revision: 0, defaults: {} });
});

channels.post("/", async (req, res) => {
    const input = settings.parse(req.body);
    const groups = input.channels.flatMap(channel => channel.groups);
    if (!unique(input.channels.map(item => item.id)) || !unique(groups.map(item => item.id))) throw new ApiError(400, "渠道和分组标识不能重复");
    const result = await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client,"write");
        const { rows: [old] } = await client.query<CloudChannels>("SELECT channels, revision, defaults FROM canvas.channel_settings WHERE user_id = $1 FOR UPDATE", [user.id]);
        if ((old?.revision ?? 0) !== input.revision) throw new ApiError(409, "其他设备已修改渠道，请刷新后重新编辑");
        await client.query(`INSERT INTO canvas.channel_settings (user_id,channels,revision) VALUES ($1,'[]',0) ON CONFLICT DO NOTHING`, [user.id]);
        const keep: string[] = [];
        for (const channel of input.channels) {
            identifier.parse(channel.id);
            channel.baseUrl = channel.baseUrl.trim() ? modelBase(channel.baseUrl.trim()) : "";
            for (const group of channel.groups) {
                identifier.parse(group.id);
                if (!unique(group.models.map(item => item.name))) throw new ApiError(400, "分组内的模型名称不能重复");
                const previous = old?.channels.find(item => item.id === channel.id);
                const saved = previous?.groups.find(item => item.id === group.id);
                const key = group.apiKey.trim();
                if (key) {
                    if (!channel.baseUrl || /[\r\n]/.test(key)) throw new ApiError(400, "请先填写完整的服务地址和有效密钥");
                    const encrypted = seal(context(user.id, channel.id, group.id, channel.baseUrl), key);
                    await client.query(`INSERT INTO canvas.channel_keys (user_id,group_id,channel_id,base_url,credential)
                        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id,group_id) DO UPDATE SET channel_id=$3, base_url=$4, credential=$5, version=gen_random_uuid()`,
                    [user.id, group.id, channel.id, channel.baseUrl, encrypted]);
                    group.keyHint = key.length > 4 ? `••••${key.slice(-4)}` : "已配置";
                } else if (saved?.hasApiKey && !input.removeKeys.includes(group.id)) {
                    if (channel.baseUrl !== previous?.baseUrl) throw new ApiError(409, "更换服务地址前需移除原有密钥或为每个分组重新授权");
                    group.keyHint = saved.keyHint;
                } else delete group.keyHint;
                group.apiKey = "";
                group.hasApiKey = !!group.keyHint;
                if (group.hasApiKey) keep.push(group.id);
            }
        }
        await client.query("DELETE FROM canvas.channel_keys WHERE user_id=$1 AND NOT (group_id = ANY($2::text[]))", [user.id, keep]);
        const defaults = Object.fromEntries(Object.entries(input.defaults).filter(([kind, value]) =>
            groups.some(group => group.models.some(model => `${model.capability}Model` === kind && `${group.id}::${model.name}` === value))));
        const { rows } = await client.query(`UPDATE canvas.channel_settings SET channels=$2, defaults=$3, revision=revision+1, updated_at=now()
            WHERE user_id=$1 RETURNING channels, defaults, revision`, [user.id, JSON.stringify(input.channels), defaults]);
        return rows[0];
    });
    res.json(result);
});

export async function connection(user: string, groupId: string, revision: number, call?: { model: string; scriptId: string; kind?: string }, client: Pick<typeof db, "query"> = db, followVersion?: string) {
    const { rows: [row] } = await client.query(`SELECT s.channels, s.revision, k.credential, k.channel_id, k.base_url, k.version FROM canvas.channel_settings s
        JOIN canvas.channel_keys k ON k.user_id=s.user_id WHERE s.user_id=$1 AND k.group_id=$2`, [user, groupId]);
    if (!row) throw new ApiError(404, "分组不存在或尚未配置密钥");
    if (followVersion ? row.version !== followVersion : row.revision !== revision) throw new ApiError(409, "渠道配置已变化，请重新加载后再调用");
    const channel = (row.channels as ModelChannel[]).find(item => item.id === row.channel_id);
    const group = channel?.groups.find(item => item.id === groupId);
    if (!channel || !group || channel.baseUrl !== row.base_url) throw new ApiError(409, "请重新配置分组密钥");
    if (!followVersion && call && !group.models.some(item => item.name === call.model && item.scriptId === call.scriptId && item.capability === (call.kind ?? "text"))) {
        throw new ApiError(403, "未配置所选模型或调用方式");
    }
    checkPolicy(await readPolicy(client), channel.baseUrl, followVersion ? undefined : call?.model, followVersion ? undefined : call?.scriptId);
    return { base: channel.baseUrl, version: row.version, key: unseal(context(user, channel.id, group.id, channel.baseUrl), row.credential) };
}

export function disconnected(res: Response) {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    return controller.signal;
}

channels.post("/models", async (req, res) => {
    const user = await account(req);
    const { groupId, format, revision } = z.object({ groupId: identifier, format: z.enum(["openai", "gemini"]), revision: z.number().int() }).strict().parse(req.body);
    const signal = operationSignal(config.CANVAS_LIST_SECONDS, disconnected(res));
    const { base, key } = await connection(user.id, groupId, revision);
    const gemini = format === "gemini";
    const endpoint = gemini ? `${/\/v1(?:beta)?$/i.test(base) ? base : `${base}/v1beta`}/models` : buildModelApiUrl(base, "/models");
    try {
        const response = await upstream(new URL(endpoint), key, signal, undefined, gemini);
        const data = z.object({ models: z.unknown(), data: z.unknown() }).parse(await json(response));
        const names = gemini ? z.array(z.object({ name: z.string() })).parse(data.models).map(item => item.name.replace(/^models\//, ""))
            : z.array(z.object({ id: z.string() })).parse(data.data).map(item => item.id);
        res.json([...new Set(names.filter(name => name && !name.includes(key)))].sort());
    } catch (error) {
        if (error instanceof ApiError) throw error;
        if (signal.aborted) throw new ApiError(504, "拉取模型列表超时");
        throw new ApiError(502, "模型服务连接失败或列表格式不匹配");
    }
});

policies.get("/", async (req, res) => {
    await admin(req);
    res.json(await readPolicy());
});

policies.post("/", async (req, res) => {
    await admin(req);
    const hosts = z.array(z.string().trim().toLowerCase().refine(value => {
        try { return modelBase(`https://${value}`) === `https://${value}`; } catch { return false; }
    }));
    const { password, ...input } = z.object({
        password: z.string().min(1),
        version: z.number().int().positive(), allowHosts: hosts, denyHosts: hosts,
        disabledModels: z.array(z.string().trim().min(1)), disabledScripts: z.array(z.enum(cloudScripts)),
    }).strict().parse(req.body);
    await recheck(req, password);
    await transaction(async client => {
        const actor = await admin(req, client);
        const saved = await client.query(`UPDATE canvas.model_policy SET allow_hosts=$1, deny_hosts=$2, disabled_models=$3,
            disabled_scripts=$4, version=version+1 WHERE version=$5`, [input.allowHosts, input.denyHosts, input.disabledModels, input.disabledScripts, input.version]);
        if (!saved.rowCount) throw new ApiError(409, "策略已更新，请刷新后重新编辑");
        await client.query("INSERT INTO canvas.audit_logs (actor_id,action,request_id) VALUES ($1,'policy.save',$2)", [actor.id, res.locals.requestId]);
    });
    res.sendStatus(204);
});
