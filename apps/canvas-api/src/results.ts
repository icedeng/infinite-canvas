import { Router, type Response } from "express";
import { z } from "zod";
import { db } from "./db.js";
import { admin, ApiError } from "./session.js";
import type { ResultDetail, ResultItem, ResultPage } from "@infinite-canvas/shared/wayvia-results";

export const results = Router();
const uuid = z.string().uuid();
const search = z.object({
    kind: z.enum(["image", "video", "audio"]), userId: uuid.optional(), taskId: uuid.optional(), model: z.string().optional(),
    source: z.enum(["platform", "personal"]).optional(), entry: z.enum(["canvas", "create"]).optional(),
    method: z.enum(["text", "reference"]).optional(), review: z.enum(["pending", "verified", "restricted", "none"]).optional(),
    from: z.string().datetime().optional(), to: z.string().datetime().optional(), keyword: z.string().optional(),
    before: uuid.optional(), count: z.number().int().positive(), oldest: z.boolean(),
}).strict();

results.use(async (req, res, next) => {
    res.locals.actorId = (await admin(req)).id;
    next();
});

async function log(res: Response, action: string, item?: { userId: string; taskId: string; id: string }) {
    await db.query(`INSERT INTO canvas.audit_logs (actor_id,action,subject_id,resource_id,output_id,request_id)
        VALUES ($1,$2,$3,$4,$5,$6)`, [res.locals.actorId, action, item?.userId, item?.taskId, item?.id, res.locals.requestId]);
}

results.get("/filters", async (_req, res) => {
    const { rows: users } = await db.query("SELECT id,username FROM canvas.users ORDER BY lower(username)");
    const { rows } = await db.query(`SELECT DISTINCT model FROM canvas.generation_tasks t
        WHERE kind IN ('image','audio','video') AND EXISTS (SELECT 1 FROM canvas.task_outputs o WHERE o.task_id=t.id) ORDER BY model`);
    res.json({ users, models: rows.map(row => row.model) });
});

const platform = `coalesce(t.channel_id LIKE 'platform:%',false)`;
const references = `coalesce(jsonb_array_length(j.input->'images'),0)`;
const media = `FROM canvas.task_outputs o
    JOIN canvas.generation_tasks t ON t.id=o.task_id AND t.user_id=o.user_id
    JOIN canvas.assets a ON a.id=o.asset_id AND a.user_id=o.user_id
    LEFT JOIN canvas.media_jobs j ON j.task_id=t.id AND j.user_id=t.user_id
    LEFT JOIN LATERAL (SELECT state FROM canvas.output_reviews WHERE output_id=o.id ORDER BY version DESC LIMIT 1) r ON true`;
const summary = `o.id,o.ordinal,o.task_id AS "taskId",t.kind,t.user_id AS "userId",u.username,t.model,${platform} AS platform,
    t.created_at AS "createdAt",t.project_id AS "projectId",t.status,r.state AS review,a.mime,a.bytes,
    coalesce((j.input->'options'->>'count')::int,1) AS requested,jsonb_array_length(j.sources) AS received,${references} AS "referenceCount"`;

// 关键词只走请求体，筛选计数和各类型分页按同一组输出条件计算。
results.post("/search", async (req, res) => {
    const q = search.parse(req.body);
    const values = [q.userId, q.taskId, q.model, q.source && q.source === "platform", q.entry && q.entry === "canvas",
        q.method && q.method === "reference", q.review, q.from, q.to, q.keyword];
    const where = `WHERE t.kind IN ('image','video','audio')
        AND ($1::uuid IS NULL OR t.user_id=$1) AND ($2::uuid IS NULL OR t.id=$2) AND ($3::text IS NULL OR t.model=$3)
        AND ($4::boolean IS NULL OR ${platform}=$4) AND ($5::boolean IS NULL OR (t.project_id IS NOT NULL)=$5)
        AND ($6::boolean IS NULL OR (${references}>0)=$6) AND ($7::text IS NULL OR coalesce(r.state,'none')=$7)
        AND ($8::timestamptz IS NULL OR t.created_at >= $8) AND ($9::timestamptz IS NULL OR t.created_at < $9)
        AND ($10::text IS NULL OR strpos(lower(j.input->>'prompt'),lower($10))>0)`;
    const { rows: groups } = await db.query(`SELECT t.kind,count(*)::int AS total ${media} ${where} GROUP BY t.kind`, values);
    const direction = q.oldest ? "ASC" : "DESC";
    const { rows } = await db.query<ResultItem>(`SELECT ${summary},left(j.input->>'prompt',120) AS prompt,
        coalesce((j.input->'options')-'instructions','{}') AS options
        ${media} JOIN canvas.users u ON u.id=t.user_id ${where} AND t.kind=$11
        AND ($12::uuid IS NULL OR (t.created_at,t.id,o.ordinal) ${q.oldest ? '>' : '<'}
            (SELECT g.created_at,g.id,x.ordinal FROM canvas.task_outputs x JOIN canvas.generation_tasks g ON g.id=x.task_id WHERE x.id=$12))
        ORDER BY t.created_at ${direction},t.id ${direction},o.ordinal ${direction} LIMIT $13`,
    [...values, q.kind, q.before, q.count + 1]);
    const counts: ResultPage["counts"] = { image: 0, video: 0, audio: 0 };
    for (const group of groups) counts[group.kind as keyof typeof counts] = group.total;
    await log(res, "results.search");
    res.json({ items: rows.slice(0, q.count), counts, next: rows.length > q.count ? rows[q.count - 1].id : null } satisfies ResultPage);
});

