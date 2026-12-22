import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { PLUGIN_API_VERSION, pluginIdFromName, pluginJsonSchema, readPluginClientFiles, readPluginPackage } from "@infinite-canvas/shared/plugins";
import { pluginSyncSnapshotSchema, pluginSyncStoragePrefix } from "@infinite-canvas/shared/sync-data";
import { db,transaction } from "./db.js";
import { account,admin,ApiError,recheck } from "./session.js";
import { checkSite,notifySite } from "./site.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const pointer = z.object({
    package:z.unknown(),pluginApi:z.literal(PLUGIN_API_VERSION),
    dependencies:z.array(digest).default([]),
    clientFiles:z.object({ generation:digest,files:z.array(z.string()),styles:z.array(z.string()) }).strict(),
}).strict();

// 清单与产物来自只读部署目录。按 SDK 发布顺序核验内容，一次加载后只提供已验证的字节。
async function catalog(root: string) {
    const manifest = z.array(pointer).parse(JSON.parse(await readFile(join(root,"reviewed.json"),"utf8")));
    const records = new Map<string,{
        package:ReturnType<typeof readPluginPackage>; clientFiles:ReturnType<typeof readPluginClientFiles>;
        pluginApi:number; dependencies:string[]; files:Map<string,Buffer>;
    }>();
    for (const item of manifest) {
        const pkg = readPluginPackage(item.package);
        const { id,icon,readme } = pkg.infiniteCanvas;
        const { generation,files,styles } = item.clientFiles;
        if (pluginIdFromName(pkg.name)!==id || records.has(generation)) throw new Error("插件身份或版本冲突");
        const clientFiles = readPluginClientFiles(pkg,generation,{ files,styles });
        const hash = createHash("sha256").update(JSON.stringify(item.package));
        const content = new Map<string,Buffer>();
        for (const file of new Set([...files,icon,readme])) {
            if (!file) continue;
            const bytes = await readFile(join(root,id,generation,file));
            hash.update(file).update(createHash("sha256").update(bytes).digest());
            if (files.includes(file)) content.set(file,bytes);
        }
        if (hash.digest("hex")!==generation) throw new Error(`插件校验失败 ${id}`);
        records.set(generation,{ package:pkg,clientFiles,pluginApi:item.pluginApi,dependencies:item.dependencies,files:content });
    }
    return records;
}
const records = process.env.CANVAS_PLUGIN_DIRECTORY ? await catalog(process.env.CANVAS_PLUGIN_DIRECTORY) : new Map() as Awaited<ReturnType<typeof catalog>>;
const getId = (generation:string) => records.get(generation)?.package.infiniteCanvas.id;
function checkList(enabled:string[]) {
    if (new Set(enabled.map(getId)).size!==enabled.length) throw new ApiError(409,"每个插件只能启用一个部署版本");
    for (const generation of enabled) {
        const entry = records.get(generation);
        if (!entry || entry.dependencies.some(dep => !enabled.includes(dep))) throw new ApiError(409,"版本未部署或缺少指定的依赖版本");
    }
}
function available(keys:string[]) {
    // 部署删去依赖时，同步停止依赖它的版本，不自动改投新版本。
    let enabled = keys.filter(key => records.has(key));
    while (true) {
        const next = enabled.filter(key => records.get(key)!.dependencies.every(dep => enabled.includes(dep)));
        if (next.length===enabled.length) return next;
        enabled = next;
    }
}

async function policy(user:string,client?:PoolClient) {
    // 写操作已锁定账号，同步锁定插件版本，调组或下架后不能沿用旧页面的清单。
    const { rows:[row] } = await (client ?? db).query<{enabled:string[]}>(
        `SELECT coalesce(p.overrides->(a.group_id::text),to_jsonb(p.enabled)) AS enabled
         FROM canvas.plugin_policy p LEFT JOIN canvas.quota_assignments a ON a.user_id=$1
         ${client ? "FOR SHARE OF p" : ""}`,[user]);
    return available(row.enabled);
}

export async function requirePlugin(client:PoolClient,user:string,generation:string,owner:string,packageName?:string) {
    const entry = records.get(generation);
    if (!entry || entry.package.name!==packageName || entry.package.infiniteCanvas.id!==owner ||
        !(await policy(user,client)).includes(generation)) {
        throw new ApiError(403,"作品编辑器已停用或版本已变化，请重新打开作品");
    }
}

