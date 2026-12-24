import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { db } from "./db.js";
import { failureReason, profile, storage } from "./storage.js";

const run = promisify(execFile);
const mime = "image/webp";

export function thumbnail(input: Buffer | string) {
    return sharp(input).rotate().resize(768, 768, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 86 }).toBuffer();
}

async function videoCover(data: Buffer, type: string, signal: AbortSignal) {
    // MP4 索引可能位于文件尾。只允许解码本次写入的本地容器，不接收远程地址。
    const dir = await mkdtemp(join(tmpdir(), "canvas-cover-"));
    try {
        const video = join(dir, "source");
        const frame = join(dir, "frame.png");
        await writeFile(video, data, { signal });
        const input = ["-v", "error", "-protocol_whitelist", "file", "-f", type === "video/webm" ? "matroska" : "mov", "-i", video];
        const { stdout } = await run("ffprobe", [...input, "-show_entries", "format=duration", "-of", "csv=p=0"], { signal });
        const duration = Number(stdout);
        const seek = duration > 0 ? Math.min(0.1, duration / 2) : 0;
        await run("ffmpeg", ["-nostdin", ...input, "-ss", String(seek), "-map", "0:V:0", "-frames:v", "1",
            "-vf", "tpad=stop_mode=clone:stop_duration=0.1", "-update", "1", frame], { signal });
        return await thumbnail(frame);
    } finally { await rm(dir, { recursive: true, force: true }); }
}

type Output = {
    task_id: string; ordinal: number; user_id: string; profile_id: string; storage_key: string;
    object_key: string; mime: string; bytes: string; kind: "image" | "video";
};

export async function missingPreviews(taskId?: string) {
    const { rows } = await db.query<Output>(`SELECT o.task_id,o.ordinal,o.user_id,a.profile_id,a.storage_key,a.object_key,a.mime,a.bytes,t.kind
        FROM canvas.task_outputs o JOIN canvas.generation_tasks t ON t.id=o.task_id AND t.user_id=o.user_id
        JOIN canvas.assets a ON a.id=o.asset_id AND a.user_id=o.user_id
        WHERE ($1::uuid IS NULL OR o.task_id=$1) AND t.kind IN ('image','video')
        AND a.object_key IS NOT NULL AND a.storage_key IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM canvas.assets p WHERE p.user_id=a.user_id AND p.collection='previews'
            AND p.storage_key=a.storage_key AND p.object_key IS NOT NULL)
        ORDER BY o.task_id,o.ordinal`, [taskId]);
    return rows;
}

export async function savePreview(row: Output, signal: AbortSignal, data?: Buffer) {
    let step = "读取预览存储配置";
    try {
        signal.throwIfAborted();
        const p = await profile(row.profile_id);
        const store = storage(p);
        const key = `${p.prefix}/previews/${row.user_id}/${row.task_id}/${row.ordinal}.webp`;
        try {
            step = "核对预览对象";
            let head = await store.head(key, signal).catch(error => {
                if (error.$metadata?.httpStatusCode !== 404) throw error;
            });
            if (!head) {
                step = "读取归档原件";
                data ??= Buffer.from(await (await store.reference(row.object_key, signal)).arrayBuffer());
                if (data.length !== Number(row.bytes)) throw new Error();
                step = row.kind === "image" ? "生成缩略图" : "截取视频封面";
                const image = await (row.kind === "image" ? thumbnail(data) : videoCover(data, row.mime, signal));
                step = "写入预览对象";
                await store.original(key, image, mime, signal).catch(error => {
                    if (![409, 412].includes(error.$metadata?.httpStatusCode)) throw error;
                });
                head = await store.head(key, signal);
                if (head.ContentLength !== image.length) throw new Error();
            }
            if (!head.ContentLength || head.ContentType !== mime) throw new Error();
            step = "登记预览资产";
            await db.query(`INSERT INTO canvas.assets (id,user_id,profile_id,mime,bytes,object_key,collection,storage_key)
                VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,'previews',$6)
                ON CONFLICT (user_id,collection,storage_key) WHERE object_key IS NOT NULL DO NOTHING`,
            [row.user_id, p.id, mime, head.ContentLength, key, row.storage_key]);
            return true;
        } finally { store.close(); }
    } catch (error) {
        console.error(failureReason(step, error), row.task_id, row.ordinal);
        return false;
    }
}
