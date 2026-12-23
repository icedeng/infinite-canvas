import { Router } from "express";
import { z } from "zod";
import { db, transaction } from "./db.js";
import { admin, ApiError } from "./session.js";

export const overview = Router();

overview.post("/reports", async (req,res) => {
    await admin(req);
    const { group,from,to,download } = z.object({
        group:z.enum(["day","kind","model","host","script","username"]),
        from:z.string().datetime().optional(),to:z.string().datetime().optional(),download:z.boolean(),
    }).strict().parse(req.body);
    if (from && to && Date.parse(from)>=Date.parse(to)) throw new ApiError(400,"截止日期应晚于起始日期");
    if (download && group!=="day" && group!=="kind") throw new ApiError(400,"只可导出日期或生成类型汇总");
    const report = await transaction(async client => {
        const actor = await admin(req,client);
        const { rows } = await client.query(`WITH scoped AS (
            SELECT CASE $1::text
                WHEN 'day' THEN to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD')
                WHEN 'kind' THEN t.kind WHEN 'model' THEN t.model WHEN 'host' THEN t.provider_host
                WHEN 'script' THEN t.script_id WHEN 'username' THEN u.username END AS label,
                t.user_id,t.status,extract(epoch FROM (t.ended_at-t.created_at)) AS seconds,
                (SELECT count(*) FROM canvas.task_outputs o WHERE o.task_id=t.id) AS outputs
            FROM canvas.generation_tasks t JOIN canvas.users u ON u.id=t.user_id
            WHERE ($2::timestamptz IS NULL OR t.created_at >= $2) AND ($3::timestamptz IS NULL OR t.created_at < $3)
        ), totals AS (
            SELECT label,count(*)::int AS total,count(DISTINCT user_id)::int AS accounts,sum(outputs)::int AS outputs,
                count(*) FILTER (WHERE status='completed')::int AS completed,
                count(*) FILTER (WHERE status='failed')::int AS failed,
                count(*) FILTER (WHERE status='interrupted')::int AS interrupted,
                count(*) FILTER (WHERE status='archive_failed')::int AS archive_failed,
                count(*) FILTER (WHERE status='partial')::int AS partial,
                count(*) FILTER (WHERE status='unknown')::int AS unknown,
                count(*) FILTER (WHERE status='cancelled')::int AS cancelled,
                count(*) FILTER (WHERE status IN ('queued','waiting','running','archiving'))::int AS active,
                round(avg(seconds) FILTER (WHERE status='completed'),2)::float8 AS seconds
            FROM scoped GROUP BY label
        ), storage AS (
            SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS label,sum(bytes) AS bytes
            FROM canvas.assets WHERE $1='day' AND object_key IS NOT NULL
                AND ($2 IS NULL OR created_at >= $2) AND ($3 IS NULL OR created_at < $3)
            GROUP BY 1
        )
        SELECT coalesce(t.label,s.label) AS label,coalesce(total,0) AS total,coalesce(accounts,0) AS accounts,
            coalesce(outputs,0) AS outputs,coalesce(completed,0) AS completed,coalesce(failed,0) AS failed,
            coalesce(interrupted,0) AS interrupted,coalesce(archive_failed,0) AS archive_failed,coalesce(partial,0) AS partial,
            coalesce(unknown,0) AS unknown,coalesce(cancelled,0) AS cancelled,coalesce(active,0) AS active,seconds,
            CASE WHEN $1='day' THEN coalesce(bytes,0)::text END AS bytes
        FROM totals t FULL JOIN storage s USING(label)
        ORDER BY CASE WHEN $1='day' THEN coalesce(t.label,s.label) END DESC,total DESC,label`,
        [group,from,to]);
        if (download) {
            await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
                VALUES ($1,'report.export',$2,$3)`,[actor.id,`reports/${group}/${from ?? "start"}/${to ?? "end"}`,res.locals.requestId]);
        }
        return { at:new Date().toISOString(),group,from:from ?? null,to:to ?? null,items:rows };
    });
    res.json(report);
});

overview.get("/overview", async (req, res) => {
    await admin(req);
    const { rows: [data] } = await db.query(`WITH projects AS (
        SELECT user_id, count(*) AS total FROM canvas.projects WHERE deleted_at IS NULL GROUP BY user_id
    ), media AS (
        SELECT user_id,
            count(*) FILTER (WHERE object_key IS NOT NULL AND collection IS DISTINCT FROM 'previews') AS originals,
            count(*) FILTER (WHERE object_key IS NOT NULL AND collection = 'previews') AS previews,
            count(*) FILTER (WHERE object_key IS NULL AND reserved_until>now()) AS pending,
            sum(bytes) FILTER (WHERE object_key IS NOT NULL) AS bytes
        FROM canvas.assets GROUP BY user_id
    )
    SELECT now() AS at, count(*) FILTER (WHERE status = 'active')::int AS active,
        count(*) FILTER (WHERE status = 'pending')::int AS pending,
        count(*) FILTER (WHERE status = 'reviewing')::int AS reviewing,
        count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
        count(*) FILTER (WHERE status = 'disabled')::int AS disabled,
        (SELECT count(*)::int FROM canvas.sessions WHERE expires_at > now()) AS sessions,
        (SELECT name FROM canvas.storage_profiles WHERE status = 'active') AS storage,
        (SELECT coalesce(json_object_agg(status,total),'{}') FROM (
            SELECT status,count(*)::int AS total FROM canvas.generation_tasks GROUP BY status
        ) totals) AS tasks,
        coalesce(json_agg(json_build_object(
            'username', u.username, 'projects', coalesce(p.total,0), 'originals', coalesce(m.originals,0),
            'previews', coalesce(m.previews,0), 'pending', coalesce(m.pending,0), 'bytes', coalesce(m.bytes,0)::text
        ) ORDER BY m.bytes DESC NULLS LAST, u.username), '[]') AS usage
    FROM canvas.users u LEFT JOIN projects p ON u.id = p.user_id LEFT JOIN media m ON u.id = m.user_id`);
    res.json({ ...data, storageConfigured: !!(process.env.CANVAS_MASTER_KEY_FILE && process.env.CANVAS_S3_ORIGINS) });
});

overview.get("/audit-logs", async (req, res) => {
    await admin(req);
    const { before, count, username, action,requestId,resourceId } = z.object({
        before: z.string().regex(/^\d+$/).optional(), count: z.coerce.number().int().positive(),
        username: z.string().trim().optional(), action: z.string().trim().optional(),
        requestId: z.string().uuid().optional(),resourceId: z.string().trim().optional(),
    }).strict().parse(req.query);
    const { rows } = await db.query(`SELECT a.id, actor.username AS actor, target.username AS subject, a.action,
            coalesce(a.resource_id::text,a.resource_key) AS "resourceId", a.output_id AS "outputId", a.request_id AS "requestId", a.created_at AS "createdAt"
        FROM canvas.audit_logs a LEFT JOIN canvas.users actor ON a.actor_id = actor.id
        LEFT JOIN canvas.users target ON a.subject_id = target.id
        WHERE ($1::bigint IS NULL OR a.id < $1)
          AND ($2::text IS NULL OR lower(actor.username) = lower($2) OR lower(target.username) = lower($2))
          AND ($3::text IS NULL OR a.action = $3) AND ($5::uuid IS NULL OR a.request_id=$5)
          AND ($6::text IS NULL OR a.resource_id::text=$6 OR a.resource_key=$6 OR a.output_id::text=$6)
        ORDER BY a.id DESC LIMIT $4`, [before, username || null, action || null, count + 1,requestId,resourceId || null]);
    res.json({ items: rows.slice(0, count), next: rows.length > count ? rows[count - 1].id : null });
});
