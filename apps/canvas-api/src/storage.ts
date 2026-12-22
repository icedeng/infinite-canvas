import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { S3Client, GetObjectCommand, PutObjectCommand, CopyObjectCommand, HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { fileTypeFromStream } from "file-type";
import { z } from "zod";
import type { StorageProfile } from "@infinite-canvas/shared/wayvia";
import { db } from "./db.js";
import { config } from "./config.js";
import { ApiError } from "./session.js";

const positive = z.coerce.number().int().positive();
const settings = z.object({
    CANVAS_MASTER_KEY_FILE: z.string().min(1),
    CANVAS_S3_ORIGINS: z.string().min(1),
    CANVAS_UPLOAD_SECONDS: positive,
    CANVAS_READ_SECONDS: positive,
    CANVAS_MAX_UPLOAD_BYTES: positive,
}).parse(process.env);
const master = Buffer.from(z.string().regex(/^[a-f0-9]{64}$/i).parse(readFileSync(settings.CANVAS_MASTER_KEY_FILE, "utf8").trim()), "hex");
const origins = settings.CANVAS_S3_ORIGINS.split(",").map(value => value.trim());
const required = z.string().trim().min(1);
const credentials = z.object({ accessKeyId: required, secretAccessKey: required });
export const profileInput = z.object({
    name: required,
    endpoint: required.refine(value => {
        if (!URL.canParse(value) || !origins.includes(value)) return false;
        const url = new URL(value);
        return value === url.origin && (url.protocol === "https:" || (config.CANVAS_ORIGIN.startsWith("http:") && url.protocol === "http:" && url.hostname === "127.0.0.1"));
    }, "存储地址需使用部署允许的 HTTPS 源，末尾不加斜杠"),
    region: required.regex(/^[a-z0-9-]+$/i),
    bucket: required.regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/),
    prefix: required.regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/),
    pathStyle: z.boolean(),
    accessKeyId: z.string().trim(), secretAccessKey: z.string().trim(),
    sourceId: z.string().uuid().optional(),
    password: z.string().min(1),
}).strict();
export type StoredProfile = StorageProfile & { credentials: string; probeId: string | null };
export const fields = `p.id, p.name, p.endpoint, p.region, p.bucket, p.prefix, p.path_style AS "pathStyle", p.status,
    p.checked_at AS "checkedAt", p.problem`;
export const uploadLimit = settings.CANVAS_MAX_UPLOAD_BYTES;

export function encryptCredentials(id: string, value: z.infer<typeof credentials>) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", master, nonce);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(JSON.stringify(credentials.parse(value))), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64");
}

export function readCredentials(profile: StoredProfile) {
    const value = Buffer.from(profile.credentials, "base64");
    const cipher = createDecipheriv("aes-256-gcm", master, value.subarray(0, 12));
    cipher.setAAD(Buffer.from(profile.id));
    cipher.setAuthTag(value.subarray(12, 28));
    return credentials.parse(JSON.parse(Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString()));
}

export async function profile(id: string) {
    const { rows } = await db.query<StoredProfile>(`SELECT ${fields}, p.credentials, p.probe_id AS "probeId" FROM canvas.storage_profiles p WHERE id = $1`, [id]);
    if (!rows.length) throw new ApiError(404, "存储配置不存在");
    return rows[0];
}

export function storage(p: StoredProfile) {
    if (!origins.includes(p.endpoint)) throw new ApiError(409, "存储地址不在部署允许范围内");
    const client = new S3Client({ endpoint: p.endpoint, region: p.region, forcePathStyle: p.pathStyle,
        credentials: readCredentials(p), requestChecksumCalculation: "WHEN_REQUIRED" });
    const object = (Key: string) => ({ Bucket: p.bucket, Key });
    return {
        close: () => client.destroy(),
        put: (key: string, body: string) => client.send(new PutObjectCommand({ ...object(key), Body: body })),
        remove: (key: string) => client.send(new DeleteObjectCommand(object(key))),
        head: (key: string) => client.send(new HeadObjectCommand(object(key))),
        async mediaType(key: string, etag: string) {
            const { Body } = await client.send(new GetObjectCommand({ ...object(key), IfMatch: etag }));
            if (!Body) return;
            try { return (await fileTypeFromStream(Body.transformToWebStream()))?.mime; }
            finally { if ("destroy" in Body) Body.destroy(); }
        },
        async text(key: string) {
            const result = await client.send(new GetObjectCommand(object(key)));
            return result.Body?.transformToString();
        },
        copy: (from: string, to: string, etag: string) => client.send(new CopyObjectCommand({
            ...object(to), CopySource: `${p.bucket}/${from}`, CopySourceIfMatch: etag,
        })),
        upload: (key: string, mime: string, bytes: number) => getSignedUrl(client, new PutObjectCommand({
            ...object(key), ContentType: mime, ContentLength: bytes,
        }), { expiresIn: settings.CANVAS_UPLOAD_SECONDS, signableHeaders: new Set(["content-type", "content-length"]) }),
        read: (key: string) => getSignedUrl(client, new GetObjectCommand(object(key)), { expiresIn: settings.CANVAS_READ_SECONDS }),
    };
}

export async function probe(p: StoredProfile) {
    const id = randomUUID();
    const challenge = randomUUID();
    const source = `${p.prefix}/checks/${id}`;
    const copy = `${source}-copy`;
    const store = storage(p);
    let step = "写入";
    try {
        await store.put(source, challenge);
        step = "读取元数据";
        const result = await store.head(source);
        if (!result.ETag) throw new Error();
        step = "条件复制";
        await store.copy(source, copy, result.ETag);
        step = "校验内容";
        if (await store.text(copy) !== challenge) throw new Error();
        step = "删除";
        await store.remove(copy);
        step = "生成预签名链接";
        const key = `${source}-web`;
        return { id, content: id, put: await store.upload(key, "text/plain", id.length), get: await store.read(source) };
    } catch {
        await Promise.allSettled([store.remove(source), store.remove(copy)]);
        throw new ApiError(422, `S3 ${step}失败，请检查地址、凭据和存储桶权限`);
    } finally { store.close(); }
}
