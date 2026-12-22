import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { ModelTask } from "@infinite-canvas/shared/model-http";
import type { QueuePolicy } from "@infinite-canvas/shared/wayvia";
import { modelBase } from "./upstream.js";
import { account, admin, ApiError, recheck } from "./session.js";
import { connection } from "./channels.js";
import { db, transaction } from "./db.js";
import { checkGeneration } from "./quotas.js";

const positive = z.coerce.number().int().positive();
export const timing = z.object({
    CANVAS_MEDIA_WORKERS: positive, CANVAS_MEDIA_SECONDS: positive,
    CANVAS_LEASE_SECONDS: positive, CANVAS_RENEW_SECONDS: positive,
    CANVAS_POLL_SECONDS: positive, CANVAS_VIDEO_POLL_SECONDS: positive,
    CANVAS_MEDIA_RESPONSE_BYTES: positive,
}).refine(value => value.CANVAS_RENEW_SECONDS < value.CANVAS_LEASE_SECONDS, "续租间隔须小于租期").parse(process.env);

const name = z.string().min(1);
const uuid = z.string().uuid();
const target = z.object({ page: z.literal("canvas"), projectId: name, nodeId: name, slotId: name.optional() }).strict();
const base = z.object({
    taskId: uuid, target, projectId: name, revision: z.number().int(), groupId: name, model: name, prompt: z.string(),
}).strict();
const submission = z.discriminatedUnion("kind", [
    base.extend({
        kind: z.literal("image"), scriptId: z.literal("openai-image"), images: z.array(name),
        options: z.object({
            count: z.number().int().positive(), size: z.string().optional(), quality: z.string().optional(), background: z.string().optional(),
        }).strict(),
    }),
    base.extend({
        kind: z.literal("audio"), scriptId: z.literal("openai-audio"),
        options: z.object({
            voice: name, format: z.enum(["mp3","wav","opus","aac","flac"]), speed: z.string().refine(v => Number(v) >= 0.25 && Number(v) <= 4),
            instructions: z.string(),
        }).strict(),
    }),
    base.extend({
        kind: z.literal("video"), scriptId: z.literal("openai-video"), images: z.array(name).max(1),
        options: z.object({ seconds: name, size: z.string().nullable() }).strict(),
    }),
]);
export type MediaInput = z.infer<typeof submission>;
export const media = Router();
export const queue = Router();

async function snapshot(user: string, id: string) {
    const { rows: [row] } = await db.query(`SELECT j.client_id,j.input->'target' AS target,j.updated_at,j.suspended,
        t.kind,t.model,t.status,t.problem,t.created_at,coalesce((j.input->'options'->>'count')::double precision,1) AS requested,
        (SELECT json_agg(json_build_object('key',a.storage_key,'collection',a.collection,'mimeType',a.mime) ORDER BY o.ordinal)
            FROM canvas.task_outputs o JOIN canvas.visible_assets a ON a.user_id=o.user_id AND a.id=o.asset_id
            WHERE o.task_id=t.id AND o.user_id=t.user_id
            HAVING min(o.ordinal)=0 AND max(o.ordinal)+1=count(*)) AS outputs
        FROM canvas.media_jobs j JOIN canvas.generation_tasks t ON j.task_id=t.id WHERE j.user_id=$1 AND j.client_id=$2`, [user,id]);
    if (!row) throw new ApiError(404, "生成任务不存在或未被受理");
    // 画布按数组位置回填。缺项或限制展示时保留绑定，避免后续结果错位。
    const blocked = row.status === "completed" && (row.outputs?.length ?? 0) < row.requested;
    const status: ModelTask["status"] = blocked ? "paused" : ["queued","waiting","archiving","running"].includes(row.status)
        ? row.suspended ? "paused" : "running"
        : ["archive_failed","partial"].includes(row.status) ? "paused" : row.status === "unknown" ? "interrupted" : row.status;
    const task: ModelTask = {
        taskId: row.client_id, target: row.target, model: row.model, action: row.kind, status,
        revision: row.updated_at.toISOString(), createdAt: row.created_at.getTime(), updatedAt: row.updated_at.getTime(),
        result: status !== "completed" ? undefined : row.kind === "image" ? row.outputs : row.outputs[0],
        message: blocked ? "部分结果暂不可用，请在媒体生成记录中查看其他结果。解除限制后重新打开画布。" : row.problem ?? undefined,
        code: status === "cancelled" ? "MODEL_TASK_CANCELLED" : status === "paused" ? "MODEL_TASK_PAUSED" :
            status === "interrupted" ? "MODEL_TASK_INTERRUPTED" : status === "failed" ? "MODEL_FAILED" : undefined,
    };
    return { ...task, stage: row.status, blocked, pollSeconds: timing.CANVAS_POLL_SECONDS };
}

