import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db, transaction } from "./db.js";
import { account, admin, ApiError } from "./session.js";

export const tasks = Router();
const uuid = z.string().uuid();
const columns = `t.id, u.username, t.project_id AS "projectId", t.kind, t.model, t.script_id AS "scriptId",
    t.status, t.problem, t.created_at AS "createdAt", t.ended_at AS "endedAt", t.request_id AS "requestId"`;

tasks.get("/", async (req, res) => {
    await admin(req);
    const query = z.object({
        id: uuid.optional(), username: z.string().optional(), model: z.string().optional(), kind: z.string().optional(),
        status: z.string().optional(), from: z.string().datetime().optional(), to: z.string().datetime().optional(),
        before: uuid.optional(), count: z.coerce.number().int().positive(),
    }).strict().parse(req.query);
    const { rows } = await db.query(`SELECT ${columns},
        (SELECT count(*)::int FROM canvas.task_outputs WHERE task_id=t.id) AS "outputCount"
        FROM canvas.generation_tasks t JOIN canvas.users u ON t.user_id=u.id
        WHERE ($1::uuid IS NULL OR t.id=$1) AND ($2::text IS NULL OR lower(u.username)=lower($2))
        AND ($3::text IS NULL OR t.model=$3) AND ($4::text IS NULL OR t.kind=$4)
        AND ($5::text IS NULL OR t.status=$5) AND ($6::timestamptz IS NULL OR t.created_at >= $6)
        AND ($7::timestamptz IS NULL OR t.created_at < $7)
        AND ($8::uuid IS NULL OR (t.created_at,t.id) < (SELECT created_at,id FROM canvas.generation_tasks WHERE id=$8))
        ORDER BY t.created_at DESC,t.id DESC LIMIT $9`,
    [query.id,query.username,query.model,query.kind,query.status,query.from,query.to,query.before,query.count + 1]);
    res.json({ items: rows.slice(0, query.count), next: rows.length > query.count ? rows[query.count - 1].id : null });
});

async function inspect(req: Request, res: Response, outputId?: string) {
    const actor = await account(req);
    const id = uuid.parse(req.params.id);
    const action = outputId ? "task.preview" : "task.detail";
    const result = await transaction(async client => {
        const current = await account(req, client);
        const { rows: [task] } = await client.query(`SELECT ${columns},t.user_id,
            EXISTS (SELECT 1 FROM canvas.media_jobs WHERE task_id=t.id AND suspended) AS suspended
            FROM canvas.generation_tasks t
            JOIN canvas.users u ON u.id=t.user_id WHERE t.id=$1 AND $2`, [id, current.admin]);
        const outputs = task ? (await client.query(`SELECT o.id, o.ordinal, a.mime, a.bytes,
            CASE WHEN o.id=$3 THEN o.body END AS body,
            CASE WHEN o.id=$3 THEN a.profile_id END AS profile,
            CASE WHEN o.id=$3 THEN a.object_key END AS key
            FROM canvas.task_outputs o LEFT JOIN canvas.assets a ON a.id=o.asset_id AND a.user_id=o.user_id
            WHERE o.task_id=$1 AND o.user_id=$2 AND ($3::uuid IS NULL OR o.id=$3) ORDER BY o.ordinal`, [id,task.user_id,outputId])).rows : [];
        const permitted = !!task && (!outputId || outputs.length === 1);
        await client.query(`INSERT INTO canvas.audit_logs (actor_id,action,subject_id,resource_id,output_id,request_id)
            VALUES ($1,$2,$3,$4,$5,$6)`, [actor.id, permitted ? action : `${action}.denied`, task?.user_id, id, outputId, res.locals.requestId]);
        if (!current.admin) return { error: new ApiError(403, "需要管理员权限") };
        if (!permitted) return { error: new ApiError(404, "任务或输出不存在") };
        const { user_id, ...detail } = task;
        return { detail, outputs };
    });
    if (result.error) throw result.error;
    if (!outputId) {
        return res.json({ ...result.detail, outputs: result.outputs.map(({ id, ordinal, mime, bytes }) => ({ id, ordinal, mime, bytes })) });
    }
    const output = result.outputs[0];
    if (output.body !== null) return res.json({ text: output.body });
    if (!output.key || !process.env.CANVAS_MASTER_KEY_FILE || !process.env.CANVAS_S3_ORIGINS) throw new ApiError(409, "原件暂不可用");
    const { profile, storage } = await import("./storage.js");
    const store = storage(await profile(output.profile));
    try { return res.json({ url: await store.read(output.key) }); }
    finally { store.close(); }
}

tasks.get("/:id", async (req, res) => { await inspect(req, res); });
tasks.post("/:id/outputs/:outputId/preview", async (req, res) => {
    z.object({}).strict().parse(req.body);
    await inspect(req, res, uuid.parse(req.params.outputId));
});
