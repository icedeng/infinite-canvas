import { Router } from "express";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { RecoveryItem } from "@infinite-canvas/shared/wayvia";
import { transaction } from "./db.js";
import { admin,recheck } from "./session.js";

type RecoveryState = {
    status:string; suspended:boolean; lease:string|null; remote_id:string|null; sources:string[]|null; input:{kind:string};
};
type Candidate = RecoveryState & {task_id:string; user_id:string; stamp:string};

export function recoveryAction(job:RecoveryState):RecoveryItem["action"] {
    if (!job.suspended || job.lease) return null;
    if (job.status==="waiting" && job.input.kind==="video" && job.remote_id && !job.sources) return "waiting";
    if (["archive_failed","partial"].includes(job.status) && job.sources?.length) return "archiving";
    return null;
}

export const recovery = Router();
const id = z.string().uuid().transform(value => value.toLowerCase());
const unique = (ids:string[]) => new Set(ids).size===ids.length;
const preview = z.object({ids:z.array(id).min(1).refine(unique)}).strict();
const confirm = z.object({
    items:z.array(z.object({id,action:z.enum(["waiting","archiving"]),stamp:z.string().min(1)}).strict())
        .min(1).refine(items => unique(items.map(item => item.id))),
    password:z.string().min(1),
}).strict();

async function candidates(client:PoolClient,ids:string[],lock:boolean) {
    const {rows} = await client.query<Candidate>(`SELECT j.task_id,j.user_id,j.lease,j.suspended,j.remote_id,j.sources,
        json_build_object('kind',j.input->>'kind') AS input,t.status,extract(epoch FROM j.updated_at)::text AS stamp
        FROM canvas.media_jobs j JOIN canvas.generation_tasks t ON t.id=j.task_id AND t.user_id=j.user_id
        WHERE j.task_id=ANY($1::uuid[]) ORDER BY j.task_id ${lock ? "FOR UPDATE OF j,t" : ""}`,[ids]);
    const jobs = new Map(rows.map(row => [row.task_id,row]));
    return ids.map(id => {
        const job = jobs.get(id);
        const action = job ? recoveryAction(job) : null;
        const skip = action ? null : !job ? "没有对应媒体任务"
            : job.status==="unknown" ? "受理状态待核实，禁止重发"
            : job.status==="queued" ? "未下发任务须由用户控制"
            : !job.suspended || job.lease ? "处理中或已结束"
            : "缺少可恢复的上游编号或归档记录";
        return {job,item:{id,action,stamp:job?.stamp ?? null,skip}};
    });
}

recovery.post("/preview",async (req,res) => {
    await admin(req);
    const {ids} = preview.parse(req.body);
    const rows = await transaction(client => candidates(client,ids,false));
    res.json({items:rows.map(row => row.item),requestId:res.locals.requestId});
});

recovery.post("/",async (req,res) => {
    await admin(req);
    const {items,password} = confirm.parse(req.body);
    await recheck(req,password);
    const requestId = res.locals.requestId;
    const results = await transaction(async client => {
        const actor = await admin(req,client);
        const rows = await candidates(client,items.map(item => item.id),true);
        const output:RecoveryItem[] = [];
        for (const [index,{job,item}] of rows.entries()) {
            if (!job || !item.action || item.stamp!==items[index].stamp || item.action!==items[index].action) {
                await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,subject_id,resource_id,request_id)
                    VALUES ($1,'task.resume.skipped',$2,$3,$4)`,[actor.id,job?.user_id,item.id,requestId]);
                output.push({...item,action:null,skip:item.skip ?? "任务已变化，请重新预览"});
                continue;
            }
            await client.query(`UPDATE canvas.media_jobs SET suspended=false,lease_until=NULL,next_run=now(),updated_at=now()
                WHERE task_id=$1`,[item.id]);
            await client.query(`UPDATE canvas.generation_tasks SET status=$2,problem=NULL,ended_at=NULL WHERE id=$1`,
                [item.id,item.action]);
            await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,subject_id,resource_id,request_id)
                VALUES ($1,$2,$3,$4,$5)`,[actor.id,`task.resume.${item.action}`,job.user_id,item.id,requestId]);
            output.push(item);
        }
        return output;
    });
    res.json({items:results,requestId});
});
