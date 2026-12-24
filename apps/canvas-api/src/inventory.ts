import { Router } from "express";
import { z } from "zod";
import { db,transaction } from "./db.js";
import { admin,ApiError,recheck } from "./session.js";
import { checkSite } from "./site.js";

export const inventory = Router();
const filters = z.object({
    username: z.string().trim().optional(), id: z.string().trim().optional(),
    count: z.coerce.number().int().positive(), offset: z.coerce.number().int().nonnegative().default(0),
});

inventory.get("/workspaces",async (req,res) => {
    await admin(req);
    const input = filters.extend({ kind: z.enum(["canvas","work","chat","library"]).optional(),deleted: z.enum(["yes","no"]).optional() }).strict().parse(req.query);
    const { rows } = await db.query(`WITH entries AS (
        SELECT user_id,project_id AS id,'canvas' AS kind,project_id,updated_at,deleted_at,revision::int AS revision,
            jsonb_array_length(document->'nodes') AS items FROM canvas.projects
        UNION ALL SELECT user_id,work_id,'work',NULL,(record->>'updatedAt')::timestamptz,NULL,NULL,
            jsonb_array_length(record->'work'->'pluginDomains') FROM canvas.works
        UNION ALL SELECT t.user_id,t.thread_id,'chat',t.project_id,(t.record->>'updatedAt')::timestamptz,p.deleted_at,NULL,
            jsonb_array_length(t.record->'thread'->'items') FROM canvas.chat_threads t JOIN canvas.projects p USING (user_id,project_id)
            WHERE t.record->'thread'<>'null'::jsonb
        UNION ALL SELECT user_id,'library','library',NULL,updated_at,NULL,NULL,
            jsonb_array_length(document->'state'->'assets') FROM canvas.libraries
    ), page AS (
        SELECT e.*,u.username FROM entries e JOIN canvas.users u ON u.id=e.user_id
        WHERE ($1::text IS NULL OR lower(u.username)=lower($1)) AND ($2::text IS NULL OR e.id=$2 OR e.project_id=$2)
        AND ($3::text IS NULL OR e.kind=$3) AND ($4::text IS NULL OR (e.deleted_at IS NOT NULL)=($4='yes'))
        ORDER BY e.updated_at DESC,e.user_id,e.kind,e.id LIMIT $5 OFFSET $6
    ) SELECT p.username,p.kind,p.id,p.project_id AS "projectId",p.items,p.updated_at AS "updatedAt",
        p.deleted_at AS "deletedAt",p.revision,refs.files,refs.bytes
        FROM page p CROSS JOIN LATERAL (
            SELECT count(*)::int AS files,coalesce(sum(a.bytes),0)::text AS bytes FROM canvas.asset_links l
            JOIN canvas.assets a ON l.asset_id=a.id AND l.user_id=a.user_id
            WHERE l.kind=p.kind AND l.user_id=p.user_id AND l.ref=p.id
        ) refs ORDER BY p.updated_at DESC,p.user_id,p.kind,p.id`,
    [input.username || null,input.id || null,input.kind,input.deleted,input.count+1,input.offset]);
    res.json({ items: rows.slice(0,input.count),more: rows.length>input.count });
});

inventory.get("/assets",async (req,res) => {
    await admin(req);
    const input = filters.extend({
        state: z.enum(["pending","released","ready","unlinked"]).optional(),
        collection: z.enum(["images","media","previews","plugin-files"]).optional(),
    }).strict().parse(req.query);
    const { rows } = await db.query(`WITH files AS (
        SELECT a.id,a.created_at AS "updatedAt",a.mime,a.collection,a.bytes,u.username,p.name AS profile,
            CASE WHEN a.object_key IS NULL AND a.reserved_until>now() THEN 'pending'
                WHEN a.object_key IS NULL THEN 'released' WHEN refs.links IS NULL THEN 'unlinked' ELSE 'ready' END AS state,
            coalesce(refs.links,'[]') AS links
        FROM canvas.assets a JOIN canvas.users u ON a.user_id=u.id JOIN canvas.storage_profiles p ON a.profile_id=p.id
        CROSS JOIN LATERAL (
            SELECT json_agg(json_build_object('kind',kind,'id',ref) ORDER BY kind,ref) AS links,array_agg(ref) AS ids
            FROM (
                SELECT kind,ref FROM canvas.asset_links WHERE user_id=a.user_id AND asset_id=a.id
                UNION ALL
                SELECT 'output',o.task_id::text FROM canvas.assets original
                JOIN canvas.task_outputs o ON o.user_id=original.user_id AND o.asset_id=original.id
                WHERE a.collection='previews' AND a.object_key IS NOT NULL AND original.user_id=a.user_id
                AND original.storage_key=a.storage_key AND original.collection IN ('images','media')
            ) related
        ) refs
        WHERE ($1::text IS NULL OR lower(u.username)=lower($1))
        AND ($2::text IS NULL OR a.id::text=$2 OR $2=ANY(refs.ids))
        AND ($3::text IS NULL OR a.collection=$3)
    ) SELECT * FROM files WHERE ($4::text IS NULL OR state=$4) ORDER BY "updatedAt" DESC,id LIMIT $5 OFFSET $6`,
    [input.username || null,input.id || null,input.collection,input.state,input.count+1,input.offset]);
    res.json({ items: rows.slice(0,input.count),more: rows.length>input.count });
});

