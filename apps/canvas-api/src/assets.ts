import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { db, transaction } from "./db.js";
import { account, ApiError } from "./session.js";
import { profile, storage, uploadLimit, uploadSeconds } from "./storage.js";
import { checkUpload } from "./quotas.js";

export const assets = Router();
const uuid = z.string().uuid();
const binding = z.object({ collection: z.enum(["images", "media", "previews","plugin-files"]), key: z.string().min(1) }).strict();
export const mediaMime = z.string().regex(/^(image\/(png|jpeg|webp|gif|avif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|wav|ogg|webm|flac|aac))$/);
const upload = z.object({
    mime: z.union([mediaMime,z.literal("application/octet-stream")]),
    originalMime: z.string().regex(/^[\x20-\x7e]*$/).optional(),
    bytes: z.number().int().positive(),
    binding: binding.optional(),
}).strict();

async function cancel(user: string, id: string) {
    await db.query("UPDATE canvas.assets SET reserved_until=NULL WHERE id=$1 AND user_id=$2 AND object_key IS NULL", [id,user]);
}

assets.post("/:id/cancel", async (req,res) => {
    const user = await account(req);
    await cancel(user.id, uuid.parse(req.params.id));
    res.sendStatus(204);
});

assets.post("/uploads", async (req, res) => {
    const { mime, bytes, binding,originalMime } = upload.parse(req.body);
    const plugin = binding?.collection === "plugin-files";
    if (plugin !== (mime === "application/octet-stream") || plugin !== (originalMime !== undefined)) throw new ApiError(400, "附件格式不匹配");
    if (binding && !plugin && binding.collection !== "media" && !mime.startsWith("image/")) throw new ApiError(400, "图片和预览只能上传图片文件");
    if (bytes > uploadLimit) throw new ApiError(413, "文件超过允许的大小");
    const id = randomUUID();
    const asset = await transaction(async client => {
        const user = await account(req,client);
        await checkUpload(client,user.id,mime,bytes);
        const { rows: [created] } = await client.query(`INSERT INTO canvas.assets
            (id,user_id,profile_id,mime,bytes,collection,storage_key,original_mime,reserved_until)
            SELECT $1,$2,id,$3,$4,$5,$6,$7,clock_timestamp()+$8*interval '1 second'
            FROM canvas.storage_profiles WHERE status='active' RETURNING profile_id,user_id`,
        [id,user.id,mime,bytes,binding?.collection,binding?.key,originalMime,uploadSeconds]);
        if (!created) throw new ApiError(409, "管理员尚未启用对象存储");
        return created;
    });
    try {
        const p = await profile(asset.profile_id);
        const store = storage(p);
        try {
            const url = await store.upload(`${p.prefix}/staging/${asset.user_id}/${id}`, mime, bytes);
            // 取消预占不能提前使已签发的上传授权失效。独立保留签名到期时间。
            await db.query("UPDATE canvas.assets SET upload_expires_at=$2 WHERE id=$1",[id,new Date(Date.now()+uploadSeconds*1000)]);
            res.status(201).json({ id,url });
        }
        finally { store.close(); }
    } catch (error) {
        await cancel(asset.user_id,id);
        throw error;
    }
});

assets.post("/:id/complete", async (req, res) => {
    const user = await account(req);
    const id = uuid.parse(req.params.id);
    const { rows: [asset] } = await db.query("SELECT *,reserved_until>now() AS valid FROM canvas.assets WHERE id = $1 AND user_id = $2", [id, user.id]);
    if (!asset) throw new ApiError(404, "文件不存在");
    if (asset.object_key) return void res.json({ id });
    if (!asset.valid) throw new ApiError(409, "上传已取消或过期，请重新上传");
    const p = await profile(asset.profile_id);
    const store = storage(p);
    const key = `${p.prefix}/staging/${user.id}/${id}`;
    const finalKey = `${p.prefix}/assets/${user.id}/${id}/${randomUUID()}`;
    try {
        const head = await store.head(key);
        if (head.ContentLength !== Number(asset.bytes) || head.ContentType !== asset.mime || !head.ETag) throw new ApiError(422, "文件大小或媒体类型不匹配");
        let digest: string | undefined;
        if (asset.collection === "plugin-files") digest = await store.digest(key,head.ETag);
        else {
            const mime = await store.mediaType(key, head.ETag);
            if (mime !== asset.mime && !(mime === "audio/x-wav" && asset.mime === "audio/wav")) {
                throw new ApiError(422, "文件内容与声明的媒体类型不符");
            }
        }
        await store.copy(key, finalKey, head.ETag);
        await transaction(async client => {
            const owner = await account(req,client);
            const saved = await client.query(`UPDATE canvas.assets SET object_key=$1,sha256=$4,reserved_until=NULL
                WHERE id=$2 AND user_id=$3 AND object_key IS NULL AND reserved_until>clock_timestamp()`, [finalKey,id,owner.id,digest]);
            if (!saved.rowCount) throw new ApiError(409, "上传已取消或过期，请重新上传");
        }).catch(async error => {
            // 连接中断时提交结果可能未知，只在明确未绑定时删除本次副本。
            if (error.code === "23505" || error instanceof ApiError) await store.remove(finalKey).catch(() => undefined);
            if (error.code === "23505") throw new ApiError(409, "该资源键已绑定其他文件，请使用新键");
            throw error;
        });
        await store.remove(key).catch(() => undefined);
        res.json({ id });
    } catch (error) {
        const ready = await db.query("SELECT 1 FROM canvas.assets WHERE id = $1 AND user_id = $2 AND object_key IS NOT NULL", [id, user.id]);
        if (ready.rowCount) return void res.json({ id });
        if (error instanceof ApiError) throw error;
        throw new ApiError(422, "文件尚未成功归档，请确认上传完成后重试");
    } finally { store.close(); }
});

assets.post("/resolve", async (req, res) => {
    const user = await account(req);
    const { collection, key } = binding.parse(req.body);
    const { rows: [asset] } = await db.query(`SELECT profile_id, object_key,original_mime FROM canvas.visible_assets
        WHERE user_id = $1 AND collection = $2 AND storage_key = $3 AND object_key IS NOT NULL`, [user.id, collection, key]);
    if (!asset) return void res.json(null);
    const store = storage(await profile(asset.profile_id));
    try { res.json({ url: await store.read(asset.object_key), originalMime: asset.original_mime }); }
    finally { store.close(); }
});

assets.post("/read-urls", async (req, res) => {
    const user = await account(req);
    const { ids } = z.object({ ids: z.array(uuid).nonempty() }).strict().parse(req.body);
    const { rows } = await db.query(`SELECT id, profile_id, object_key FROM canvas.visible_assets
        WHERE user_id = $1 AND id = ANY($2::uuid[]) AND object_key IS NOT NULL`, [user.id, ids]);
    if (rows.length !== new Set(ids).size) throw new ApiError(404, "文件不存在或尚未归档");
    const urls: Record<string, string> = {};
    for (const profileId of new Set(rows.map(row => row.profile_id))) {
        const store = storage(await profile(profileId));
        try {
            for (const row of rows) if (row.profile_id === profileId) urls[row.id] = await store.read(row.object_key);
        } finally { store.close(); }
    }
    res.json(urls);
});
