import { Router } from "express";
import { z } from "zod";
import { db } from "./db.js";
import { admin } from "./session.js";

export const overview = Router();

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
