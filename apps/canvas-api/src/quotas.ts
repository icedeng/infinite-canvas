import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { accountName, generationKinds, quotaRules, type QuotaUsage, type GenerationKind, type QuotaPolicy } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";
import { checkSite } from "./site.js";

export const quotas = Router();

async function policy(client?: PoolClient) {
    const { rows: [current] } = await (client ?? db).query<QuotaPolicy>(
        `SELECT version,rules FROM canvas.quota_policy ${client ? "FOR SHARE" : ""}`);
    return current;
}

// 调用方先锁定账号行，再读取用量并写入任务或预占。只统计原始记录，避免多次引用或补归档重复计量。
async function usage(client: PoolClient, user: string): Promise<QuotaUsage> {
    const current = await policy(client);
    const { rows: [row] } = await client.query(`WITH period AS (
        SELECT date_trunc($2::text,statement_timestamp(),'UTC') AS start
    ), files AS (
        SELECT coalesce(sum(bytes) FILTER (WHERE object_key IS NOT NULL),0) AS stored,
            coalesce(sum(bytes) FILTER (WHERE object_key IS NULL AND reserved_until>statement_timestamp()),0) AS reserved
        FROM canvas.assets WHERE user_id=$1
    ), tasks AS (
        SELECT kind,count(*) FILTER (WHERE status='queued') AS queued,
            count(*) FILTER (WHERE status IN ('running','waiting')) AS concurrent,
            count(*) FILTER (WHERE status IN ('queued','unknown') AND (start IS NULL OR created_at>=start)) AS held,
            count(*) FILTER (WHERE status NOT IN ('queued','cancelled','unknown') AND (start IS NULL OR created_at>=start)) AS used
        FROM canvas.generation_tasks,period WHERE user_id=$1 GROUP BY kind
    )
    SELECT username,start AS since,stored,reserved,
        coalesce((SELECT sum(concurrent) FROM tasks),0) AS concurrent,
        coalesce((SELECT sum(queued) FROM tasks),0) AS queued,
        (SELECT json_object_agg(kind,held) FROM tasks) AS held,
        (SELECT json_object_agg(kind,used) FROM tasks) AS used
    FROM canvas.users,files,period WHERE id=$1`, [user, current.rules.period]);
    const counts = (items: Record<string, number> | null) =>
        Object.fromEntries(generationKinds.map(kind => [kind, items?.[kind] ?? 0])) as Record<GenerationKind, number>;
    const hard = Number(process.env.CANVAS_MAX_UPLOAD_BYTES) || null;
    return {
        ...current, username: row.username, since: row.since,
        fileLimit: hard && current.rules.file ? Math.min(hard, current.rules.file) : current.rules.file ?? hard,
        used: { ...counts(row.used), storage: Number(row.stored), concurrent: Number(row.concurrent), queued: Number(row.queued) },
        reserved: { ...counts(row.held), storage: Number(row.reserved) },
    };
}

export async function checkUpload(client: PoolClient, user: string, mime: string, bytes: number) {
    await checkSite(client,"upload");
    const { rules, used, reserved } = await usage(client,user);
    const kind = mime === "application/octet-stream" ? "attachment" : mime.split("/")[0];
    if (rules.uploads && !rules.uploads.some(item => item === kind)) throw new ApiError(403, "当前账号不允许上传此类文件");
    if (rules.file && bytes > rules.file) throw new ApiError(413, "超过单文件上传上限");
    if (rules.storage && bytes > rules.storage - used.storage - reserved.storage) throw new ApiError(409, "存储空间不足，请检查已用和预占容量");
}

export async function checkGeneration(client: PoolClient, user: string, kind: GenerationKind) {
    await checkSite(client,kind);
    const { rules, used, reserved } = await usage(client,user);
    const limit = rules[kind];
    if (limit && used[kind] + reserved[kind] >= limit) throw new ApiError(429, "本周期该类型的生成额度已用完或已预占");
    if (kind === "text" || kind === "chat") {
        if (rules.concurrent && used.concurrent >= rules.concurrent) throw new ApiError(429, "并发任务已满，请等待运行中的任务结束");
    } else {
        if (rules.queued && used.queued >= rules.queued) throw new ApiError(429, "排队任务已满，请等待或取消排队任务");
        if (rules.storage && used.storage + reserved.storage >= rules.storage) throw new ApiError(409, "存储空间已满，暂时无法提交媒体任务");
    }
}

export async function canDispatch(client: PoolClient, user: string) {
    const { rules } = await policy(client);
    if (!rules.concurrent) return true;
    const { rows: [row] } = await client.query(`SELECT count(*)<$2 AS available FROM canvas.generation_tasks
        WHERE user_id=$1 AND status IN ('running','waiting')`, [user,rules.concurrent]);
    return row.available;
}

quotas.get("/me/usage", async (req,res) => {
    const user = await account(req);
    res.json(await transaction(client => usage(client,user.id)));
});
quotas.get("/admin/usage", async (req,res) => {
    await admin(req);
    const username = accountName.parse(req.query.username);
    const { rows: [user] } = await db.query("SELECT id FROM canvas.users WHERE lower(username)=lower($1)", [username]);
    if (!user) throw new ApiError(404, "账号不存在");
    res.json(await transaction(client => usage(client,user.id)));
});
quotas.get("/admin/quotas", async (req,res) => {
    await admin(req);
    res.json(await policy());
});
quotas.post("/admin/quotas", async (req,res) => {
    const { version, rules, password } = z.object({
        version: z.number().int(), rules: quotaRules, password: z.string().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    res.json(await transaction(async client => {
        const actor = await admin(req,client);
        const { rows: [saved] } = await client.query(`UPDATE canvas.quota_policy SET rules=$1,version=version+1
            WHERE version=$2 RETURNING version,rules`, [rules,version]);
        if (!saved) throw new ApiError(409, "配额已被修改，请刷新后重新确认");
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,'quota.update',$2,$3)`, [actor.id,`quota/${saved.version}`,res.locals.requestId]);
        return saved;
    }));
});
