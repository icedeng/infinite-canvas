import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { accountName, generationKinds, quotaRules, type QuotaUsage, type GenerationKind, type QuotaPolicy, type QuotaRules, type QuotaSettings } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";
import { checkSite,notifySite } from "./site.js";

export const quotas = Router();

async function policy(client:PoolClient,user:string) {
    // 所有层级共用版本锁，锁定后重新读取视图，避免混用两版分组和配额。
    await client.query("SELECT version FROM canvas.quota_policy FOR SHARE");
    const { rows:[current] } = await client.query<QuotaPolicy & {
        group_name:string|null; platform:QuotaRules; group_rules:QuotaRules; personal:QuotaRules;
    }>("SELECT * FROM canvas.user_quota WHERE user_id=$1",[user]);
    if (!current) throw new ApiError(404,"账号不存在");
    return current;
}

// 调用方先锁定账号行，再读取用量并写入任务或预占。只统计原始记录，避免多次引用或补归档重复计量。
async function usage(client: PoolClient, user: string): Promise<QuotaUsage> {
    const current = await policy(client,user);
    const { rules,platform,group_rules,personal } = current;
    const sources:QuotaUsage["sources"] = {};
    for (const key of Object.keys(rules) as (keyof QuotaRules)[]) {
        sources[key] = personal[key]!==undefined ? "个人" : group_rules[key]!==undefined ? "用户组" : "平台";
    }
    // 次数与周期来自同一层。例如个人日图片额度不能把继承的月视频额度变成每日重置。
    const periods:QuotaUsage["periods"] = {};
    for (const kind of generationKinds) {
        periods[kind] = sources[kind]==="个人" ? personal.period : sources[kind]==="用户组" ? group_rules.period : platform.period;
    }
    const { rows: [row] } = await client.query(`WITH files AS (
        SELECT coalesce(sum(bytes) FILTER (WHERE object_key IS NOT NULL),0) AS stored,
            coalesce(sum(bytes) FILTER (WHERE object_key IS NULL AND reserved_until>statement_timestamp()),0) AS reserved
        FROM canvas.assets WHERE user_id=$1
    ), tasks AS (
        SELECT kind,count(*) FILTER (WHERE status='queued') AS queued,
            count(*) FILTER (WHERE status IN ('running','waiting')) AS concurrent,
            count(*) FILTER (WHERE status IN ('queued','unknown') AND (start IS NULL OR created_at>=start)) AS held,
            count(*) FILTER (WHERE status NOT IN ('queued','cancelled','unknown') AND (start IS NULL OR created_at>=start)) AS used
        FROM canvas.generation_tasks CROSS JOIN LATERAL (
            SELECT date_trunc($2::jsonb->>kind,statement_timestamp(),'UTC') AS start
        ) window_start WHERE user_id=$1 GROUP BY kind
    )
    SELECT username,stored,reserved,
        coalesce((SELECT sum(concurrent) FROM tasks),0) AS concurrent,
        coalesce((SELECT sum(queued) FROM tasks),0) AS queued,
        (SELECT json_object_agg(kind,held) FROM tasks) AS held,
        (SELECT json_object_agg(kind,used) FROM tasks) AS used
    FROM canvas.users,files WHERE id=$1`, [user,periods]);
    const counts = (items: Record<string, number> | null) =>
        Object.fromEntries(generationKinds.map(kind => [kind, items?.[kind] ?? 0])) as Record<GenerationKind, number>;
    const hard = Number(process.env.CANVAS_MAX_UPLOAD_BYTES) || null;
    if (hard && (!rules.file || hard<rules.file)) sources.file = "部署上限";
    return {
        version:current.version,rules,group:current.group_name,sources,periods,username:row.username,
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
    const { rules } = await policy(client,user);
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
async function settings(client:PoolClient,username?:string):Promise<QuotaSettings> {
    const { rows:[current] } = await client.query<QuotaPolicy>("SELECT version,rules FROM canvas.quota_policy FOR SHARE");
    const { rows:groups } = await client.query(`SELECT g.id,g.name,g.rules,count(a.user_id)::int AS members
        FROM canvas.user_groups g LEFT JOIN canvas.quota_assignments a ON a.group_id=g.id GROUP BY g.id ORDER BY g.name`);
    if (!username) return { ...current,groups };
    const { rows:[member] } = await client.query(`SELECT u.username,a.group_id AS "groupId",coalesce(a.rules,'{}') AS rules
        FROM canvas.users u LEFT JOIN canvas.quota_assignments a ON a.user_id=u.id WHERE lower(u.username)=lower($1)`,[username]);
    if (!member) throw new ApiError(404,"账号不存在");
    return { ...current,groups,member };
}
quotas.get("/admin/quotas",async (req,res) => {
    await admin(req);
    const username = accountName.optional().parse(req.query.username);
    res.json(await transaction(client => settings(client,username)));
});

const scope = z.discriminatedUnion("type",[
    z.object({ type:z.literal("platform") }).strict(),
    z.object({ type:z.literal("group"),id:z.string().uuid().optional(),name:z.string().trim().min(1) }).strict(),
    z.object({ type:z.literal("member"),username:accountName,groupId:z.string().uuid().nullable() }).strict(),
]);
quotas.post("/admin/quotas",async (req,res) => {
    const { version,rules,password,target,reason } = z.object({
        version:z.number().int(),rules:quotaRules,password:z.string().min(1),target:scope,reason:z.string().trim().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    const result = await transaction(async client => {
        const actor = await admin(req,client);
        if (target.type==="member") await client.query("SELECT id FROM canvas.users WHERE lower(username)=lower($1) FOR KEY SHARE",[target.username]);
        const { rows:[prior] } = await client.query("SELECT rules FROM canvas.quota_policy WHERE version=$1 FOR UPDATE",[version]);
        if (!prior) throw new ApiError(409,"配额或分组已变化，请刷新后重新确认");
        let key = "platform";
        let subject:string|undefined;
        let before:object = prior;
        if (target.type==="group") {
            const { id,name } = target;
            const duplicate = await client.query("SELECT 1 FROM canvas.user_groups WHERE name=$1 AND id IS DISTINCT FROM $2",[name,id]);
            if (duplicate.rowCount) throw new ApiError(409,"分组名称已存在");
            if (id) {
                const { rows:[old] } = await client.query("SELECT name,rules FROM canvas.user_groups WHERE id=$1",[id]);
                if (!old) throw new ApiError(404,"用户组不存在");
                before = old;
                await client.query("UPDATE canvas.user_groups SET name=$1,rules=$2 WHERE id=$3",[name,rules,id]);
                key = `group/${id}`;
            } else {
                const { rows:[created] } = await client.query("INSERT INTO canvas.user_groups(name,rules) VALUES ($1,$2) RETURNING id",[name,rules]);
                key = `group/${created.id}`;
                before = {};
            }
        } else if (target.type==="member") {
            const { rows:[member] } = await client.query(`SELECT u.id,a.group_id AS "groupId",coalesce(a.rules,'{}') AS rules
                FROM canvas.users u LEFT JOIN canvas.quota_assignments a ON u.id=a.user_id WHERE lower(u.username)=lower($1)`,[target.username]);
            if (!member) throw new ApiError(404,"账号不存在");
            if (target.groupId && !(await client.query("SELECT 1 FROM canvas.user_groups WHERE id=$1",[target.groupId])).rowCount) {
                throw new ApiError(404,"用户组不存在");
            }
            await client.query(`INSERT INTO canvas.quota_assignments(user_id,group_id,rules) VALUES ($1,$2,$3)
                ON CONFLICT(user_id) DO UPDATE SET group_id=$2,rules=$3`,[member.id,target.groupId,rules]);
            subject = member.id;
            key = `member/${subject}`;
            before = { groupId:member.groupId,rules:member.rules };
        }
        await client.query("UPDATE canvas.quota_policy SET rules=$1,version=version+1",[target.type==="platform" ? rules : prior.rules]);
        await client.query(`INSERT INTO canvas.quota_events(version,actor_id,target,before_value,after_value,reason)
            VALUES ($1,$2,$3,$4,$5,$6)`,[version+1,actor.id,key,before,{ ...target,rules },reason]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,subject_id,request_id)
            VALUES ($1,'quota.update',$2,$3,$4)`,[actor.id,`quota/${version+1}/${key}`,subject,res.locals.requestId]);
        return settings(client,target.type==="member" ? target.username : undefined);
    });
    if (target.type==="member") notifySite();
    res.json(result);
});
