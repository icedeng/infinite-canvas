import { Router } from "express";
import { z } from "zod";
import type { PoolClient } from "pg";
import { pluginStandaloneWorkSchema, type PluginProjectDomainRecord } from "@infinite-canvas/shared/canvas/schema/canvas";
import { canCompareWorkSync, nextRecordUpdatedAt, sameWorkOwner, workSyncChangeSchema, type WorkSyncRecord } from "@infinite-canvas/shared/storage-data";
import { account, ApiError } from "./session.js";
import { db,transaction } from "./db.js";
import { checkSite } from "./site.js";
import { requirePlugin } from "./plugins.js";

export const works = Router();

export async function pluginAttachments(client: PoolClient, user: string, domains: PluginProjectDomainRecord[] = []) {
    const files = domains.flatMap(domain => domain.resources.map(ref => ({
        key: JSON.stringify([ref.owner,ref.key]), digest: ref.sha256,
    })));
    if (!files.length) return [];
    const { rows } = await client.query(`SELECT a.id FROM canvas.assets a
        JOIN jsonb_to_recordset($2::jsonb) AS r(key text,digest text) ON r.key=a.storage_key
        WHERE a.user_id=$1 AND a.collection='plugin-files' AND a.object_key IS NOT NULL
        AND (r.digest IS NULL OR r.digest=a.sha256)`,[user,JSON.stringify(files)]);
    if (rows.length !== files.length) throw new ApiError(422,"插件附件缺失或内容校验失败");
    return [...new Set(rows.map(row => row.id as string))];
}

works.get("/", async (req,res) => {
    const user = await account(req);
    if (req.query.id!==undefined) {
        const { id } = z.object({ id:z.string().min(1) }).strict().parse(req.query);
        const { rows:[row] } = await db.query("SELECT record FROM canvas.works WHERE user_id=$1 AND work_id=$2",[user.id,id]);
        return void res.json(row?.record ?? null);
    }
    if (req.query.summary === "1") {
        const { rows } = await db.query(`SELECT work_id AS id,record->'work'->>'title' AS title,record->'work'->>'owner' AS owner,
            record->>'updatedAt' AS "updatedAt" FROM canvas.works WHERE user_id=$1 ORDER BY (record->>'updatedAt')::timestamptz DESC`,[user.id]);
        return void res.json(rows);
    }
    const { rows } = await db.query(`SELECT record FROM canvas.works WHERE user_id=$1 ORDER BY (record->>'updatedAt')::timestamptz DESC`,[user.id]);
    res.json(rows.map(row => row.record));
});

const write = z.union([
    z.object({ create: z.boolean(),work: pluginStandaloneWorkSchema,generation:z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    workSyncChangeSchema.extend({ generation:z.string().regex(/^[0-9a-f]{64}$/).optional() }),
]);
works.post("/",async (req,res) => {
    const data = write.parse(req.body);
    const work = "next" in data ? data.next.work : data.work;
    if (work.pluginDomains.some(domain => domain.owner !== work.owner || (domain.packageName && domain.packageName !== work.packageName))) {
        throw new ApiError(422,"独立作品与插件归属不一致");
    }
    if (/"(?:blob:|data:(?:image|video|audio)\/)|X-Amz-Signature=|"(?:apiKey|secretAccessKey|authorization)"\s*:/i.test(JSON.stringify(work))) {
        throw new ApiError(400,"作品不能保存临时地址或密钥");
    }
    const result = await transaction(async client => {
        const { id } = await account(req,client);
        await checkSite(client,"write");
        const { rows } = await client.query<{record: WorkSyncRecord}>("SELECT record FROM canvas.works WHERE user_id=$1 AND work_id=$2 FOR UPDATE",[id,work.workId]);
        const current = rows[0]?.record ?? null;
        if ("next" in data) {
            if ((data.expected && data.expected.id !== data.next.id) || !canCompareWorkSync(current,data.expected,data.next)) return false;
            if (current || data.generation) await requirePlugin(client,id,data.generation ?? "",work.owner,work.packageName);
        } else {
            await requirePlugin(client,id,data.generation,work.owner,work.packageName);
            if (data.create && current) return sameWorkOwner(current.work,work) && current.work.title === work.title;
            if (!data.create && !current) throw new ApiError(404,"独立作品不存在");
            if (current && !sameWorkOwner(current.work,work)) throw new ApiError(409,"不能更换作品所属插件");
        }
        const record = "next" in data ? data.next : { id: work.workId,work,updatedAt: nextRecordUpdatedAt(current?.updatedAt) };
        const refs = await pluginAttachments(client,id,work.pluginDomains);
        const saved = await client.query(current
            ? "UPDATE canvas.works SET record=$3 WHERE user_id=$1 AND work_id=$2"
            : "INSERT INTO canvas.works (user_id,work_id,record) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [id,work.workId,record]);
        if (!saved.rowCount) return false;
        await client.query("DELETE FROM canvas.work_assets WHERE user_id=$1 AND work_id=$2",[id,work.workId]);
        if (refs.length) await client.query("INSERT INTO canvas.work_assets (user_id,work_id,asset_id) SELECT $1,$2,unnest($3::uuid[])",[id,work.workId,refs]);
        return true;
    });
    res.json(result);
});
