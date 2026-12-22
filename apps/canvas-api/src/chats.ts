import type { PoolClient } from "pg";
import { Router } from "express";
import { z } from "zod";
import { type ChatSyncRecord, canCompareChatSync, chatSyncRecordSchema, ordinaryChatWrite, StorageError } from "@infinite-canvas/shared/storage-data";
import { chatImageKeys } from "@infinite-canvas/shared/chat";
import { db, transaction } from "./db.js";
import { account, ApiError } from "./session.js";
import { checkSite } from "./site.js";

export const chats = Router();

chats.get("/", async (req, res) => {
    const user = await account(req);
    const project = z.string().min(1).parse(req.query.project);
    const { rows } = await db.query(`SELECT record FROM canvas.chat_threads t JOIN canvas.projects p USING (user_id,project_id)
        WHERE user_id=$1 AND project_id=$2 AND p.deleted_at IS NULL`, [user.id, project]);
    res.json(rows.map(row => row.record));
});

chats.post("/", async (req, res) => {
    const { next, expected } = z.object({
        next: chatSyncRecordSchema, expected: chatSyncRecordSchema.nullable().optional(),
    }).strict().parse(req.body);
    const result = await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client,"write");
        const project = await client.query("SELECT 1 FROM canvas.projects WHERE user_id=$1 AND project_id=$2 AND deleted_at IS NULL", [user.id, next.projectId]);
        if (!project.rowCount) throw new ApiError(404, "画布不存在");
        const { rows } = await client.query("SELECT record FROM canvas.chat_threads WHERE user_id=$1 AND thread_id=$2 FOR UPDATE", [user.id, next.id]);
        const current = rows[0]?.record ?? null;
        let record;
        try {
            if (expected !== undefined && !canCompareChatSync(current, expected, next)) return false;
            record = expected === undefined ? ordinaryChatWrite(current, next) : next;
        } catch (error) {
            if (error instanceof StorageError) throw new ApiError(409, "会话已更新，请重新加载");
            throw error;
        }
        if (!record || record.projectId !== next.projectId) throw new ApiError(409, "会话和项目不匹配");
        await saveThread(client,user.id,record);
        return expected === undefined ? record.thread : true;
    });
    res.json(result);
});

export async function saveThread(client: PoolClient,user: string,record: ChatSyncRecord) {
    const json = JSON.stringify(record);
    if (/"(?:blob:|data:(?:image|video|audio)\/)|X-Amz-Signature=|"(?:apiKey|secretAccessKey|authorization)"\s*:/i.test(json)) {
        throw new ApiError(400, "聊天不能保存临时地址或密钥");
    }
    const saved = await client.query(`INSERT INTO canvas.chat_threads (user_id,project_id,thread_id,record) VALUES ($1,$2,$3,$4)
        ON CONFLICT (user_id,thread_id) DO UPDATE SET record=EXCLUDED.record WHERE canvas.chat_threads.project_id=EXCLUDED.project_id RETURNING thread_id`, [user, record.projectId, record.id, json]);
    if (!saved.rowCount) throw new ApiError(409, "会话已属于其他画布");
    await client.query("DELETE FROM canvas.chat_assets WHERE user_id=$1 AND thread_id=$2", [user, record.id]);
    const keys = record.thread ? [...chatImageKeys(record.thread)] : [];
    if (keys.length) {
        const refs = await client.query(`INSERT INTO canvas.chat_assets (user_id,thread_id,asset_id)
            SELECT user_id,$2,id FROM canvas.assets WHERE user_id=$1 AND collection='images' AND storage_key=ANY($3) AND object_key IS NOT NULL`,
        [user, record.id, keys]);
        if (refs.rowCount !== keys.length) throw new ApiError(422, "聊天附件不可用");
    }
}
