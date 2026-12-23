import { Router } from "express";
import { z } from "zod";
import { platformSource, type SourceEntry } from "@infinite-canvas/shared/prompt-sources";
import { db, transaction } from "../db.js";
import { account, admin, ApiError, recheck } from "../session.js";
import { checkSite } from "../site.js";
import { modelBase } from "../upstream.js";
import { readSource } from "./import.js";
import { logFields, syncSource } from "./sync.js";

export const promptRoutes = Router();
const management = "/admin/prompt-sources";
const visibleSource = `s.source->>'enabled'='true' AND (s.source->'groups'='[]'::jsonb OR EXISTS (
    SELECT 1 FROM canvas.quota_assignments q WHERE q.user_id=$1 AND s.source->'groups' ? q.group_id::text))`;
const status = (publicOnly: boolean) => `jsonb_build_object('count',(SELECT ${publicOnly ? "count(DISTINCT p.content_key)" : "count(*)"}
    FROM canvas.prompts p WHERE p.source_id=s.id AND p.active ${publicOnly ? `AND NOT EXISTS (
        SELECT 1 FROM canvas.prompt_reviews r WHERE r.content_key=p.content_key AND r.state='hidden')` : ""}),
    'lastSuccessAt',s.last_success,'lastError',s.last_error) AS status`;
const ordering = `(s.source->>'order')::int, s.id`;

promptRoutes.get("/prompt-sources", async (req, res) => {
    const user = await account(req);
    const { rows } = await db.query<SourceEntry>(`SELECT source,${status(true)} FROM canvas.prompt_sources s
        WHERE ${visibleSource} ORDER BY ${ordering}`, [user.id]);
    res.json(rows.map(({ source: { id, name, homepage, subscribed }, status }) => ({ id, name, homepage, subscribed, ...status })));
});

promptRoutes.get(management, async (req, res) => {
    await admin(req);
    const { rows: entries } = await db.query(`SELECT source,version,${status(false)} FROM canvas.prompt_sources s ORDER BY ${ordering}`);
    const { rows: groups } = await db.query("SELECT id,name FROM canvas.user_groups ORDER BY name");
    res.json({ entries, groups });
});

