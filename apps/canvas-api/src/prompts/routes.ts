import { Router } from "express";
import { z } from "zod";
import { platformSource, type PlatformSource } from "@infinite-canvas/shared/prompt-sources";
import { db, transaction } from "../db.js";
import { account, admin, ApiError, recheck } from "../session.js";
import { checkSite } from "../site.js";
import { modelBase } from "../upstream.js";

export const promptRoutes = Router();
const management = "/admin/prompt-sources";
export const visibleSource = `s.source->>'enabled'='true' AND (s.source->'groups'='[]'::jsonb OR EXISTS (
    SELECT 1 FROM canvas.quota_assignments q WHERE q.user_id=$1 AND s.source->'groups' ? q.group_id::text))`;
const ordering = `(s.source->>'order')::int, s.id`;

promptRoutes.get("/prompt-sources", async (req, res) => {
    const user = await account(req);
    const { rows } = await db.query<{ source: PlatformSource }>(`SELECT source FROM canvas.prompt_sources s
        WHERE ${visibleSource} ORDER BY ${ordering}`, [user.id]);
    res.json(rows.map(({ source: { id, name, url, homepage, subscribed } }) => ({ id, name, url, homepage, subscribed })));
});

promptRoutes.get(management, async (req, res) => {
    await admin(req);
    const { rows: entries } = await db.query(`SELECT source,version FROM canvas.prompt_sources s ORDER BY ${ordering}`);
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