media.post("/", async (req, res) => {
    const input = submission.parse(req.body);
    const { taskId, projectId, target, groupId, revision, model, scriptId, kind } = input;
    if (target.projectId !== projectId) throw new ApiError(409, "任务目标与当前画布不匹配");
    const owner = await transaction(async client => {
        const user = await account(req, client);
        const existing = await client.query("SELECT input=$3::jsonb AS same FROM canvas.media_jobs WHERE user_id=$1 AND client_id=$2", [user.id,taskId,input]);
        if (existing.rowCount) {
            if (!existing.rows[0].same) throw new ApiError(409, "任务标识已用于其他请求");
            return user.id;
        }
        await checkGeneration(client,user.id,kind);
        const { version,channelId,host } = await connection(user.id, groupId, revision, input, client);
        const accepting = await client.query(`SELECT 1 FROM canvas.queue_control
            WHERE accepting AND NOT canvas.queue_restricted(rules,$1,$2,$3,false) FOR SHARE`,[kind,host,model]);
        if (!accepting.rowCount) throw new ApiError(409, "管理员已暂停接收此类媒体任务");
        const { rows: [project] } = await client.query(`SELECT 1 FROM canvas.projects p
            WHERE p.user_id=$1 AND p.project_id=$2 AND deleted_at IS NULL AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(p.document->'nodes') n,
                    jsonb_array_elements(n->'metadata'->'tasks') b
                WHERE n->>'id'=$3 AND b->>'nodeId'=$3 AND b->>'projectId'=$2 AND b->>'taskId'=$4
                AND b->>'slotId' IS NOT DISTINCT FROM $5
            ) FOR SHARE`, [user.id,projectId,target.nodeId,taskId,target.slotId]);
        if (!project) throw new ApiError(409, "请先保存画布及当前任务目标");
        const { rows: [store] } = await client.query("SELECT id FROM canvas.storage_profiles WHERE status='active' FOR SHARE");
        if (!store) throw new ApiError(409, "管理员尚未启用对象存储");
        const { rows: [task] } = await client.query(`INSERT INTO canvas.generation_tasks
            (user_id,project_id,kind,model,script_id,status,request_id,channel_id,provider_host) VALUES ($1,$2,$3,$4,$5,'queued',$6,$7,$8) RETURNING id`,
        [user.id,projectId,kind,model,scriptId,res.locals.requestId,channelId,host]);
        await client.query(`INSERT INTO canvas.media_jobs (task_id,user_id,client_id,input,key_version,profile_id)
            VALUES ($1,$2,$3,$4,$5,$6)`, [task.id,user.id,taskId,input,version,store.id]);
        if (kind !== "audio" && input.images.length) {
            const found = await client.query(`INSERT INTO canvas.media_inputs (user_id,task_id,asset_id)
                SELECT user_id,$2,id FROM canvas.visible_assets WHERE user_id=$1 AND collection='images' AND object_key IS NOT NULL
                AND storage_key=ANY($3::text[])`, [user.id,task.id,input.images]);
            if (found.rowCount !== new Set(input.images).size) throw new ApiError(422, "参考图不存在或尚未归档");
        }
        return user.id;
    });
    res.status(202).json(await snapshot(owner, taskId));
});

