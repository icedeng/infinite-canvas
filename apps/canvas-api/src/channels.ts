import { Router, type Response } from "express";
import { json } from "node:stream/consumers";
import { z } from "zod";
import { channelsSchema, type ModelChannel } from "@infinite-canvas/shared/channels";
import { accountName, channelDefaults, cloudScripts, platformPrefix, scriptCapabilities, type CloudChannels, type ManagedChannel } from "@infinite-canvas/shared/wayvia";
import { platformConnection, platformOffers, platformListAccess, platformChannels } from "./platform-channels.js";
import { buildModelApiUrl } from "@infinite-canvas/model-runtime/script";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";
import { seal, unseal } from "./vault.js";
import { checkSite, notifyMember } from "./site.js";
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
    const personal = rows[0] ?? { channels: [{ id: "default", name: "默认渠道", baseUrl: "", groups: [] }], revision: 0, defaults: {} };
    res.json({ ...personal, platform: await platformOffers() });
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
        const platform = await platformOffers(client);
        const defaults = Object.fromEntries(Object.entries(input.defaults).filter(([kind, value]) =>
            groups.some(group => group.models.some(model => `${model.capability}Model` === kind && `${group.id}::${model.name}` === value)) ||
            platform.some(group => group.models.some(model => `${scriptCapabilities[model.scriptId]}Model` === kind && `${group.id}::${model.name}` === value))));
        const { rows } = await client.query(`UPDATE canvas.channel_settings SET channels=$2, defaults=$3, revision=revision+1, updated_at=now()
            WHERE user_id=$1 RETURNING channels, defaults, revision`, [user.id, JSON.stringify(input.channels), defaults]);
        return { ...rows[0], platform };
    });
    res.json(result);
});

export async function connection(user: string, groupId: string, revision: number, call?: { model: string; scriptId: string; kind?: string }, client: Pick<typeof db, "query"> = db, followVersion?: string, queued = false) {
    if (groupId.startsWith(platformPrefix)) {
        if (!call) throw new ApiError(403, "平台模型由管理员配置");
        return platformConnection(groupId, queued ? undefined : revision, call, client, followVersion);
    }
    const { rows: [row] } = await client.query(`SELECT s.channels, s.revision, k.credential, k.channel_id, k.base_url, k.version,
        (SELECT paused FROM canvas.channel_events WHERE user_id=s.user_id AND channel_id=k.channel_id ORDER BY version DESC LIMIT 1) AS paused
        FROM canvas.channel_settings s
        JOIN canvas.channel_keys k ON k.user_id=s.user_id WHERE s.user_id=$1 AND k.group_id=$2`, [user, groupId]);
    if (!row) throw new ApiError(404, "分组不存在或尚未配置密钥");
    if (row.paused && !followVersion) throw new ApiError(403, "管理员已暂停此渠道，请查看站内通知");
    if (followVersion ? row.version !== followVersion : row.revision !== revision) throw new ApiError(409, "渠道配置已变化，请重新加载后再调用");
    const channel = (row.channels as ModelChannel[]).find(item => item.id === row.channel_id);
    const group = channel?.groups.find(item => item.id === groupId);
    if (!channel || !group || channel.baseUrl !== row.base_url) throw new ApiError(409, "请重新配置分组密钥");
    if (!followVersion && call && !group.models.some(item => item.name === call.model && item.scriptId === call.scriptId && item.capability === (call.kind ?? "text"))) {
        throw new ApiError(403, "未配置所选模型或调用方式");
    }
    checkPolicy(await readPolicy(client), channel.baseUrl, followVersion ? undefined : call?.model, followVersion ? undefined : call?.scriptId);
    return { channelId:channel.id, host:new URL(channel.baseUrl).hostname, base: channel.baseUrl, version: row.version,
        key: unseal(context(user, channel.id, group.id, channel.baseUrl), row.credential) };
}

export function disconnected(res: Response) {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    return controller.signal;
}

channels.post("/models", async (req, res) => {
    const user = await account(req);
    const { groupId, format, revision } = z.object({ groupId: identifier, format: z.enum(["openai", "gemini"]), revision: z.number().int() }).strict().parse(req.body);
    const { base, key } = await connection(user.id, groupId, revision);
    await sendModelList(res, base, key, format === "gemini");
});

platformChannels.post("/models", async (req, res) => {
    const { base, key } = await platformListAccess(req);
    await sendModelList(res, base, key, false);
});

async function sendModelList(res: Response, base: string, key: string, gemini: boolean) {
    const signal = operationSignal(config.CANVAS_LIST_SECONDS, disconnected(res));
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
}

policies.get("/", async (req, res) => {
    await admin(req);
    res.json(await readPolicy());
});

