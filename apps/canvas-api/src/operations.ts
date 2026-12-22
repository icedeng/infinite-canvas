import { readFileSync } from "node:fs";
import { Router } from "express";
import { z } from "zod";
import { accountName } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { admin, ApiError, recheck } from "./session.js";

export const operations = Router();
export const metrics = {
    streams: 0, tick: null as Date | null, lastSuccess: null as Date | null, failures: 0,
};
const api = JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8")).version;
const components = z.enum(["database","objects","master"]);
const backupColumns = `b.id,b.component,b.result,b.reference,b.happened_at AS "happenedAt",u.username AS actor`;
const date = z.string().datetime();
const password = z.string().min(1);

operations.get("/",async (req,res) => {
    await admin(req);
    const { rows: [status] } = await db.query(`SELECT now() AS at,current_setting('server_version') AS database,
        (SELECT version FROM canvas.schema_version) AS schema,
        (SELECT count(*)::int FROM canvas.generation_tasks WHERE status='queued') AS queued,
        (SELECT count(*)::int FROM canvas.media_jobs WHERE lease_until<=now()) AS expired,
        (SELECT max(updated_at) FROM canvas.media_jobs) AS "lastMedia",
        (SELECT json_build_object('name',name,'checked',checked_at,'failed',problem IS NOT NULL)
            FROM canvas.storage_profiles WHERE status='active') AS storage,
        ARRAY(SELECT username FROM canvas.users WHERE admin AND status='active' ORDER BY username) AS admins`);
    const { rows: backups } = await db.query(`SELECT DISTINCT ON (b.component,b.result) ${backupColumns}
        FROM canvas.backup_records b JOIN canvas.users u ON u.id=b.actor_id
        ORDER BY b.component,b.result,b.happened_at DESC,b.created_at DESC`);
    const { streams,...worker } = metrics;
    res.json({ ...status,api,node:process.version,streams,worker:{...worker,enabled:!!process.env.CANVAS_MEDIA_WORKERS},backups });
});

operations.get("/backups",async (req,res) => {
    await admin(req);
    const { component,count,offset } = z.object({
        component:components,count:z.coerce.number().int().positive(),offset:z.coerce.number().int().nonnegative(),
    }).strict().parse(req.query);
    const { rows } = await db.query(`SELECT ${backupColumns} FROM canvas.backup_records b JOIN canvas.users u ON u.id=b.actor_id
        WHERE b.component=$1 ORDER BY b.happened_at DESC,b.created_at DESC,b.id LIMIT $2 OFFSET $3`,[component,count+1,offset]);
    res.json({ items:rows.slice(0,count),more:rows.length>count });
});

