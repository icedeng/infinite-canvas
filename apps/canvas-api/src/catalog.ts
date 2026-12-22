import { isDeepStrictEqual } from "node:util";
import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { catalogModel, channelTemplate, type CatalogEntry, type CatalogSection, type ChannelCatalog } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";
import { modelBase, readPolicy } from "./upstream.js";

export const catalog = Router();
const draft = z.object({ version:z.number().int().nonnegative(),entries:z.array(z.unknown()) }).strict();
const publish = draft.extend({ password:z.string().min(1),reason:z.string().trim().min(1) });
const stale = () => new ApiError(409,"推荐目录已更新，请重新加载并核对修改");

async function latest(section:CatalogSection,client:Pick<PoolClient,"query">=db) {
    const { rows:[row] } = await client.query<{version:number;entries:CatalogEntry[]}>(
        "SELECT version,entries FROM canvas.catalog_versions WHERE section=$1 ORDER BY version DESC LIMIT 1",[section]);
    return row ?? {version:0,entries:[]};
}

async function validate(client:PoolClient,section:CatalogSection,input:z.infer<typeof draft>) {
    const current = await latest(section,client);
    if (current.version!==input.version) throw stale();
    const entries:CatalogEntry[] = section==="models" ? z.array(catalogModel).parse(input.entries)
        : z.array(channelTemplate).parse(input.entries).map(item => ({
            ...item,baseUrl:modelBase(item.baseUrl),website:modelBase(item.website),
        }));
    const ids = new Set(entries.map(item => item.id));
    if (ids.size!==entries.length) throw new ApiError(400,"推荐项标识重复");
    const groups = [...new Set(entries.flatMap(item => item.groups))];
    const found = await client.query("SELECT id FROM canvas.user_groups WHERE id=ANY($1::uuid[]) FOR SHARE",[groups]);
    if (found.rowCount!==groups.length) throw new ApiError(409,"所选用户组已不存在");
    const previous = new Map(current.entries.map(item => [item.id,item]));
    const added = entries.filter(item => !previous.has(item.id)).length;
    const changed = entries.filter(item => previous.has(item.id) && !isDeepStrictEqual(previous.get(item.id),item)).length;
    const removed = current.entries.filter(item => !ids.has(item.id)).length;
    if (!added && !changed && !removed) throw new ApiError(400,"目录内容没有变化");
    const visible = entries.filter(item => item.enabled);
    const { rows:[{audience}] } = await client.query(`SELECT count(*)::int AS audience FROM canvas.users u
        LEFT JOIN canvas.quota_assignments q ON q.user_id=u.id
        WHERE u.status='active' AND ($1 OR q.group_id=ANY($2::uuid[]))`,
    [visible.some(item => !item.groups.length),visible.flatMap(item => item.groups)]);
    return {entries,added,changed,removed,audience};
}

for (const section of ["channel-templates","models"] as const) {
    const path = `/admin/${section}`;
    catalog.get(path,async (req,res) => {
        await admin(req);
        const {version} = z.object({version:z.coerce.number().int().positive().optional()}).strict().parse(req.query);
        const current = await latest(section);
        const {rows:groups} = await db.query("SELECT id,name FROM canvas.user_groups ORDER BY name");
        const {rows:history} = await db.query(`SELECT v.version,u.username AS actor,v.reason,v.created_at AS at
            FROM canvas.catalog_versions v JOIN canvas.users u ON u.id=v.actor_id
            WHERE v.section=$1 AND v.version<=$2 ORDER BY v.version DESC`,[section,current.version]);
        if (version!==undefined) {
            const {rows:[prior]} = await db.query("SELECT entries FROM canvas.catalog_versions WHERE section=$1 AND version=$2",[section,version]);
            if (!prior) throw new ApiError(404,"未找到该版本");
            current.entries = prior.entries;
        }
        res.json({...current,history,groups});
    });
    catalog.post(`${path}/preview`,async (req,res) => {
        await admin(req);
        const preview = await transaction(client => validate(client,section,draft.parse(req.body)));
        res.json(preview);
    });
    catalog.post(path,async (req,res) => {
        await admin(req);
        const input = publish.parse(req.body);
        await recheck(req,input.password);
        await transaction(async client => {
            const actor = await admin(req,client);
            const {entries} = await validate(client,section,input);
            const saved = await client.query(`INSERT INTO canvas.catalog_versions(section,version,entries,actor_id,reason)
                VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
            [section,input.version+1,JSON.stringify(entries),actor.id,input.reason]);
            if (!saved.rowCount) throw stale();
            await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
                VALUES ($1,'catalog.publish',$2,$3)`,[actor.id,`${section}/${input.version+1}`,res.locals.requestId]);
        });
        res.sendStatus(204);
    });
}

catalog.get("/channels/catalog",async (req,res) => {
    const user = await account(req);
    const {rows:[assignment]} = await db.query("SELECT group_id FROM canvas.quota_assignments WHERE user_id=$1",[user.id]);
    const policy = await readPolicy();
    const result:ChannelCatalog = {templates:[],models:[]};
    for (const section of ["channel-templates","models"] as const) {
        const {entries} = await latest(section);
        for (const item of entries.sort((a,b) => a.order-b.order)) {
            if (!item.enabled || (item.groups.length && !item.groups.includes(assignment?.group_id))) continue;
            if ("baseUrl" in item) {
                const {id,name,logo,description,website,baseUrl,listFormat} = item;
                const host = new URL(baseUrl).hostname;
                if (policy.denyHosts.includes(host) || (policy.allowHosts.length && !policy.allowHosts.includes(host))) continue;
                result.templates.push({id,name,logo,description,website,baseUrl,listFormat});
            } else {
                const {id,name,model,scriptId,disabledNote} = item;
                const blocked = policy.disabledModels.includes(model) || policy.disabledScripts.includes(scriptId);
                result.models.push({id,name,model,scriptId,disabled:blocked ? disabledNote || "已由模型访问策略停用" : null});
            }
        }
    }
    res.json(result);
});
