import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { PLUGIN_API_VERSION, pluginIdFromName, pluginJsonSchema, readPluginClientFiles, readPluginPackage } from "@infinite-canvas/shared/plugins";
import { pluginSyncStoragePrefix } from "@infinite-canvas/shared/sync-data";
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
async function policy(client?: PoolClient) {
    const { rows: [row] } = await (client ?? db).query<{version:number;enabled:string[]}>(
        `SELECT version,enabled FROM canvas.plugin_policy ${client ? "FOR SHARE" : ""}`);
    // 部署删去依赖时，同步停止依赖它的版本，不自动改投新版本。
    let enabled = row.enabled.filter(key => records.has(key));
    while (true) {
        const next = enabled.filter(key => records.get(key)!.dependencies.every(dep => enabled.includes(dep)));
        if (next.length===enabled.length) return { version:row.version,enabled,unavailable:row.enabled.length-next.length };
        enabled = next;
    }
}

export async function requirePlugin(client:PoolClient,generation:string,owner:string,packageName?:string) {
    const entry = records.get(generation);
    if (!entry || entry.package.name!==packageName || entry.package.infiniteCanvas.id!==owner ||
        !(await policy(client)).enabled.includes(generation)) {
        throw new ApiError(403,"作品编辑器已停用或版本已变化，请重新打开作品");
    }
}

export const pluginRoutes = Router();
pluginRoutes.get("/admin/plugins",async (req,res) => {
    await admin(req);
    const { version,enabled,unavailable } = await policy();
    const { rows } = await db.query(`WITH owners AS (
        SELECT DISTINCT user_id,project_id,owner FROM canvas.projects p CROSS JOIN LATERAL (
            SELECT d->>'owner' AS owner FROM jsonb_array_elements(p.document->'pluginDomains') d
            UNION SELECT split_part(n->>'type',':',1) FROM jsonb_array_elements(p.document->'nodes') n WHERE n->>'type' LIKE '%:%'
        ) used
        UNION ALL SELECT user_id,work_id,record->'work'->>'owner' FROM canvas.works
    ) SELECT owner,count(*)::int AS affected FROM owners GROUP BY owner`);
    res.json({ version,unavailable,records:[...records].map(([key,{ files,...entry }]) => ({
        ...entry,enabled:enabled.includes(key),registry:"",installedAt:"",
        affected:rows.find(row => row.owner===getId(key))?.affected ?? 0,
    })) });
});
pluginRoutes.post("/admin/plugins",async (req,res) => {
    const { version,enabled,password } = z.object({
        version:z.number().int(),enabled:z.array(digest),password:z.string().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    checkList(enabled);
    await transaction(async client => {
        const actor = await admin(req,client);
        const result = await client.query("UPDATE canvas.plugin_policy SET version=version+1,enabled=$1 WHERE version=$2",[enabled,version]);
        if (!result.rowCount) throw new ApiError(409,"插件清单已更新，请刷新后重试");
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,'plugins.publish',$2,$3)`,[actor.id,`plugins/${version+1}`,res.locals.requestId]);
    });
    notifySite();
    res.sendStatus(204);
});
pluginRoutes.get("/plugins",async (req,res) => {
    await account(req);
    const { enabled } = await policy();
    res.json(enabled.map(key => {
        const { package:pkg,clientFiles } = records.get(key)!;
        return { package:pkg,clientFiles,enabled:true,installedAt:"",registry:"" };
    }));
});
pluginRoutes.get("/plugins/:generation/:instance/*file",async (req,res) => {
    await account(req);
    const { generation,file } = req.params;
    const entry = records.get(generation);
    const path = Array.isArray(file) ? file.join("/") : file;
    const bytes = entry?.files.get(path);
    if (!bytes || !(await policy()).enabled.includes(generation)) throw new ApiError(404,"该插件版本未开放");
    res.set({ "X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox" });
    res.type(path.split(".").pop() ?? "bin").send(bytes);
});

const dataInput = z.object({
    generation:digest,key:z.string().min(1).refine(key => !key.startsWith(pluginSyncStoragePrefix)),
    action:z.enum(["get","set","remove"]),value:pluginJsonSchema.optional(),
}).strict();
pluginRoutes.post("/plugins/data",async (req,res) => {
    const { generation,key,action,value } = dataInput.parse(req.body);
    const result = await transaction(async client => {
        const user = await account(req,client);
        const entry = records.get(generation);
        if (!entry || !(await policy(client)).enabled.includes(generation)) throw new ApiError(403,"插件版本已停用");
        const args = [user.id,entry.package.infiniteCanvas.id,entry.package.name,key];
        const where = "user_id=$1 AND plugin_id=$2 AND package_name=$3 AND key=$4";
        if (action==="get") return (await client.query(`SELECT value FROM canvas.plugin_data WHERE ${where}`,args)).rows[0]?.value ?? null;
        await checkSite(client,"write");
        if (action==="remove") await client.query(`DELETE FROM canvas.plugin_data WHERE ${where}`,args);
        else {
            if (value===undefined || /X-Amz-Signature=|data:(image|audio|video)\/|"(apiKey|secretAccessKey|authorization)"\s*:/i.test(JSON.stringify(value))) {
                throw new ApiError(400,"插件数据不能包含媒体原件、签名地址或密钥");
            }
            await client.query(`INSERT INTO canvas.plugin_data(user_id,plugin_id,package_name,key,value) VALUES ($1,$2,$3,$4,$5)
                ON CONFLICT (user_id,plugin_id,package_name,key) DO UPDATE SET value=EXCLUDED.value`,[...args,JSON.stringify(value)]);
        }
        return null;
    });
    res.json(result);
});