media.get("/", async (req,res) => {
    const user = await account(req);
    const { before,count } = z.object({ before: uuid.optional(),count: z.coerce.number().positive().int() }).strict().parse(req.query);
    const { rows } = await db.query(`SELECT t.id,j.client_id AS "taskId",t.kind,t.model,t.status,t.problem,t.project_id AS "projectId",
        t.created_at AS "createdAt",j.suspended,
        coalesce((SELECT json_agg(json_build_object('id',a.id,'mime',a.mime,'ordinal',o.ordinal,'review',
            (SELECT r.state FROM canvas.output_reviews r WHERE r.output_id=o.id ORDER BY version DESC LIMIT 1)) ORDER BY o.ordinal)
            FROM canvas.task_outputs o JOIN canvas.assets a ON o.asset_id=a.id AND o.user_id=a.user_id
            WHERE o.user_id=t.user_id AND o.task_id=t.id),'[]') AS outputs
        FROM canvas.generation_tasks t JOIN canvas.media_jobs j ON j.task_id=t.id
        WHERE t.user_id=$1 AND ($2::uuid IS NULL OR (t.created_at,t.id) <
            (SELECT created_at,id FROM canvas.generation_tasks WHERE user_id=$1 AND id=$2))
        ORDER BY t.created_at DESC,t.id DESC LIMIT $3`, [user.id,before,count+1]);
    res.json({ items: rows.slice(0,count), next: rows.length > count ? rows[count-1].id : null });
});

media.get("/:id", async (req, res) => {
    const user = await account(req);
    res.json(await snapshot(user.id, uuid.parse(req.params.id)));
});

async function control(req: Request, res: Response, management: boolean) {
    const id = uuid.parse(req.params.id);
    const operation = z.enum(["cancel","resume"]).parse(req.params.action);
    if (management) await recheck(req, z.object({ password: name }).strict().parse(req.body).password);
    const result = await transaction(async client => {
        const actor = await (management ? admin : account)(req, client);
        const { rows: [job] } = await client.query(`SELECT j.*,t.status FROM canvas.media_jobs j JOIN canvas.generation_tasks t ON t.id=j.task_id
            WHERE ${management ? "j.task_id=$1" : "j.client_id=$1 AND j.user_id=$2"} FOR UPDATE OF j`,
        management ? [id] : [id,actor.id]);
        if (!job) throw new ApiError(404, "未找到可操作的媒体任务");
        let status: string;
        let problem: string | undefined;
        if (operation === "cancel" && ["queued","waiting","running"].includes(job.status)) {
            status = job.status === "queued" ? "cancelled" : "unknown";
            problem = status === "unknown" ? "已停止本地处理，上游取消未确认，可能仍会计费。请先到原渠道核实。" : "已取消排队";
        } else if (operation === "resume" && job.suspended && (job.sources || job.remote_id || (!management && job.status === "queued"))) {
            status = job.sources ? "archiving" : job.remote_id ? "waiting" : "queued";
            if (status === "queued") {
                const auth = await connection(job.user_id,job.input.groupId,job.input.revision,job.input,client);
                if (job.key_version !== auth.version) throw new ApiError(409,"原渠道凭据已变化，无法继续排队");
            }
        } else throw new ApiError(409, "当前任务状态不支持此操作");
        await client.query(`UPDATE canvas.media_jobs SET suspended=false,lease=NULL,lease_until=NULL,next_run=now(),updated_at=now() WHERE task_id=$1`, [job.task_id]);
        await client.query(`UPDATE canvas.generation_tasks SET status=$2,problem=$3,ended_at=CASE WHEN $4 THEN now() END WHERE id=$1`,
            [job.task_id,status,problem,operation === "cancel"]);
        await client.query(`INSERT INTO canvas.audit_logs (actor_id,action,subject_id,resource_id,request_id) VALUES ($1,$2,$3,$4,$5)`,
            [actor.id,`task.${operation}.${status}`,job.user_id,job.task_id,res.locals.requestId]);
        return job;
    });
    if (management) res.sendStatus(204);
    else res.json(await snapshot(result.user_id, result.client_id));
}
media.post("/:id/:action", (req,res) => control(req,res,false));
queue.post("/tasks/:id/:action", (req,res) => control(req,res,true));
queue.get("/queues", async (req,res) => {
    await admin(req);
    const { rows: [state] } = await db.query(`SELECT paused,accepting,version,rules,
        (SELECT count(*)::int FROM canvas.generation_tasks WHERE kind IN ('image','video','audio')
            AND status IN ('running','waiting','archiving')) AS running,
        (SELECT count(*)::int FROM canvas.media_jobs j JOIN canvas.generation_tasks t ON j.task_id=t.id
            WHERE t.status='queued' AND NOT suspended) AS queued FROM canvas.queue_control`);
    res.json(state);
});
queue.get("/queues/events",async (req,res) => {
    await admin(req);
    const { before,count } = z.object({before:positive.optional(),count:positive}).strict().parse(req.query);
    const { rows } = await db.query(`SELECT e.version,e.target,e.created_at AS at,e.reason,u.username,
        e.before_rule AS previous,e.after_rule AS current FROM canvas.queue_events e
        JOIN canvas.users u ON u.id=e.actor_id WHERE ($1::int IS NULL OR version<$1)
        ORDER BY version DESC LIMIT $2`,[before,count+1]);
    res.json({ items:rows.slice(0,count),next:rows.length>count ? rows[count-1].version : null });
});
const queueChange = z.object({
    target:z.string().refine(target => {
        if (target==="all" || /^kind:(image|audio|video)$/.test(target)) return true;
        if (target.startsWith("model:")) return !!target.slice(6).trim();
        if (!target.startsWith("host:")) return false;
        const host = target.slice(5);
        try { return modelBase(`https://${host}`)===`https://${host}` && new URL(`https://${host}`).hostname===host; }
        catch { return false; }
    }),
    version:positive,paused:z.boolean(),accepting:z.boolean(),
}).strict();