operations.post("/backups",async (req,res) => {
    const input = z.object({
        component:components, result:z.enum(["saved","failed","verified","invalid","requested"]),
        reference:z.string().trim().regex(/^[\p{L}\p{N}_.-]+$/u), happenedAt:date, password,
    }).strict().parse(req.body);
    await recheck(req,input.password);
    await transaction(async client => {
        const actor = await admin(req,client);
        const { component,result,reference,happenedAt } = input;
        if (Date.parse(happenedAt)>Date.now()) throw new ApiError(400,"记录时间不能晚于当前时间");
        if (["verified","invalid","requested"].includes(result)) {
            const saved = await client.query(`SELECT 1 FROM canvas.backup_records WHERE component=$1 AND reference=$2
                AND result='saved' AND happened_at<=$3`,[component,reference,happenedAt]);
            if (!saved.rowCount) throw new ApiError(409,"请先登记对应批次的成功备份");
        }
        const { rows: [record] } = await client.query(`INSERT INTO canvas.backup_records(component,result,reference,happened_at,actor_id)
            VALUES ($1,$2,$3,$4,$5) RETURNING id`,[component,result,reference,happenedAt,actor.id]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_id,request_id)
            VALUES ($1,$2,$3,$4)`,[actor.id,`backup.${result}`,record.id,res.locals.requestId]);
    });
    res.sendStatus(204);
});

const abnormal = `('unknown','archive_failed','partial','failed','interrupted')`;
operations.get("/incidents",async (req,res) => {
    await admin(req);
    const input = z.object({
        username:accountName.optional(),state:z.enum(["open","acknowledged","recovered","closed"]).optional(),
        status:z.string().optional(),from:date.optional(),to:date.optional(),
        count:z.coerce.number().int().positive(),offset:z.coerce.number().int().nonnegative(),
    }).strict().parse(req.query);
    const { rows } = await db.query(`WITH incidents AS (
        SELECT t.id,u.username,t.status,t.request_id AS "requestId",coalesce(j.updated_at,t.ended_at,t.created_at) AS "updatedAt",
            coalesce(e.version,0) AS version,e.note,a.username AS actor,d.username AS assigned,
            CASE WHEN t.status IN ${abnormal} AND e.state IN ('recovered','closed') AND j.updated_at>e.created_at THEN 'open'
                ELSE coalesce(e.state,'open') END AS state
        FROM canvas.generation_tasks t JOIN canvas.users u ON u.id=t.user_id LEFT JOIN canvas.media_jobs j ON j.task_id=t.id
        LEFT JOIN LATERAL (SELECT * FROM canvas.incident_events WHERE task_id=t.id ORDER BY version DESC LIMIT 1) e ON true
        LEFT JOIN canvas.users a ON a.id=e.actor_id LEFT JOIN canvas.users d ON d.id=e.assigned_to
        WHERE (t.status IN ${abnormal} OR e.version IS NOT NULL)
        AND ($1::text IS NULL OR lower(u.username)=lower($1)) AND ($2::text IS NULL OR t.status=$2)
    ) SELECT * FROM incidents WHERE ($3::text IS NULL OR state=$3)
        AND ($4::timestamptz IS NULL OR "updatedAt">=$4) AND ($5::timestamptz IS NULL OR "updatedAt"<$5)
        ORDER BY "updatedAt" DESC,id LIMIT $6 OFFSET $7`,
    [input.username,input.status,input.state,input.from,input.to,input.count+1,input.offset]);
    res.json({ items:rows.slice(0,input.count),more:rows.length>input.count });
});

operations.post("/incidents/:id",async (req,res) => {
    const id = z.string().uuid().parse(req.params.id);
    const { version,state,note,assigned,status } = z.object({
        version:z.number().int().nonnegative(),state:z.enum(["acknowledged","recovered","closed"]),
        note:z.string().trim().min(1),assigned:accountName.nullable(),status:z.string(),
    }).strict().parse(req.body);
    await transaction(async client => {
        const actor = await admin(req,client);
        const { rows: [task] } = await client.query(`SELECT user_id,status,status IN ${abnormal} AS abnormal
            FROM canvas.generation_tasks WHERE id=$1 FOR UPDATE`,[id]);
        const { rows: [latest] } = await client.query("SELECT coalesce(max(version),0) AS version FROM canvas.incident_events WHERE task_id=$1",[id]);
        if (!task || (!task.abnormal && !latest.version)) throw new ApiError(404,"异常任务不存在");
        if (task.status !== status || version !== latest.version) throw new ApiError(409,"任务或处理记录已变化，请刷新");
        if (state === "recovered" && status !== "completed") throw new ApiError(409,"仅已完成的任务可以标记恢复");
        const { rows: [target] } = await client.query("SELECT id FROM canvas.users WHERE username=$1 AND status='active' AND admin",[assigned]);
        if (assigned && !target) throw new ApiError(409,"请选择有效管理员");
        await client.query(`INSERT INTO canvas.incident_events(task_id,version,actor_id,assigned_to,state,note)
            VALUES ($1,$2,$3,$4,$5,$6)`,[id,version+1,actor.id,target?.id,state,note]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,subject_id,resource_id,request_id)
            VALUES ($1,$2,$3,$4,$5)`,[actor.id,`incident.${state}`,task.user_id,id,res.locals.requestId]);
    });
    res.sendStatus(204);
});
