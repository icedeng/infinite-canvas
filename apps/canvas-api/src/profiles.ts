import { randomUUID } from "node:crypto";
import { verify } from "@node-rs/argon2";
import { Router, type Request } from "express";
import { z } from "zod";
import type { StorageProfile } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { admin, ApiError } from "./session.js";
import { type StoredProfile, encryptCredentials, fields, probe, profile, profileInput, readCredentials, storage } from "./storage.js";

export const profiles = Router();
const uuid = z.string().uuid();
async function recheck(req: Request, password: string) {
    const user = await admin(req);
    const { rows: [row] } = await db.query("SELECT password_hash FROM canvas.users WHERE id = $1", [user.id]);
    if (!await verify(row.password_hash, password)) throw new ApiError(403, "管理员密码验证失败");
}

profiles.use(async (req, _res, next) => { await admin(req); next(); });
profiles.get("/", async (_req, res) => {
    const { rows } = await db.query<StorageProfile>(`SELECT ${fields}, p.key_hint AS "keyHint",
        (SELECT count(*)::int FROM canvas.assets WHERE profile_id = p.id) AS "references"
        FROM canvas.storage_profiles p ORDER BY (p.status = 'active') DESC, p.created_at DESC`);
    res.json(rows);
});

profiles.post("/", async (req, res) => {
    const input = profileInput.safeParse(req.body);
    if (!input.success) throw new ApiError(400, "请检查允许的存储地址、区域、桶名和目录前缀");
    const { name, endpoint, region, bucket, prefix, pathStyle, sourceId, password, accessKeyId, secretAccessKey } = input.data;
    await recheck(req, password);
    const id = randomUUID();
    let keys = { accessKeyId, secretAccessKey };
    if (sourceId && !accessKeyId && !secretAccessKey) {
        const old = await profile(sourceId);
        if (old.endpoint !== endpoint || old.bucket !== bucket || old.region !== region || old.pathStyle !== pathStyle || old.prefix !== prefix) {
            throw new ApiError(400, "更换存储目标时必须重新填写凭据");
        }
        keys = readCredentials(old);
    }
    if (!keys.accessKeyId || !keys.secretAccessKey) throw new ApiError(400, "请同时填写访问标识和密钥");
    const hint = keys.accessKeyId.length > 4 ? `••••${keys.accessKeyId.slice(-4)}` : "已配置";
    await transaction(async client => {
        const actor = await admin(req, client);
        await client.query(`INSERT INTO canvas.storage_profiles (id, name, endpoint, region, bucket, prefix, path_style, credentials, key_hint)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, name, endpoint, region, bucket, prefix, pathStyle, encryptCredentials(id, keys), hint]);
        await client.query(`INSERT INTO canvas.audit_logs (actor_id, action, resource_id, request_id) VALUES ($1,'storage.create',$2,$3)`, [actor.id,id,res.locals.requestId]);
    });
    res.status(201).json({ id });
});

profiles.post("/:id/test", async (req, res) => {
    const p = await profile(uuid.parse(req.params.id));
    const { password } = z.object({ password: z.string() }).strict().parse(req.body);
    await recheck(req, password);
    await transaction(async client => {
        const actor = await admin(req, client);
        await client.query(`UPDATE canvas.storage_profiles SET checked_at = NULL, probe_id = NULL, problem = '验证尚未完成' WHERE id = $1`, [p.id]);
        await client.query(`INSERT INTO canvas.audit_logs (actor_id, action, resource_id, request_id) VALUES ($1,'storage.test',$2,$3)`, [actor.id, p.id, res.locals.requestId]);
    });
    try {
        const result = await probe(p);
        const saved = await db.query("UPDATE canvas.storage_profiles SET probe_id = $1 WHERE id = $2 AND credentials = $3", [result.id, p.id, p.credentials]);
        if (!saved.rowCount) throw new ApiError(409, "配置已变化，请重新测试");
        res.json(result);
    } catch (error) {
        await transaction(async client => {
            const actor = await admin(req, client);
            await client.query("UPDATE canvas.storage_profiles SET problem = $2 WHERE id = $1 AND credentials = $3 AND probe_id IS NULL AND checked_at IS NULL", [p.id, error instanceof ApiError ? error.message : "服务端验证失败", p.credentials]);
            await client.query(`INSERT INTO canvas.audit_logs (actor_id, action, resource_id, request_id) VALUES ($1,'storage.test.failed',$2,$3)`, [actor.id, p.id, res.locals.requestId]);
        });
        throw error;
    }
});

profiles.post("/:id/confirm", async (req, res) => {
    const p = await profile(uuid.parse(req.params.id));
    const { id, content } = z.object({ id: uuid, content: z.string() }).strict().parse(req.body);
    if (p.probeId !== id) throw new ApiError(409, "本次验证已失效，请重新测试");
    const store = storage(p);
    const source = `${p.prefix}/checks/${id}`;
    const key = `${source}-web`;
    let ok = false;
    try {
        ok = !!content && await store.text(source) === content && await store.text(key) === id;
    } catch { ok = false; }
    finally {
        const cleanup = await Promise.allSettled([store.remove(key), store.remove(source)]);
        if (cleanup.some(result => result.status === "rejected")) ok = false;
        store.close();
    }
    const problem = ok ? null : "浏览器上传或读取失败，请核对存储桶 CORS 和签名权限";
    await transaction(async client => {
        const actor = await admin(req, client);
        const result = await client.query(`UPDATE canvas.storage_profiles SET probe_id = NULL,
            checked_at = CASE WHEN $3::text IS NULL THEN now() END, problem = $3 WHERE id = $1 AND probe_id = $2`, [p.id, id, problem]);
        if (!result.rowCount) throw new ApiError(409, "配置已变化，请重新测试");
        await client.query(`INSERT INTO canvas.audit_logs (actor_id, action, resource_id, request_id) VALUES ($1,$2,$3,$4)`,
            [actor.id, ok ? "storage.test.passed" : "storage.test.failed", p.id, res.locals.requestId]);
    });
    if (problem) throw new ApiError(422, problem);
    res.sendStatus(204);
});

profiles.post("/:id/enable", async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { password, current } = z.object({ password: z.string(), current: uuid.nullable() }).strict().parse(req.body);
    await recheck(req, password);
    await transaction(async client => {
        const actor = await admin(req, client);
        await client.query("LOCK TABLE canvas.storage_profiles IN SHARE ROW EXCLUSIVE MODE");
        const active = await client.query("SELECT id FROM canvas.storage_profiles WHERE status = 'active'");
        if ((active.rows[0]?.id ?? null) !== current) throw new ApiError(409, "当前写入目标已变化，请刷新后重试");
        await client.query("UPDATE canvas.storage_profiles SET status = 'history' WHERE status = 'active'");
        const result = await client.query("UPDATE canvas.storage_profiles SET status = 'active' WHERE id = $1 AND checked_at IS NOT NULL", [id]);
        if (!result.rowCount) throw new ApiError(409, "请先通过服务端和浏览器读写验证");
        // 同目标凭据轮换时同步旧版本，否则撤销旧密钥会导致历史原件无法读取。
        const { rows: [next] } = await client.query<StoredProfile>(`SELECT ${fields}, p.credentials, p.key_hint AS "keyHint" FROM canvas.storage_profiles p WHERE id = $1`, [id]);
        const old = await client.query(`SELECT id FROM canvas.storage_profiles WHERE status = 'history'
            AND endpoint = $1 AND region = $2 AND bucket = $3 AND prefix = $4 AND path_style = $5`,
        [next.endpoint, next.region, next.bucket, next.prefix, next.pathStyle]);
        for (const row of old.rows) {
            await client.query("UPDATE canvas.storage_profiles SET credentials = $1, checked_at = NULL, probe_id = NULL, key_hint = $3, problem = NULL WHERE id = $2",
                [encryptCredentials(row.id, readCredentials(next)), row.id, next.keyHint]);
        }
        await client.query(`INSERT INTO canvas.audit_logs (actor_id, action, resource_id, request_id) VALUES ($1,'storage.enable',$2,$3)`, [actor.id,id,res.locals.requestId]);
    });
    res.sendStatus(204);
});