promptRoutes.post(management, async (req, res) => {
    await admin(req);
    const { source, version, password } = z.object({ source: platformSource, version: z.number().int().nonnegative(), password: z.string().min(1) }).strict().parse(req.body);
    modelBase(source.url);
    modelBase(source.homepage);
    await recheck(req, password);
    await transaction(async client => {
        const actor = await admin(req, client);
        await checkSite(client, "write");
        const groups = await client.query("SELECT id FROM canvas.user_groups WHERE id=ANY($1::uuid[]) FOR SHARE", [source.groups]);
        if (groups.rowCount !== source.groups.length) throw new ApiError(409, "用户组无效，请重新加载");
        const saved = version ? await client.query(`UPDATE canvas.prompt_sources SET source=$2,version=version+1
            WHERE id=$1 AND version=$3`, [source.id, source, version])
            : await client.query("INSERT INTO canvas.prompt_sources(id,source) VALUES ($1,$2) ON CONFLICT DO NOTHING", [source.id, source]);
        if (!saved.rowCount) throw new ApiError(409, "来源标识或名称重复，或配置已更新，请重新加载");
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,'prompt.source.save',$2,$3)`, [actor.id, `${source.id}/${version + 1}`, res.locals.requestId]);
    }).catch(error => {
        if (error.code === "23505") throw new ApiError(409, "来源名称已存在");
        throw error;
    });
    res.sendStatus(204);
});

promptRoutes.post(`${management}/preview`, async (req, res) => {
    await admin(req);
    const source = platformSource.parse(req.body);
    modelBase(source.url);
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const items = await readSource(source, controller.signal, true);
    res.json({ count: items.length, sample: items[0] });
});

promptRoutes.post(`${management}/:id/sync`, async (req, res) => {
    await admin(req);
    const { version } = z.object({ version: z.number().int().positive() }).parse(req.body);
    const { rows: [entry] } = await db.query<SourceEntry>("SELECT source,version FROM canvas.prompt_sources WHERE id=$1 AND version=$2", [req.params.id, version]);
    if (!entry) throw new ApiError(409, "来源已变更，请重新加载");
    res.json(await syncSource(entry, req));
});

promptRoutes.get(`${management}/:id/logs`, async (req, res) => {
    await admin(req);
    const { rows } = await db.query(`SELECT ${logFields} FROM canvas.prompt_sync_logs WHERE source_id=$1 ORDER BY id DESC`, [req.params.id]);
    res.json(rows);
});

promptRoutes.post("/prompts/search", async (req, res) => {
    const user = await account(req);
    const { ids, keyword, tags, offset, count } = z.object({ ids: z.array(z.string()), keyword: z.string(), tags: z.array(z.string()),
        offset: z.number().int().nonnegative(), count: z.number().int().positive().max(100) }).strict().parse(req.body);
    const { rows: [page] } = await db.query(`WITH matches AS (
        SELECT p.id,p.item,p.position,p.content_key,s.source,s.id AS sid,coalesce(r.state='featured',false) AS featured
        FROM canvas.prompts p JOIN canvas.prompt_sources s ON p.source_id=s.id LEFT JOIN canvas.prompt_reviews r USING(content_key)
        WHERE ${visibleSource} AND s.id=ANY($2::text[]) AND p.active AND r.state IS DISTINCT FROM 'hidden' AND ($3='' OR strpos(lower(concat_ws(' ',
        p.item->>'title', p.item->>'prompt', p.item->>'description', s.source->>'name', p.item->>'tags')),lower($3))>0)
    ), filtered AS (
        SELECT DISTINCT ON (content_key) * FROM matches WHERE cardinality($4::text[])=0 OR item->'tags' ?| $4::text[]
        ORDER BY content_key,(source->>'order')::int,sid,position,id
    )
    SELECT (SELECT count(*)::int FROM filtered) AS total,
        ARRAY(SELECT DISTINCT jsonb_array_elements_text(item->'tags') FROM matches ORDER BY 1) AS tags,
        ARRAY(SELECT item || jsonb_build_object('id',sid||':'||id,'sourceId',sid,'category',source->>'name',
            'featured',featured,'license',source->>'license','githubUrl',coalesce(nullif(item->>'sourceUrl',''),source->>'homepage'))
            FROM filtered ORDER BY featured DESC,(source->>'order')::int,sid,position,id OFFSET $5 LIMIT $6) AS items`,
    [user.id, ids, keyword.trim(), tags, offset, count]);
    res.json(page);
});

promptRoutes.get("/admin/prompts", async (req, res) => {
    await admin(req);
    const { source, keyword, state, offset, count } = z.object({
        source: z.string(), keyword: z.string().trim(), state: z.enum(["all", "normal", "featured", "hidden", "duplicates"]),
        offset: z.coerce.number().int().nonnegative(), count: z.coerce.number().int().positive().max(100),
    }).strict().parse(req.query);
    const { rows: [page] } = await db.query(`WITH catalog AS (
        SELECT p.content_key AS key,p.item,p.source_id AS "sourceId",s.source->>'name' AS name,s.source->>'homepage' AS homepage,
            s.source->>'license' AS license,(s.source->>'enabled')::boolean AS enabled,
            coalesce(r.state,'normal') AS state,coalesce(r.version,0) AS version,
            count(*) OVER (PARTITION BY p.content_key)::int AS copies
        FROM canvas.prompts p JOIN canvas.prompt_sources s ON s.id=p.source_id
        LEFT JOIN canvas.prompt_reviews r USING(content_key) WHERE p.active
    ), hits AS (
        SELECT * FROM catalog WHERE ($1='' OR "sourceId"=$1) AND ($2='' OR strpos(lower(concat_ws(' ',
            item->>'title',item->>'prompt',item->>'author',item->>'tags')),lower($2))>0)
            AND ($3='all' OR state=$3 OR ($3='duplicates' AND copies>1))
    ) SELECT (SELECT count(*)::int FROM hits) AS total, ARRAY(SELECT to_jsonb(h) FROM hits h
        ORDER BY (state='featured') DESC,key,"sourceId",item->>'id' OFFSET $4 LIMIT $5) AS items`,
    [source, keyword, state, offset, count]);
    res.json(page);
});

promptRoutes.post("/admin/prompts", async (req, res) => {
    await admin(req);
    const { key, version, state } = z.object({ key: z.string().min(1), version: z.number().int().nonnegative(),
        state: z.enum(["normal", "featured", "hidden"]) }).strict().parse(req.body);
    await transaction(async client => {
        const actor = await admin(req, client);
        await checkSite(client, "write");
        const content = await client.query("SELECT 1 FROM canvas.prompts WHERE content_key=$1 AND active FOR SHARE", [key]);
        if (!content.rowCount) throw new ApiError(409, "提示词已变更，请刷新后核对");
        const result = version ? await client.query(`UPDATE canvas.prompt_reviews SET state=$2,version=version+1
            WHERE content_key=$1 AND version=$3`, [key, state, version])
            : await client.query("INSERT INTO canvas.prompt_reviews(content_key,state) VALUES ($1,$2) ON CONFLICT DO NOTHING", [key, state]);
        if (!result.rowCount) throw new ApiError(409, "其他管理员已处理此内容，请刷新后核对");
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,$2,$3,$4)`, [actor.id, `prompt.review.${state}`, key, res.locals.requestId]);
    });
    res.sendStatus(204);
});