async function inspectObject(row: { profile_id: string; object_key: string; bytes: string; mime: string }) {
    if (!process.env.CANVAS_MASTER_KEY_FILE || !process.env.CANVAS_S3_ORIGINS) throw new ApiError(503,"存储模块未启用，无法核对原件");
    const { profile,storage } = await import("./storage.js");
    const store = storage(await profile(row.profile_id));
    try {
        const head = await store.head(row.object_key);
        return head.ContentLength === Number(row.bytes) && head.ContentType === row.mime ? "ready" : "mismatch";
    } catch (error) {
        if (error instanceof Error && error.name === "NotFound") return "missing";
        throw new ApiError(503,"存储请求失败，无法确定原件是否存在");
    } finally { store.close(); }
}

inventory.post("/assets/:id/check",async (req,res) => {
    const actor = await admin(req);
    const id = z.string().uuid().parse(req.params.id);
    const { rows: [asset] } = await db.query(`SELECT user_id,profile_id,object_key,mime,bytes FROM canvas.assets
        WHERE id=$1 AND object_key IS NOT NULL`,[id]);
    if (!asset) throw new ApiError(404,"未找到已归档的资产");
    const state = await inspectObject(asset);
    await db.query(`INSERT INTO canvas.audit_logs (actor_id,subject_id,action,resource_id,request_id)
        VALUES ($1,$2,$3,$4,$5)`,[actor.id,asset.user_id,`asset.check.${state}`,id,res.locals.requestId]);
    res.json({ state });
});

inventory.post("/workspaces/restore",async (req,res) => {
    const { username,id,revision,password } = z.object({
        username: z.string().min(1),id: z.string().min(1),revision: z.number().int().positive(),password: z.string().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    const { rows: [project] } = await db.query(`SELECT p.user_id FROM canvas.projects p JOIN canvas.users u ON p.user_id=u.id
        WHERE u.username=$1 AND p.project_id=$2 AND p.deleted_at IS NOT NULL AND p.revision=$3`,[username,id,revision]);
    if (!project) throw new ApiError(409,"画布状态已变化，请刷新");
    const { rows } = await db.query(`SELECT DISTINCT a.profile_id,a.object_key,a.bytes,a.mime FROM canvas.assets a JOIN canvas.asset_links l
        ON a.user_id=l.user_id AND a.id=l.asset_id WHERE l.user_id=$1 AND ((l.kind='canvas' AND l.ref=$2)
        OR (l.kind='chat' AND l.ref IN (SELECT thread_id FROM canvas.chat_threads WHERE user_id=$1 AND project_id=$2)))`,[project.user_id,id]);
    for (const row of rows) if (await inspectObject(row) !== "ready") throw new ApiError(409,"部分原件缺失或不匹配，请先恢复原件");
    await transaction(async client => {
        const actor = await admin(req,client);
        await checkSite(client,"write");
        const saved = await client.query(`UPDATE canvas.projects SET deleted_at=NULL,revision=revision+1,updated_at=now()
            WHERE user_id=$1 AND project_id=$2 AND revision=$3 AND deleted_at IS NOT NULL`,[project.user_id,id,revision]);
        if (!saved.rowCount) throw new ApiError(409,"画布状态已变化，请刷新");
        await client.query(`INSERT INTO canvas.audit_logs (actor_id,subject_id,action,resource_key,request_id)
            VALUES ($1,$2,'project.restore',$3,$4)`,[actor.id,project.user_id,id,res.locals.requestId]);
    });
    res.sendStatus(204);
});
