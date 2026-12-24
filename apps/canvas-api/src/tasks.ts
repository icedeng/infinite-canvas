import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { accountName, reviewStates } from "@infinite-canvas/shared/wayvia";
import { notifyMember } from "./site.js";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";

export const tasks = Router();
export const personalHistory = Router();
const uuid = z.string().uuid();
const source = `coalesce(t.channel_id LIKE 'platform:%',false) AS platform`;
const columns = `t.id, u.username, t.project_id AS "projectId", t.kind, t.model, ${source}, t.script_id AS "scriptId",
    t.status, t.problem, t.created_at AS "createdAt", t.ended_at AS "endedAt", t.request_id AS "requestId"`;

// 历史读取独立于执行器。原 /tasks 列表仍只返回媒体任务。
personalHistory.get("/history", (req,res) => listHistory(req,res,false));
personalHistory.get("/tasks", (req,res) => listHistory(req,res,true));
async function listHistory(req:Request,res:Response,mediaOnly:boolean) {
    const user = await account(req);
    const { before,count,kind,project,from,to } = z.object({
        before:uuid.optional(),count:z.coerce.number().positive().int(),
        kind:z.enum(["text","chat","image","video","audio"]).optional(),project:z.string().min(1).optional(),
        from:z.string().datetime().optional(),to:z.string().datetime().optional(),
    }).strict().parse(req.query);
    if (from && to && Date.parse(from)>=Date.parse(to)) throw new ApiError(400,"截止时间应晚于起始时间");
    const { rows } = await db.query(`SELECT t.id,j.client_id AS "taskId",t.kind,t.model,${source},t.status,t.problem,t.project_id AS "projectId",
        p.title AS "projectTitle",p.deleted_at IS NOT NULL AS "projectDeleted",
        t.created_at AS "createdAt",coalesce(j.suspended,false) AS suspended,
        coalesce((SELECT json_agg(json_build_object('id',coalesce(o.asset_id,o.id),'mime',a.mime,'ordinal',o.ordinal,'previewId',v.id,'review',
            (SELECT r.state FROM canvas.output_reviews r WHERE r.output_id=o.id ORDER BY version DESC LIMIT 1)) ORDER BY o.ordinal)
            FROM canvas.task_outputs o LEFT JOIN canvas.assets a ON o.asset_id=a.id AND o.user_id=a.user_id
            LEFT JOIN canvas.visible_assets v ON v.user_id=a.user_id AND v.collection='previews'
                AND v.storage_key=a.storage_key AND v.object_key IS NOT NULL
            WHERE o.user_id=t.user_id AND o.task_id=t.id),'[]') AS outputs
        FROM canvas.generation_tasks t LEFT JOIN canvas.projects p ON p.user_id=t.user_id AND p.project_id=t.project_id
        LEFT JOIN canvas.media_jobs j ON j.task_id=t.id AND j.user_id=t.user_id
        WHERE t.user_id=$1 AND ($2::uuid IS NULL OR (t.created_at,t.id) <
            (SELECT created_at,id FROM canvas.generation_tasks WHERE user_id=$1 AND id=$2))
        AND ($4::text IS NULL OR t.kind=$4) AND ($5::text IS NULL OR t.project_id=$5)
        AND ($6::timestamptz IS NULL OR t.created_at >= $6) AND ($7::timestamptz IS NULL OR t.created_at < $7)
        AND (NOT $8::boolean OR j.task_id IS NOT NULL)
        ORDER BY t.created_at DESC,t.id DESC LIMIT $3`,
    [user.id,before,count+1,kind,project,from,to,mediaOnly]);
    res.json({ items: rows.slice(0,count), next: rows.length > count ? rows[count-1].id : null, mediaEnabled:!!process.env.CANVAS_MEDIA_WORKERS });
}

