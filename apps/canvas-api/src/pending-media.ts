import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { sealBytes, unsealBytes } from "./vault.js";

const root = resolve(process.env.CANVAS_PENDING_DIR || "data/pending-media");
type Owner = { user_id: string; task_id: string };

export async function preparePendingMedia() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const check = pendingMedia({ user_id: "check", task_id: randomUUID() }, "sources");
    await check.save(Buffer.from("check"));
    await check.clear();
}

// 文件名只取自服务端生成的任务 UUID 和输出序号。清单用于接管已收到响应但未提交状态的任务。
export function pendingMedia(job: Owner, slot: number | "sources") {
    const file = join(root, `${job.task_id}.${slot}`);
    const context = `pending:v1:${job.user_id}:${job.task_id}:${slot}`;
    return {
        async save(data: Buffer) {
            const temp = `${file}.${randomUUID()}.tmp`;
            try {
                await writeFile(temp, sealBytes(context, data), { flag: "wx", mode: 0o600, flush: true });
                // 完整写入后才可见，过期执行器不能覆盖已有原件。
                await link(temp, file);
            } finally {
                await rm(temp, { force: true });
            }
        },
        async read() {
            try {
                return unsealBytes(context, await readFile(file));
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
                throw error;
            }
        },
        async clear() {
            await rm(file, { force: true }).catch(() => {
                console.error("已归档的暂存文件清理失败", job.task_id, slot);
            });
        },
    };
}