policies.get("/channels", async (req,res) => {
    await admin(req);
    const username = accountName.parse(req.query.username);
    const { rows } = await db.query(`SELECT s.revision,c.value AS channel,e.paused,e.version,e.reason,
        latest.created_at AS "lastAt",latest.status AS "lastStatus",failure.status AS "lastFailure",failure.created_at AS "failureAt",counts.*
        FROM canvas.users u JOIN canvas.channel_settings s ON u.id=s.user_id
        CROSS JOIN LATERAL jsonb_array_elements(s.channels) c
        LEFT JOIN LATERAL (SELECT paused,version,reason FROM canvas.channel_events
            WHERE user_id=u.id AND channel_id=c.value->>'id' ORDER BY version DESC LIMIT 1) e ON true
        LEFT JOIN LATERAL (SELECT created_at,status FROM canvas.generation_tasks
            WHERE user_id=u.id AND channel_id=c.value->>'id' ORDER BY created_at DESC,id DESC LIMIT 1) latest ON true
        LEFT JOIN LATERAL (SELECT created_at,status FROM canvas.generation_tasks
            WHERE user_id=u.id AND channel_id=c.value->>'id' AND status IN ('failed','interrupted','unknown','partial','archive_failed')
            ORDER BY created_at DESC,id DESC LIMIT 1) failure ON true
        CROSS JOIN LATERAL (SELECT
            count(*) FILTER (WHERE t.status='queued' AND NOT j.suspended)::int AS queued,
            count(*) FILTER (WHERE t.status='queued' AND j.suspended)::int AS suspended,
            count(*) FILTER (WHERE t.status<>'queued')::int AS running
            FROM canvas.generation_tasks t LEFT JOIN canvas.media_jobs j ON t.id=j.task_id
            WHERE t.user_id=u.id AND t.channel_id=c.value->>'id' AND t.status IN ('queued','running','waiting','archiving')) counts
        WHERE lower(u.username)=lower($1)`,[username]);
    res.json(rows.map(({ channel,revision,version,paused,reason,lastAt,lastStatus,lastFailure,failureAt,queued,suspended,running }): ManagedChannel => {
        const { id,name,baseUrl,groups } = channel as ModelChannel;
        const models = groups.flatMap(group => group.models);
        return {
            id,name,host:baseUrl ? new URL(baseUrl).hostname : "",revision,version:version ?? 0,paused:paused ?? false,reason,
            groups:groups.length,configured:groups.filter(group => group.hasApiKey).length,models:models.length,
            protocols:cloudScripts.filter(script => models.some(model => model.scriptId===script)),
            lastAt,lastStatus,lastFailure,failureAt,queued,suspended,running,
        };
    }));
});

policies.post("/channels", async (req,res) => {
    const { username,id,revision,version,paused,reason,password } = z.object({
        username:accountName,id:identifier,revision:z.number().int().positive(),version:z.number().int().nonnegative(),
        paused:z.boolean(),reason:z.string().trim().min(1),password:z.string().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    const userId = await transaction(async client => {
        const actor = await admin(req,client);
        // 与新任务受理、执行器下发和用户恢复排队共用账号锁。
        const { rows:[owner] } = await client.query("SELECT id FROM canvas.users WHERE lower(username)=lower($1) FOR UPDATE",[username]);
        if (!owner) throw new ApiError(404,"账号不存在");
        const { rows:[channel] } = await client.query(`SELECT c.value->>'name' AS name FROM canvas.channel_settings s
            CROSS JOIN LATERAL jsonb_array_elements(s.channels) c
            WHERE s.user_id=$1 AND s.revision=$2 AND c.value->>'id'=$3`,[owner.id,revision,id]);
        const { rows:[previous] } = await client.query(`SELECT version,paused FROM canvas.channel_events
            WHERE user_id=$1 AND channel_id=$2 ORDER BY version DESC LIMIT 1`,[owner.id,id]);
        if (!channel || version!==(previous?.version ?? 0) || paused===(previous?.paused ?? false)) {
            throw new ApiError(409,"渠道或管控状态已变化，请刷新后确认");
        }
        await client.query(`INSERT INTO canvas.channel_events(user_id,channel_id,version,paused,actor_id,reason)
            VALUES ($1,$2,$3,$4,$5,$6)`,[owner.id,id,version+1,paused,actor.id,reason]);
        if (paused) {
            const jobs = await client.query(`UPDATE canvas.media_jobs j SET suspended=true,lease=NULL,lease_until=NULL,updated_at=now()
                FROM canvas.generation_tasks t WHERE j.task_id=t.id AND t.user_id=$1 AND t.channel_id=$2
                AND t.status='queued' AND NOT j.suspended RETURNING j.task_id`,[owner.id,id]);
            await client.query(`UPDATE canvas.generation_tasks SET problem='渠道已暂停。恢复后请自行确认是否继续排队。'
                WHERE id=ANY($1::uuid[])`,[jobs.rows.map(row => row.task_id)]);
        }
        const message = `渠道「${channel.name}」已${paused ? "暂停" : "恢复"}。${reason}。已暂停的任务须在媒体生成记录中手动恢复。`;
        await client.query("INSERT INTO canvas.notices(user_id,topic,message) VALUES ($1,'channel',$2)",[owner.id,message]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,subject_id,resource_key,request_id) VALUES ($1,$2,$3,$4,$5)`,
            [actor.id,paused ? "channel.pause" : "channel.resume",owner.id,`channel/${id}/${version+1}`,res.locals.requestId]);
        return owner.id;
    });
    notifyMember(userId);
    res.sendStatus(204);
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
