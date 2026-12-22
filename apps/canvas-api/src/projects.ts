import { Router } from "express";
import { z } from "zod";
import { canvasDocumentSchema, type CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import { mapCanvasResources } from "@infinite-canvas/shared/canvas/ops/archive-resources";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import { account, ApiError } from "./session.js";
import { pluginAttachments } from "./works.js";
import { saveThread } from "./chats.js";
import { checkSite } from "./site.js";
import { archiveThreadSchema } from "@infinite-canvas/shared/chat";

export const projects = Router();
const projectId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const revision = z.number().int().positive();
const cursor = z.tuple([z.string().datetime({ offset: true }), projectId]);
const conflict = () => new ApiError(409, "画布已更新或删除，请另存副本或重新加载");

projects.get("/", async (req, res) => {
    const user = await account(req);
    const { after, count } = z.object({ after: z.string().optional(), count: z.coerce.number().int().positive() }).strict().parse(req.query);
    let position: z.infer<typeof cursor> | undefined;
    if (after) {
        try { position = cursor.parse(JSON.parse(after)); }
        catch { throw new ApiError(400, "分页位置无效"); }
    }
    // 游标保留数据库时间的微秒精度，同一时刻的记录按项目 ID 排序。
    const { rows } = await db.query(`SELECT project_id AS id, title, revision::int AS revision,
        created_at AS "createdAt", updated_at AS "updatedAt", jsonb_array_length(document->'nodes') AS "nodeCount",
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stamp
        FROM canvas.projects WHERE user_id = $1 AND deleted_at IS NULL
        AND ($2::timestamptz IS NULL OR (updated_at, project_id) < ($2, $3))
        ORDER BY updated_at DESC, project_id DESC LIMIT $4`, [user.id, position?.[0], position?.[1], count + 1]);
    const last = rows[count - 1];
    const next = rows.length > count ? JSON.stringify([last.stamp, last.id]) : null;
    res.json({ items: rows.slice(0, count).map(({ stamp, ...item }) => item), next });
});

projects.get("/:id", async (req, res) => {
    const user = await account(req);
    const { rows } = await db.query(`SELECT document, revision::int AS revision FROM canvas.projects
        WHERE user_id = $1 AND project_id = $2 AND deleted_at IS NULL`, [user.id, projectId.parse(req.params.id)]);
    if (!rows.length) throw new ApiError(404, "画布不存在或已删除");
    res.json(rows[0]);
});

function prepare(input: CanvasDocument) {
    const keys = new Map<string, { collection: string; key: string }>();
    if (input.nodes.some(node => node.metadata?.webVideoTask)) {
        throw new ApiError(400, "云端画布不能接管浏览器本地视频任务");
    }
    for (const node of input.nodes) {
        const meta = node.metadata;
        if (!meta) continue;
        if ((["image", "video", "audio"].includes(node.type) && meta.content && !meta.storageKey && !meta.images?.length)
            || meta.images?.some(image => image.content && !image.storageKey)
            || meta.references?.some(reference => "url" in reference)) {
            throw new ApiError(422, "请先将画布使用的媒体上传到私有存储");
        }
    }
    const document = mapCanvasResources(input, resource => {
        if (resource.collection !== "plugin-files") keys.set(JSON.stringify([resource.collection, resource.key]), resource);
        return resource.key;
    }, false);
    const json = JSON.stringify(document);
    if (/"(?:blob:|data:(?:image|audio|video)\/)|X-Amz-Signature=|"(?:apiKey|secretAccessKey|authorization)"\s*:/i.test(json)) {
        throw new ApiError(400, "画布不能保存临时媒体地址或凭据");
    }
    return { json, keys: [...keys.values()] };
}

projects.post("/:id", async (req, res) => {
    await account(req);
    const id = projectId.parse(req.params.id);
    const { document, revision: expected,threads } = z.object({
        document: canvasDocumentSchema,
        revision: revision.nullable(),
        threads: z.array(archiveThreadSchema).optional(),
    }).strict().parse(req.body);
    if (document.id !== id) throw new ApiError(400, "画布标识不一致");
    if (threads && (expected !== null || threads.some(thread => thread.projectId !== id)
        || new Set(threads.map(thread => thread.id)).size !== threads.length
        || document.nodes.some(node => node.metadata?.tasks?.length))) throw new ApiError(400,"作品包只能导入到新画布，不能携带在途任务");
    const { json, keys } = prepare(document);
    const result = await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client,"write");
        const saved = expected === null
            ? await client.query(`INSERT INTO canvas.projects (user_id, project_id, title, document)
                VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING revision::int AS revision`, [user.id, id, document.title, json])
            : await client.query(`UPDATE canvas.projects SET title = $3, document = $4, updated_at = clock_timestamp(), revision = revision + 1
                WHERE user_id = $1 AND project_id = $2 AND deleted_at IS NULL AND ($5 OR revision = $6)
                RETURNING revision::int AS revision`, [user.id, id, document.title, json, config.CANVAS_PROJECT_CONFLICT !== "reject", expected]);
        if (!saved.rowCount) throw conflict();
        await client.query("DELETE FROM canvas.project_assets WHERE user_id = $1 AND project_id = $2", [user.id, id]);
        if (keys.length) {
            const refs = await client.query(`INSERT INTO canvas.project_assets (user_id, project_id, asset_id)
                SELECT a.user_id, $2, a.id FROM canvas.assets a
                JOIN jsonb_to_recordset($3::jsonb) AS r(collection text, key text)
                    ON a.collection = r.collection AND a.storage_key = r.key
                WHERE a.user_id = $1 AND a.object_key IS NOT NULL`, [user.id, id, JSON.stringify(keys)]);
            if (refs.rowCount !== keys.length) throw new ApiError(422, "画布包含未归档或不可用的素材");
        }
        const attachments = await pluginAttachments(client,user.id,document.pluginDomains);
        if (attachments.length) await client.query("INSERT INTO canvas.project_assets (user_id,project_id,asset_id) SELECT $1,$2,unnest($3::uuid[])",[user.id,id,attachments]);
        for (const thread of threads ?? []) {
            await saveThread(client,user.id,{ id: thread.id,projectId: id,updatedAt: thread.updatedAt,thread });
        }
        return saved.rows[0];
    });
    res.status(expected === null ? 201 : 200).json(result);
});

projects.post("/:id/delete", async (req, res) => {
    const id = projectId.parse(req.params.id);
    const input = z.object({ revision }).strict().parse(req.body);
    await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client,"write");
        const deleted = await client.query(`UPDATE canvas.projects SET deleted_at = now(), revision = revision + 1
            WHERE user_id = $1 AND project_id = $2 AND revision = $3 AND deleted_at IS NULL`, [user.id, id, input.revision]);
        if (!deleted.rowCount) throw conflict();
        // 回收站继续持有原件引用，恢复时再次核实原件。
        await client.query(`INSERT INTO canvas.audit_logs (actor_id,subject_id,action,request_id,resource_key)
            VALUES ($1,$1,'project.delete',$2,$3)`,[user.id,res.locals.requestId,id]);
    });
    res.sendStatus(204);
});
