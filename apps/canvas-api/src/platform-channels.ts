import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { z } from "zod";
import { platformModel, platformPrefix, scriptCapabilities, type PlatformChannel, type PlatformOffer } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { admin, ApiError, recheck } from "./session.js";
import { checkPolicy, modelBase, readPolicy } from "./upstream.js";
import { seal, unseal } from "./vault.js";

export const platformChannels = Router();
type Client = Pick<typeof db, "query">;
const uuid = z.string().uuid();
const fields = `id, name, base_url AS "baseUrl", revision, enabled, models`;
const context = (id: string, base: string) => JSON.stringify(["platform:v1", id, base]);
const access = z.object({
    id: uuid.optional(), revision: z.number().int().nonnegative(), baseUrl: z.string().trim().min(1),
    apiKey: z.string().trim().regex(/^[^\r\n]*$/), password: z.string().min(1),
}).strict();
const settings = access.extend({
    enabled: z.boolean(), name: z.string().trim().min(1),
    models: z.array(platformModel).min(1),
}).strict();

platformChannels.get("/", async (req, res) => {
    await admin(req);
    const { rows } = await db.query<PlatformChannel>(`SELECT ${fields} FROM canvas.platform_channels ORDER BY name,id`);
    res.json(rows);
});

export async function platformListAccess(req: Request) {
    const { id, revision, baseUrl, apiKey, password } = access.parse(req.body);
    await recheck(req, password);
    const base = modelBase(baseUrl, true);
    checkPolicy(await readPolicy(), base);
    if (apiKey) return { base, key: apiKey, platform: true };
    const { rows: [saved] } = await db.query(`SELECT credential FROM canvas.platform_channels WHERE id=$1 AND revision=$2 AND base_url=$3`,
        [id, revision, base]);
    if (!saved || !id) throw new ApiError(400, "请填写当前服务地址对应的 API Key，或刷新后重试");
    return { base, key: unseal(context(id, base), saved.credential), platform: true };
}

platformChannels.post("/", async (req, res) => {
    const input = settings.parse(req.body);
    await recheck(req, input.password);
    const { name, enabled, models, apiKey, revision } = input;
    const id = input.id ?? randomUUID();
    const base = modelBase(input.baseUrl, true);
    if (new Set(models.map(model => model.name)).size !== models.length) throw new ApiError(400, "同一渠道的模型名称不能重复");
    const saved = await transaction(async client => {
        const actor = await admin(req, client);
        const { rows: [old] } = await client.query(`SELECT revision,base_url,enabled FROM canvas.platform_channels WHERE id=$1 FOR UPDATE`, [id]);
        if ((input.id && !old) || (old?.revision ?? 0) !== revision) throw new ApiError(409, "平台渠道已变化，请刷新后再编辑");
        if (!apiKey && old?.base_url !== base) throw new ApiError(400, "新增渠道或变更地址时请填写新的 API Key");
        if (enabled) {
            const policy = await readPolicy(client);
            for (const model of models) checkPolicy(policy, base, model.name, model.scriptId);
        }
        const credential = apiKey ? seal(context(id, base), apiKey) : null;
        const values = [id, name, base, enabled, JSON.stringify(models), credential];
        const { rows: [channel] } = await client.query<PlatformChannel>(old
            ? `UPDATE canvas.platform_channels SET name=$2,base_url=$3,enabled=$4,models=$5,revision=revision+1,
                credential=coalesce($6,credential),version=CASE WHEN $6::text IS NULL THEN version ELSE gen_random_uuid() END
                WHERE id=$1 RETURNING ${fields}`
            : `INSERT INTO canvas.platform_channels (id,name,base_url,enabled,models,credential)
                VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${fields}`, values);
        if (old?.enabled && !enabled) {
            const jobs = await client.query(`UPDATE canvas.media_jobs j SET suspended=true,lease=NULL,lease_until=NULL,updated_at=now()
                FROM canvas.generation_tasks t WHERE j.task_id=t.id AND t.channel_id=$1 AND t.status='queued'
                AND NOT j.suspended RETURNING j.task_id`, [platformPrefix + id]);
            await client.query(`UPDATE canvas.generation_tasks SET problem='平台渠道已停用，恢复后请确认是否继续排队。'
                WHERE id=ANY($1::uuid[])`, [jobs.rows.map(row => row.task_id)]);
        }
        const action = !old ? "create" : old.enabled !== enabled ? enabled ? "enable" : "disable" : "update";
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id) VALUES ($1,$2,$3,$4)`,
            [actor.id, `platform.${action}`, `platform/${id}/${channel.revision}`, res.locals.requestId]);
        return channel;
    });
    res.json(saved);
});

export async function platformOffers(client: Client = db): Promise<PlatformOffer[]> {
    const { rows } = await client.query<PlatformChannel>(`SELECT ${fields} FROM canvas.platform_channels WHERE enabled ORDER BY name,id`);
    if (!rows.length) return [];
    const policy = await readPolicy(client);
    return rows.flatMap(({ id, name, revision, models, baseUrl }) => {
        const visible = models.filter(model => {
            try { checkPolicy(policy, baseUrl, model.name, model.scriptId); return true; }
            catch (error) { if (error instanceof ApiError && error.status === 403) return false; throw error; }
        });
        return visible.length ? [{ id: platformPrefix + id, name, revision, models: visible }] : [];
    });
}

export async function platformConnection(groupId: string, revision: number | undefined,
    call: { model: string; scriptId: string; kind?: string }, client: Client, followVersion?: string) {
    const id = uuid.parse(groupId.slice(platformPrefix.length));
    const { rows: [row] } = await client.query<PlatformChannel & { credential: string; version: string }>(
        `SELECT ${fields},credential,version FROM canvas.platform_channels WHERE id=$1 ${revision === undefined ? "" : "FOR SHARE"}`, [id]);
    if (!row || groupId !== platformPrefix + row.id) throw new ApiError(404, "平台渠道不存在");
    // 已由上游受理的视频只能用原凭据继续查询，不能重新发起生成。
    if (followVersion) {
        if (row.version !== followVersion) throw new ApiError(409, "平台渠道凭据已变更，无法继续查询原任务");
    } else {
        if (!row.enabled) throw new ApiError(403, "平台渠道已停用，请刷新渠道");
        if (revision !== undefined && revision !== row.revision) throw new ApiError(409, "平台模型已调整，请刷新渠道后重新选择");
        if (!row.models.some(m => m.name === call.model && m.scriptId === call.scriptId &&
            scriptCapabilities[m.scriptId] === (call.kind ?? "text"))) throw new ApiError(403, "平台未开放该模型或调用方式");
    }
    checkPolicy(await readPolicy(client), row.baseUrl, followVersion ? undefined : call.model, followVersion ? undefined : call.scriptId);
    return { channelId: groupId, host: new URL(row.baseUrl).hostname, base: row.baseUrl, version: row.version, platform: true,
        key: unseal(context(id, row.baseUrl), row.credential) };
}