results.get("/:id", async (req, res) => {
    const { rows: [item] } = await db.query<ResultDetail>(`SELECT ${summary},t.script_id AS "scriptId", t.request_id AS "requestId",
        t.ended_at AS "endedAt",t.problem,t.provider_host AS host,j.remote_id AS "remoteId",a.created_at AS "archivedAt",
        coalesce(pc.name,c.value->>'name') AS channel,coalesce(pc.base_url,c.value->>'baseUrl') AS "baseUrl",
        j.input->>'prompt' AS prompt,coalesce(j.input->'options','{}') AS options,p.title AS project,
        j.input->'target'->>'nodeId' AS "nodeId",j.input->'target'->>'recordId' AS "recordId",
        json_build_object('admin',u.admin,'duty',u.duty,'status',u.status,'createdAt',u.created_at,'group',q.group_name) AS "user",
        (SELECT json_agg(json_build_object('id',x.id,'ordinal',x.ordinal) ORDER BY x.ordinal)
            FROM canvas.task_outputs x WHERE x.task_id=t.id AND x.user_id=t.user_id AND x.asset_id IS NOT NULL) AS outputs,
        coalesce((SELECT json_agg(json_build_object('id',m.asset_id,'ordinal',k.ordinality) ORDER BY k.ordinality)
            FROM jsonb_array_elements_text(j.input->'images') WITH ORDINALITY k
            LEFT JOIN canvas.assets b ON b.user_id=t.user_id AND b.collection='images' AND b.storage_key=k.value AND b.object_key IS NOT NULL
            LEFT JOIN canvas.media_inputs m ON m.task_id=t.id AND m.user_id=t.user_id AND m.asset_id=b.id),'[]') AS "references"
        ${media} JOIN canvas.users u ON u.id=t.user_id LEFT JOIN canvas.user_quota q ON q.user_id=u.id
        LEFT JOIN canvas.projects p ON p.user_id=t.user_id AND p.project_id=t.project_id
        LEFT JOIN canvas.platform_channels pc ON 'platform:'||pc.id::text=t.channel_id
        LEFT JOIN canvas.channel_settings s ON s.user_id=t.user_id AND NOT ${platform}
        LEFT JOIN LATERAL jsonb_array_elements(s.channels) c ON c.value->>'id'=t.channel_id
        WHERE o.id=$1 AND t.kind IN ('image','audio','video')`, [uuid.parse(req.params.id)]);
    if (!item) throw new ApiError(404, "生成结果不存在");
    await log(res, "results.detail", item);
    res.json(item);
});

// 只接受输出编号和该任务实际引用的资产编号，不接受对象键或外部地址。
results.post("/:id/preview", async (req, res) => {
    const { reference, original } = z.object({ reference: uuid.optional(), original: z.boolean().optional() }).strict().parse(req.body);
    if (original && !reference) throw new ApiError(400, "请通过任务预览查看输出原件");
    const { rows: [item] } = await db.query(`SELECT o.id,o.task_id AS "taskId",o.user_id AS "userId",a.mime,
        a.profile_id,a.object_key,p.profile_id AS preview_profile,p.object_key AS preview_key
        FROM canvas.task_outputs o JOIN canvas.generation_tasks t ON t.id=o.task_id AND t.user_id=o.user_id
        LEFT JOIN canvas.media_inputs m ON m.user_id=o.user_id AND m.task_id=o.task_id AND m.asset_id=$2
        JOIN canvas.assets a ON a.user_id=o.user_id AND a.id=CASE WHEN $2::uuid IS NULL THEN o.asset_id ELSE m.asset_id END
        LEFT JOIN canvas.assets p ON p.user_id=a.user_id AND p.collection='previews' AND p.storage_key=a.storage_key AND p.object_key IS NOT NULL
        WHERE o.id=$1 AND o.asset_id IS NOT NULL AND t.kind IN ('image','video','audio')`, [uuid.parse(req.params.id), reference]);
    if (!item) throw new ApiError(404, "生成结果或参考素材不存在");
    const preview = !original && item.preview_key;
    if (!preview && !item.mime.startsWith("image/")) return res.sendStatus(204);
    if (!process.env.CANVAS_MASTER_KEY_FILE || !process.env.CANVAS_S3_ORIGINS || (!preview && !item.object_key)) {
        throw new ApiError(409, "媒体暂不可用");
    }
    const { profile, storage } = await import("./storage.js");
    const store = storage(await profile(preview ? item.preview_profile : item.profile_id));
    try {
        await log(res, reference ? "results.reference" : "results.thumbnail", item);
        if (preview || original) return res.json({ url: await store.read(preview || item.object_key) });
        // 归档不依赖用户打开工作台。缺少预览的历史图片也按需缩放，不写入用户工作区。
        const controller = new AbortController();
        res.on("close", () => controller.abort());
        const blob = await store.reference(item.object_key, controller.signal);
        const { default: sharp } = await import("sharp");
        const image = await sharp(await blob.arrayBuffer()).rotate().resize(768, 768, { fit: "inside", withoutEnlargement: true }).webp({ quality: 86 }).toBuffer();
        res.type("image/webp").send(image);
    } finally { store.close(); }
});