personalHistory.get("/history/:id/outputs/:outputId", async (req,res) => {
    const user = await account(req);
    const { rows:[row] } = await db.query(`SELECT body AS text FROM canvas.task_outputs
        WHERE user_id=$1 AND task_id=$2 AND id=$3 AND body IS NOT NULL`,
    [user.id,uuid.parse(req.params.id),uuid.parse(req.params.outputId)]);
    if (!row) throw new ApiError(404,"未找到该文本结果");
    res.json(row);
});

tasks.get("/", async (req, res) => {
    await admin(req);
    const query = z.object({
        id: uuid.optional(), username: z.string().optional(), model: z.string().optional(), kind: z.string().optional(),
        host:z.string().optional(),script:z.string().optional(),source:z.enum(["platform","personal"]).optional(),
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
        AND ($10::text IS NULL OR t.provider_host=$10) AND ($11::text IS NULL OR t.script_id=$11)
        AND ($12::boolean IS NULL OR coalesce(t.channel_id LIKE 'platform:%',false)=$12)
        ORDER BY t.created_at DESC,t.id DESC LIMIT $9`,
    [query.id,query.username,query.model,query.kind,query.status,query.from,query.to,query.before,query.count + 1,query.host,query.script,
        query.source ? query.source === "platform" : null]);
    res.json({ items: rows.slice(0, query.count), next: rows.length > query.count ? rows[query.count - 1].id : null,
        mediaEnabled:!!process.env.CANVAS_MEDIA_WORKERS });
});

tasks.get("/duty",async (req,res) => {
    const user = await account(req);
    if (user.duty==="member") throw new ApiError(403,"当前账号未获运维或审核权限");
    const { count,offset } = z.object({
        count:z.coerce.number().int().positive(),offset:z.coerce.number().int().nonnegative(),
    }).strict().parse(req.query);
    const { rows } = user.duty==="ops"
        ? await db.query(`SELECT id,request_id AS "requestId",kind,status,created_at AS "createdAt" FROM canvas.generation_tasks
            WHERE status IN ('unknown','archive_failed','partial','failed','interrupted')
            ORDER BY created_at DESC,id DESC LIMIT $1 OFFSET $2`,[count+1,offset])
        : await db.query(`SELECT o.id,o.ordinal,o.task_id AS "taskId",r.created_at AS at,a.mime,a.bytes
            FROM canvas.assigned_outputs r JOIN canvas.task_outputs o ON o.id=r.output_id
            LEFT JOIN canvas.assets a ON a.id=o.asset_id AND a.user_id=o.user_id
            WHERE r.reviewer_id=$3 ORDER BY r.created_at DESC,o.id DESC LIMIT $1 OFFSET $2`,[count+1,offset,user.id]);
    res.json({ items:rows.slice(0,count),more:rows.length>count });
});

async function inspect(req: Request, res: Response, outputId?: string) {
    const id = uuid.parse(req.params.id);
    const action = outputId ? "task.preview" : "task.detail";
    const result = await transaction(async client => {
        const current = await account(req, client);
        const assigned = !current.admin && current.duty==="reviewer" && outputId && (await client.query(
            `SELECT 1 FROM canvas.assigned_outputs r JOIN canvas.task_outputs o ON o.id=r.output_id
            WHERE r.reviewer_id=$1 AND r.output_id=$2 AND o.task_id=$3`,[current.id,outputId,id])).rowCount;
        const allowed = current.admin || !!assigned;
        const { rows: [task] } = await client.query(`SELECT ${columns},t.user_id,
            coalesce(j.suspended,false) AS suspended,
            CASE WHEN j.task_id IS NOT NULL THEN coalesce((j.input->'options'->>'count')::double precision,1) END AS requested,
            jsonb_array_length(j.sources) AS received,
            CASE WHEN $3 THEN coalesce(t.text_input, CASE WHEN j.task_id IS NOT NULL THEN jsonb_build_object(
                'prompt',j.input->>'prompt','options',j.input->'options',
                'references',ARRAY(SELECT m.asset_id FROM jsonb_array_elements_text(j.input->'images') WITH ORDINALITY k
                    LEFT JOIN canvas.assets a ON a.user_id=t.user_id AND a.collection='images' AND a.storage_key=k.value AND a.object_key IS NOT NULL
                    LEFT JOIN canvas.media_inputs m ON m.task_id=t.id AND m.user_id=t.user_id AND m.asset_id=a.id
                    ORDER BY k.ordinality)) END) END AS submission
            FROM canvas.generation_tasks t LEFT JOIN canvas.media_jobs j ON j.task_id=t.id AND j.user_id=t.user_id
            JOIN canvas.users u ON u.id=t.user_id WHERE t.id=$1 AND $2`, [id, allowed, current.admin && !outputId]);
        const outputs = task ? (await client.query(`SELECT o.id, o.ordinal, a.mime, a.bytes,
            (SELECT json_build_object('version',r.version,'state',r.state,'reason',r.reason,'at',r.created_at,'actor',u.username,
                'reviewer',reviewer.username)
                FROM canvas.output_reviews r JOIN canvas.users u ON u.id=r.actor_id
                LEFT JOIN canvas.users reviewer ON reviewer.id=r.reviewer_id AND reviewer.duty_version=r.duty_version
                WHERE r.output_id=o.id ORDER BY r.version DESC LIMIT 1) AS review,
            CASE WHEN o.id=$3 THEN o.body END AS body,
            CASE WHEN o.id=$3 THEN a.profile_id END AS profile,
            CASE WHEN o.id=$3 THEN a.object_key END AS key
            FROM canvas.task_outputs o LEFT JOIN canvas.assets a ON a.id=o.asset_id AND a.user_id=o.user_id
            WHERE o.task_id=$1 AND o.user_id=$2 AND ($3::uuid IS NULL OR o.id=$3) ORDER BY o.ordinal`, [id,task.user_id,outputId])).rows : [];
        const permitted = !!task && (!outputId || outputs.length === 1);
        await client.query(`INSERT INTO canvas.audit_logs (actor_id,action,subject_id,resource_id,output_id,request_id)
            VALUES ($1,$2,$3,$4,$5,$6)`, [current.id, permitted ? action : `${action}.denied`, task?.user_id, id, outputId, res.locals.requestId]);
        if (!allowed) return { error: new ApiError(403, "没有查看此任务或结果的权限") };
        if (!permitted) return { error: new ApiError(404, "任务或输出不存在") };
        const { user_id, ...detail } = task;
        return { detail, outputs };
    });
    if (result.error) throw result.error;
    if (!outputId) {
        return res.json({ ...result.detail, outputs: result.outputs.map(({ id, ordinal, mime, bytes, review }) => ({ id, ordinal, mime, bytes, review })) });
    }
    const output = result.outputs[0];
    if (output.body !== null) return res.json({ text: output.body });
    return previewAsset(res, output);
}

async function previewAsset(res: Response, output: { key: string | null; profile: string }) {
    if (!output.key || !process.env.CANVAS_MASTER_KEY_FILE || !process.env.CANVAS_S3_ORIGINS) throw new ApiError(409, "原件暂不可用");
    const { profile, storage } = await import("./storage.js");
    const store = storage(await profile(output.profile));
    try { return res.json({ url: await store.read(output.key) }); }
    finally { store.close(); }
}

tasks.get("/:id", async (req, res) => { await inspect(req, res); });
tasks.post("/:id/references/:assetId/preview", async (req, res) => {
    const actor = await admin(req);
    const id = uuid.parse(req.params.id);
    const assetId = uuid.parse(req.params.assetId);
    const { rows: [asset] } = await db.query(`SELECT t.user_id,a.profile_id AS profile,a.object_key AS key
        FROM canvas.generation_tasks t JOIN canvas.assets a ON a.user_id=t.user_id AND a.collection='images' AND a.id=$2
        WHERE t.id=$1 AND (t.text_input->'references' ? a.id::text OR EXISTS (
            SELECT 1 FROM canvas.media_inputs m WHERE m.task_id=t.id AND m.user_id=t.user_id AND m.asset_id=a.id))`, [id,assetId]);
    await db.query(`INSERT INTO canvas.audit_logs (actor_id,action,subject_id,resource_id,resource_key,request_id)
        VALUES ($1,$2,$3,$4,$5,$6)`, [actor.id,asset ? "task.reference" : "task.reference.denied",asset?.user_id,id,assetId,res.locals.requestId]);
    if (!asset) throw new ApiError(404, "任务参考图不存在");
    await previewAsset(res, asset);
});
tasks.post("/:id/outputs/:outputId/preview", async (req, res) => {
    z.object({}).strict().parse(req.body);
    await inspect(req, res, uuid.parse(req.params.outputId));
});

tasks.post("/:id/outputs/:outputId/review",async (req,res) => {
    const id = uuid.parse(req.params.id);
    const outputId = uuid.parse(req.params.outputId);
    const { password,reason,state,version,reviewer } = z.object({
        password:z.string().min(1),reason:z.string().trim().min(1),
        reviewer:accountName.optional(),
        state:z.enum(["pending","verified","restricted"]),version:z.number().int().nonnegative(),
    }).strict().parse(req.body);
    await recheck(req,password);
    if (reviewer && state!=="pending") throw new ApiError(400,"仅待复核的结果可以指派");
    const owner = await transaction(async client => {
        const actor = await admin(req,client);
        const assignee = reviewer && (await client.query(`SELECT id,duty_version FROM canvas.users
            WHERE lower(username)=lower($1) AND status='active' AND duty='reviewer' FOR SHARE`,[reviewer])).rows[0];
        if (reviewer && !assignee) throw new ApiError(409,"请填写已启用的内容审核员登录名");
        const { rows:[output] } = await client.query(`SELECT o.user_id,o.asset_id,o.ordinal,t.model,t.created_at
            FROM canvas.task_outputs o JOIN canvas.generation_tasks t ON o.task_id=t.id
            WHERE o.task_id=$1 AND o.id=$2 FOR UPDATE OF o`,[id,outputId]);
        if (!output) throw new ApiError(404,"任务或输出不存在");
        if (!output.asset_id && state==="restricted") throw new ApiError(409,"已写入作品的文本无法单独限制展示");
        const { rows:[prior] } = await client.query(`SELECT version,state FROM canvas.output_reviews
            WHERE output_id=$1 ORDER BY version DESC LIMIT 1`,[outputId]);
        if ((prior?.version ?? 0)!==version) throw new ApiError(409,"复核记录已变化，请刷新后重试");
        if (prior?.state==="restricted" && state==="pending") throw new ApiError(409,"解除展示限制前请先核实结果");
        await client.query(`INSERT INTO canvas.output_reviews(output_id,version,state,actor_id,reason,reviewer_id,duty_version)
            VALUES ($1,$2,$3,$4,$5,$6,$7)`,[outputId,version+1,state,actor.id,reason,assignee?.id,assignee?.duty_version]);
        if (state!==prior?.state) {
            const message = `${output.model}（${output.created_at.toISOString()}）的结果 ${output.ordinal+1} 已更新为「${reviewStates[state]}」${prior?.state==="restricted" ? "，已解除访问限制" : ""}。`;
            await client.query("INSERT INTO canvas.notices(user_id,topic,message,media) VALUES ($1,'review',$2,$3)",[output.user_id,message,!!output.asset_id]);
        }
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,subject_id,resource_id,output_id,request_id)
            VALUES ($1,$2,$3,$4,$5,$6)`,[actor.id,`review.${state}`,output.user_id,id,outputId,res.locals.requestId]);
        return output.user_id;
    });
    notifyMember(owner);
    res.sendStatus(204);
});
