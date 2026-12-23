import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns";
import { Agent } from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import { isPublicMediaUrl } from "@infinite-canvas/model-runtime/object-storage";
import { seal, unseal } from "./vault.js";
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
export const uploadSeconds = settings.CANVAS_UPLOAD_SECONDS;
const origins = settings.CANVAS_S3_ORIGINS.split(",").map(value => value.trim());
const managed = settings.CANVAS_S3_ORIGINS === "admin-https";

function allowedOrigin(value: string) {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    if (value !== url.origin) return false;
    if (managed) return url.protocol === "https:" && isPublicMediaUrl(value) && /^[a-z0-9.-]+$/.test(url.hostname)
        && !ipaddr.isValid(url.hostname) && !url.hostname.endsWith(".");
    return origins.includes(value) && (url.protocol === "https:" ||
        (config.CANVAS_ORIGIN.startsWith("http:") && url.protocol === "http:" && url.hostname === "127.0.0.1"));
}

// 每次建立连接时校验实际目标，包括虚拟主机式寻址拼入的桶名。
const publicLookup: LookupFunction = (host, options, done) => {
    lookup(host, { ...options, all: true }, (error, addresses) => {
        if (error) return done(error, "");
        if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast")) {
            return done(new Error("存储服务地址需解析至公网"), "");
        }
        if (options.all) return done(null, addresses);
        done(null, addresses[0].address, addresses[0].family);
    });
};
const required = z.string().trim().min(1);
const credentials = z.object({ accessKeyId: required, secretAccessKey: required });
export const profileInput = z.object({
    name: required,
    endpoint: required.refine(allowedOrigin, "存储地址需使用部署允许的 HTTPS 源，末尾不加斜杠"),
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
    return seal(id, JSON.stringify(credentials.parse(value)));
}

export function readCredentials(profile: StoredProfile) {
    return credentials.parse(JSON.parse(unseal(profile.id, profile.credentials)));
}

export async function profile(id: string,client:Pick<typeof db,"query">=db) {
    const { rows } = await client.query<StoredProfile>(`SELECT ${fields}, p.credentials, p.probe_id AS "probeId" FROM canvas.storage_profiles p WHERE id = $1`, [id]);
    if (!rows.length) throw new ApiError(404, "存储配置不存在");
    return rows[0];
}

export function storage(p: StoredProfile) {
    if (!allowedOrigin(p.endpoint)) throw new ApiError(409, "存储地址不在部署允许范围内");
    const oss = /^(?:s3\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/.test(new URL(p.endpoint).hostname);
    const client = new S3Client({ endpoint: p.endpoint, region: p.region, forcePathStyle: p.pathStyle,
        requestHandler: managed ? { httpsAgent: new Agent({ keepAlive: true, lookup: publicLookup }) } : undefined,
        credentials: readCredentials(p), requestChecksumCalculation: "WHEN_REQUIRED" });
    const object = (Key: string) => ({ Bucket: p.bucket, Key });
    return {
        close: () => client.destroy(),
        put: (key: string, body: string) => client.send(new PutObjectCommand({ ...object(key), Body: body })),
        original(key: string, body: Buffer, mime: string, signal?: AbortSignal) {
            const command = new PutObjectCommand({
                ...object(key), Body: body, ContentType: mime, IfNoneMatch: oss ? undefined : "*",
            });
            // OSS 的 S3 接口拒绝 If-None-Match，改用同样由服务端原子判断的禁止覆盖头。
            if (oss) command.middlewareStack.add(next => args => {
                const request = args.request as { headers: Record<string, string> };
                request.headers["x-oss-forbid-overwrite"] = "true";
                return next(args);
            }, { step: "build", name: "ossForbidOverwrite" });
            return client.send(command, { abortSignal: signal });
        },
        async reference(key: string, signal: AbortSignal) {
            const { Body, ContentType } = await client.send(new GetObjectCommand(object(key)), { abortSignal: signal });
            if (!Body) throw new ApiError(422, "无法读取参考图");
            return new Blob([new Uint8Array(await Body.transformToByteArray())], { type: ContentType });
        },
        remove: (key: string) => client.send(new DeleteObjectCommand(object(key))),
        removeStaging: (user:string,id:string,etag:string) => client.send(new DeleteObjectCommand({
            ...object(`${p.prefix}/staging/${user}/${id}`),IfMatch:etag,
        })),
        head: (key: string) => client.send(new HeadObjectCommand(object(key))),
        async digest(key: string, etag: string) {
            const { Body } = await client.send(new GetObjectCommand({ ...object(key), IfMatch: etag }));
            if (!Body) throw new ApiError(422, "附件无法读取");
            const hash = createHash("sha256");
            for await (const chunk of Body.transformToWebStream()) hash.update(chunk);
            return hash.digest("hex");
        },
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

// 只展示已知错误码，避免将 SDK 报文、签名地址或内部路径带到任务历史。
export function failureReason(step: string, error: unknown) {
    if (error instanceof ApiError) return `${step}失败，${error.message}`;
    const info = error as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
    const status = info?.$metadata?.httpStatusCode;
    const known = ["AccessDenied","InvalidAccessKeyId","SignatureDoesNotMatch","NoSuchBucket","NoSuchKey",
        "NotImplemented","FileAlreadyExists","PreconditionFailed","InvalidArgument","RequestTimeTooSkewed",
        "ENOSPC","EROFS","EACCES","ECONNRESET","ECONNREFUSED","ETIMEDOUT","ENOTFOUND","TimeoutError","AbortError"];
    const code = known.find(value => value === info?.name || value === info?.code);
    const detail = [Number.isInteger(status) && `HTTP ${status}`,code].filter(Boolean).join(" ");
    return `${step}失败${detail ? `（${detail}）` : ""}`;
}

export async function probeArchive(store: ReturnType<typeof storage>, prefix: string) {
    const key = `${prefix}/generated/${randomUUID()}/${randomUUID()}/0`;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    let step = "AI 原件写入";
    let created = false;
    try {
        await store.original(key, png, "image/png");
        created = true;
        step = "AI 原件元数据校验";
        const head = await store.head(key);
        if (head.ContentLength !== png.length || head.ContentType !== "image/png") throw new Error();
        step = "AI 原件防覆盖校验";
        try {
            await store.original(key, png, "image/png");
            throw new ApiError(422, "存储桶允许覆盖同名原件，请检查条件写入和版本控制设置");
        } catch (error) {
            const info = error as { name?: string; $metadata?: { httpStatusCode?: number } };
            const status = info.$metadata?.httpStatusCode;
            if (!(status === 409 && info.name === "FileAlreadyExists")
                && !(status === 412 && info.name === "PreconditionFailed")) throw error;
        }
    } catch (error) {
        throw new ApiError(422, failureReason(step, error));
    } finally {
        if (created) await store.remove(key).catch(error => {
            throw new ApiError(422, failureReason("AI 测试原件清理", error));
        });
    }
}

export async function probe(p: StoredProfile) {
    const id = randomUUID();
    const challenge = randomUUID();
    const source = `${p.prefix}/checks/${id}`;
    const copy = `${source}-copy`;
    const store = storage(p);
    let step = "写入";
    try {
        await probeArchive(store, p.prefix);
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
    } catch (error) {
        if (error instanceof ApiError) throw error;
        await Promise.allSettled([store.remove(source), store.remove(copy)]);
        throw new ApiError(422, failureReason(`S3 ${step}`, error));
    } finally { store.close(); }
}