export const pluginRoutes = Router();
const groupKey = z.string().uuid().toLowerCase();
async function scope(client:PoolClient,groupId:string|null,write=false) {
    const {rows:[{version:groupVersion}]} = await client.query("SELECT version FROM canvas.quota_policy FOR SHARE");
    const {rows:groups} = await client.query("SELECT id,name FROM canvas.user_groups ORDER BY name");
    if (groupId && !groups.some(group => group.id===groupId)) throw new ApiError(409,"用户组已不存在");
    const {rows:[row]} = await client.query<{version:number;enabled:string[];overrides:Record<string,string[]>}>(
        `SELECT version,enabled,overrides FROM canvas.plugin_policy FOR ${write ? "UPDATE" : "SHARE"}`);
    const selected = groupId ? row.overrides[groupId] ?? null : row.enabled;
    return {...row,selected,groupVersion,groups};
}
pluginRoutes.get("/admin/plugins",async (req,res) => {
    await admin(req);
    const groupId = groupKey.optional().parse(req.query.groupId) ?? null;
    res.json(await transaction(async client => {
        const current = await scope(client,groupId);
        const keys = current.selected ?? current.enabled;
        const enabled = available(keys);
        const { rows:[{members,counts}] } = await client.query(`WITH audience AS (
            SELECT u.id AS user_id FROM canvas.users u LEFT JOIN canvas.quota_assignments a ON a.user_id=u.id
            WHERE CASE WHEN $1::uuid IS NULL THEN a.group_id IS NULL OR a.group_id<>ALL($2::uuid[]) ELSE a.group_id=$1 END
        ), owners AS (
            SELECT DISTINCT user_id,project_id,owner FROM canvas.projects p JOIN audience USING(user_id) CROSS JOIN LATERAL (
                SELECT d->>'owner' AS owner FROM jsonb_array_elements(p.document->'pluginDomains') d
                UNION SELECT split_part(n->>'type',':',1) FROM jsonb_array_elements(p.document->'nodes') n WHERE n->>'type' LIKE '%:%'
            ) used
            UNION ALL SELECT user_id,work_id,record->'work'->>'owner' FROM canvas.works JOIN audience USING(user_id)
        ) SELECT (SELECT count(*)::int FROM audience) AS members,jsonb_object_agg(owner,affected) AS counts
          FROM (SELECT owner,count(*) AS affected FROM owners WHERE owner IS NOT NULL GROUP BY owner) totals`,
        [groupId,Object.keys(current.overrides)]);
        const {rows:history} = await client.query(`SELECT e.version,u.username AS actor,e.reason,e.created_at AS "createdAt",
            e.before_enabled AS previous FROM canvas.plugin_events e JOIN canvas.users u ON u.id=e.actor_id
            WHERE e.group_id IS NOT DISTINCT FROM $1 ORDER BY e.version DESC`,[groupId]);
        return { version:current.version,groupVersion:current.groupVersion,groups:current.groups,members,history,
            inherited:current.selected===null,defaults:available(current.enabled),unavailable:keys.length-enabled.length,
            records:[...records].map(([key,{ files,...entry }]) => ({
                ...entry,enabled:enabled.includes(key),registry:"",installedAt:"",
                affected:counts?.[getId(key)!] ?? 0,
            })) };
    }));
});
pluginRoutes.post("/admin/plugins",async (req,res) => {
    const { version,groupVersion,groupId,enabled,password,reason } = z.object({
        version:z.number().int(),groupVersion:z.number().int(),groupId:groupKey.nullable(),
        enabled:z.array(digest).nullable(),password:z.string().min(1),reason:z.string().trim().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    if (!groupId && !enabled) throw new ApiError(400,"默认清单不能继承");
    if (enabled) checkList(enabled);
    await transaction(async client => {
        const actor = await admin(req,client);
        const current = await scope(client,groupId,true);
        if (current.version!==version || current.groupVersion!==groupVersion) throw new ApiError(409,"插件清单或分组已更新，请刷新后重试");
        if (groupId) {
            if (enabled) current.overrides[groupId] = enabled;
            else delete current.overrides[groupId];
        }
        await client.query("UPDATE canvas.plugin_policy SET version=version+1,enabled=$1,overrides=$2",
            [groupId ? current.enabled : enabled,current.overrides]);
        await client.query(`INSERT INTO canvas.plugin_events(version,group_id,actor_id,before_enabled,after_enabled,reason)
            VALUES ($1,$2,$3,$4,$5,$6)`,[version+1,groupId,actor.id,current.selected,enabled,reason]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,'plugins.publish',$2,$3)`,[actor.id,`plugins/${version+1}/${groupId ?? "default"}`,res.locals.requestId]);
    });
    notifySite();
    res.sendStatus(204);
});
pluginRoutes.get("/plugins",async (req,res) => {
    const user = await account(req);
    const enabled = await policy(user.id);
    res.json(enabled.map(key => {
        const { package:pkg,clientFiles } = records.get(key)!;
        return { package:pkg,clientFiles,enabled:true,installedAt:"",registry:"" };
    }));
});
pluginRoutes.get("/plugins/:generation/:instance/*file",async (req,res) => {
    const user = await account(req);
    const { generation,file } = req.params;
    const entry = records.get(generation);
    const path = Array.isArray(file) ? file.join("/") : file;
    const bytes = entry?.files.get(path);
    if (!bytes || !(await policy(user.id)).includes(generation)) throw new ApiError(404,"该插件版本未开放");
    res.set({ "X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox" });
    res.type(path.split(".").pop() ?? "bin").send(bytes);
});

const dataInput = z.union([z.object({
    generation:digest,key:z.string().min(1).refine(key => !key.startsWith(pluginSyncStoragePrefix)),
    action:z.enum(["get","set","remove"]),value:pluginJsonSchema.optional(),
}).strict(),z.object({
    generation:digest,key:z.string(),action:z.literal("readDomain"),
}).strict(),z.object({
    generation:digest,key:z.string(),action:z.literal("compareDomain"),
    expected:pluginSyncSnapshotSchema.nullable(),value:pluginSyncSnapshotSchema,
}).strict()]);
pluginRoutes.post("/plugins/data",async (req,res) => {
    const input = dataInput.parse(req.body);
    const { generation,key,action } = input;
    const result = await transaction(async client => {
        const user = await account(req,client);
        const entry = records.get(generation);
        if (!entry || !(await policy(user.id,client)).includes(generation)) throw new ApiError(403,"插件版本已停用");
        const owner = entry.package.infiniteCanvas.id;
        const args = [user.id,owner,entry.package.name,key];
        const where = "user_id=$1 AND plugin_id=$2 AND package_name=$3 AND key=$4";
        if (action==="readDomain" || action==="compareDomain") {
            const prefix = `${pluginSyncStoragePrefix}${owner}:`;
            if (!key.startsWith(prefix) || key.length===prefix.length) throw new ApiError(400,"业务域不属于当前插件");
        }
        if (action==="get" || action==="readDomain") return (await client.query(`SELECT value FROM canvas.plugin_data WHERE ${where}`,args)).rows[0]?.value ?? null;
        await checkSite(client,"write");
        if (action==="remove") await client.query(`DELETE FROM canvas.plugin_data WHERE ${where}`,args);
        else {
            const value = input.value;
            if (value===undefined || /X-Amz-Signature=|data:(image|audio|video)\/|"blob:|"(apiKey|secretAccessKey|authorization)"\s*:/i.test(JSON.stringify(value))) {
                throw new ApiError(400,"插件数据不能包含媒体原件、签名地址或密钥");
            }
            if (action==="compareDomain") {
                // account 已锁定账号，覆盖首次并发创建。用 jsonb 比较以免数据库重排对象键导致误判。
                const {rows:[current]} = await client.query(`SELECT value=$5::jsonb AS matches FROM canvas.plugin_data WHERE ${where} FOR UPDATE`,
                    [...args,JSON.stringify(input.expected)]);
                if (current ? !current.matches : input.expected!==null) return false;
                if (input.expected && input.expected.dataVersion!==input.value.dataVersion) throw new ApiError(409,"插件数据版本不一致");
            }
            await client.query(`INSERT INTO canvas.plugin_data(user_id,plugin_id,package_name,key,value) VALUES ($1,$2,$3,$4,$5)
                ON CONFLICT (user_id,plugin_id,package_name,key) DO UPDATE SET value=EXCLUDED.value`,[...args,JSON.stringify(value)]);
            if (action==="compareDomain") {
                const files = new Set(input.value.records.flatMap(record => record.files.map(file => JSON.stringify([owner,file.key]))));
                await client.query(`DELETE FROM canvas.plugin_assets WHERE ${where}`,args);
                if (files.size) {
                    const saved = await client.query(`INSERT INTO canvas.plugin_assets(user_id,plugin_id,package_name,key,asset_id)
                        SELECT user_id,$2,$3,$4,id FROM canvas.assets WHERE user_id=$1 AND collection='plugin-files'
                        AND object_key IS NOT NULL AND storage_key=ANY($5::text[])`,[...args,[...files]]);
                    if (saved.rowCount!==files.size) throw new ApiError(422,"业务域引用的插件附件尚未归档");
                }
                return true;
            }
        }
        return null;
    });
    res.json(result);
});