function changeQueue(current:QueuePolicy, change:z.infer<typeof queueChange>) {
    const { target,version,paused,accepting } = change;
    if (version!==current.version) throw new ApiError(409,"队列策略已变化，请刷新后重新预览");
    const next = { paused,accepting };
    const global = { paused:current.paused,accepting:current.accepting };
    const before = target==="all" ? global : current.rules[target] ?? { paused:false,accepting:true };
    const rules = { ...current.rules };
    if (target!=="all") {
        if (!paused && accepting) delete rules[target];
        else rules[target] = next;
    }
    return { before,next,rules,...(target==="all" ? next : global) };
}

queue.post("/queues/preview",async (req,res) => {
    await admin(req);
    const input = queueChange.parse(req.body);
    const { rows:[current] } = await db.query<QueuePolicy>("SELECT * FROM canvas.queue_control");
    const changed = changeQueue(current,input);
    const { rows:[impact] } = await db.query(`WITH matches AS (
        SELECT t.status,j.suspended,
            $2 OR canvas.queue_restricted($3,t.kind,t.provider_host,t.model,true) AS previous,
            $4 OR canvas.queue_restricted($5,t.kind,t.provider_host,t.model,true) AS proposed
        FROM canvas.generation_tasks t JOIN canvas.media_jobs j ON t.id=j.task_id
        WHERE t.status IN ('queued','running','waiting','archiving')
        AND $1 IN ('all','kind:'||t.kind,'host:'||t.provider_host,'model:'||t.model)
    ) SELECT count(*) FILTER (WHERE status='queued' AND NOT suspended)::int AS queued,
        count(*) FILTER (WHERE status='queued' AND suspended)::int AS suspended,
        count(*) FILTER (WHERE status<>'queued')::int AS running,
        count(*) FILTER (WHERE status='queued' AND NOT suspended AND NOT previous AND proposed)::int AS stopping,
        count(*) FILTER (WHERE status='queued' AND NOT suspended AND previous AND NOT proposed)::int AS restarting
        FROM matches`,[input.target,current.paused,current.rules,changed.paused,changed.rules]);
    res.json({ ...input,...impact });
});

queue.post("/queues", async (req,res) => {
    const input = queueChange.extend({password:name,reason:z.string().trim().min(1)}).parse(req.body);
    const { target,password,reason,version,accepting,paused } = input;
    await recheck(req,password);
    await transaction(async client => {
        const actor = await admin(req,client);
        const { rows:[current] } = await client.query<QueuePolicy>("SELECT * FROM canvas.queue_control FOR UPDATE");
        const changed = changeQueue(current,input);
        await client.query("UPDATE canvas.queue_control SET paused=$1,accepting=$2,rules=$3,version=version+1",
            [changed.paused,changed.accepting,changed.rules]);
        await client.query(`INSERT INTO canvas.queue_events(version,actor_id,target,before_rule,after_rule,reason)
            VALUES ($1,$2,$3,$4,$5,$6)`,[version+1,actor.id,target,changed.before,changed.next,reason]);
        await client.query("INSERT INTO canvas.audit_logs (actor_id,action,resource_key,request_id) VALUES ($1,$2,$3,$4)",
            [actor.id, `queue.${accepting ? "accept" : "closed"}.${paused ? "pause" : "resume"}`,`queue/${version+1}/${target}`,res.locals.requestId]);
    });
    res.sendStatus(204);
});
