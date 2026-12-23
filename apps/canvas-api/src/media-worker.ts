import type { IncomingMessage } from "node:http";
import type { PoolClient } from "pg";
import { fileTypeFromBuffer } from "file-type";
import { buildModelApiUrl } from "@infinite-canvas/model-runtime/script";
import { platformPrefix } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { mediaMime } from "./assets.js";
import { connection } from "./channels.js";
import { timing, type MediaInput } from "./media.js";
import { ApiError } from "./session.js";
import { profile, storage, uploadLimit } from "./storage.js";
import { upstream } from "./upstream.js";
import { seal, unseal } from "./vault.js";
import { canDispatch } from "./quotas.js";
import { checkSite } from "./site.js";
import { metrics } from "./operations.js";

type Job = {
    task_id: string; user_id: string; input: MediaInput; status: string; key_version: string;
    lease: string; profile_id: string; remote_id: string | null; sources: string[] | null;
};
const uncertain = "上游是否已受理尚不确定，可能已计费。请先到原渠道核实，系统不会重新生成。";

async function claim(): Promise<Job | undefined> {
    const { rows: [job] } = await db.query<Job>(`WITH candidate AS (
        SELECT j.task_id,t.status FROM canvas.media_jobs j JOIN canvas.generation_tasks t ON j.task_id=t.id
        WHERE NOT j.suspended AND (j.lease_until IS NULL OR j.lease_until<=now()) AND j.next_run<=now()
        AND (t.status IN ('waiting','archiving','running') OR (t.status='queued' AND EXISTS (
            SELECT 1 FROM canvas.queue_control WHERE NOT paused AND NOT canvas.queue_restricted(rules,t.kind,t.provider_host,t.model,true))
            AND EXISTS (SELECT 1 FROM canvas.site WHERE settings->>'mode'='normal' AND NOT (settings->'disabled' ? t.kind))
            AND NOT EXISTS (SELECT 1 FROM canvas.user_quota q WHERE q.user_id=j.user_id AND q.rules ? 'concurrent'
                AND (q.rules->>'concurrent')::bigint <= (SELECT count(*) FROM canvas.generation_tasks active
                    WHERE active.user_id=j.user_id AND active.status IN ('running','waiting')))))
        ORDER BY j.next_run FOR UPDATE OF j SKIP LOCKED LIMIT 1
    ) UPDATE canvas.media_jobs j SET lease=gen_random_uuid(),lease_until=now()+$1*interval '1 second'
        FROM candidate c WHERE j.task_id=c.task_id RETURNING j.*,c.status`, [timing.CANVAS_LEASE_SECONDS]);
    return job;
}

// 只有当前持租者可以写入进度。取消、超时和接管都会使迟到的响应失效。
async function locked(job: Job, run: (client: PoolClient) => Promise<void>) {
    await transaction(async client => {
        // 与账号禁用、任务受理保持一致，先锁账号再锁任务。
        await client.query("SELECT id FROM canvas.users WHERE id=$1 FOR UPDATE", [job.user_id]);
        const owner = await client.query("SELECT 1 FROM canvas.media_jobs WHERE task_id=$1 AND lease=$2 AND lease_until>now() FOR UPDATE", [job.task_id,job.lease]);
        if (!owner.rowCount) throw new Error("lease lost");
        await run(client);
    });
}

async function release(job: Job, status: string, problem?: string, suspended = false) {
    const ended = !["queued","waiting"].includes(status);
    await locked(job, async client => {
        await client.query(`UPDATE canvas.media_jobs SET lease=NULL,lease_until=NULL,updated_at=now(),
            remote_id=$2,suspended=$3,next_run=now()+$4*interval '1 second',sources=$5 WHERE task_id=$1`,
        [job.task_id,job.remote_id,suspended,timing.CANVAS_VIDEO_POLL_SECONDS,status === "completed" || !job.sources ? null : JSON.stringify(job.sources)]);
        await client.query(`UPDATE canvas.generation_tasks SET status=$2,problem=$3,ended_at=CASE WHEN $4 THEN now() END WHERE id=$1`,
            [job.task_id,status,problem,ended]);
    });
}

async function bytes(response: IncomingMessage, max: number) {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of response) {
        total += chunk.length;
        if (total > max) throw new ApiError(413, "上游结果超过已配置的大小限制");
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
}

async function payload(response: IncomingMessage) {
    return JSON.parse((await bytes(response, timing.CANVAS_MEDIA_RESPONSE_BYTES)).toString());
}

async function prepare(job: Job, signal: AbortSignal) {
    const input = job.input;
    const { model,prompt } = input;
    if (input.kind === "audio") {
        const { voice,format,speed,instructions } = input.options;
        return { path: "/audio/speech", body: { model, input: prompt, voice, response_format: format, speed: Number(speed), ...(instructions && { instructions }) } };
    }
    const image = input.kind === "image";
    const fields = image ? {
        model, prompt, n: input.options.count, output_format: "png",
        quality: ["low","medium","high","xhigh","max"].includes(input.options.quality ?? "") ? input.options.quality : undefined,
        background: input.options.background === "transparent" ? "transparent" : undefined,
        response_format: model.includes("gpt-image") ? undefined : "b64_json", size: input.options.size || undefined,
    } : { model, prompt, seconds: input.options.seconds, size: input.options.size || undefined };
    if (image && !input.images.length) return { path: "/images/generations", body: fields };
    const body = new FormData();
    for (const [field,value] of Object.entries(fields)) if (value !== undefined) body.set(field,String(value));
    let total = 0;
    for (const key of input.images) {
        const { rows: [asset] } = await db.query(`SELECT a.* FROM canvas.media_inputs m JOIN canvas.visible_assets a
            ON a.user_id=m.user_id AND a.id=m.asset_id WHERE m.task_id=$1 AND a.storage_key=$2`, [job.task_id,key]);
        if (!asset || (total += Number(asset.bytes)) > timing.CANVAS_MEDIA_RESPONSE_BYTES) throw new ApiError(422, "参考图不可用或合计大小超出限制");
        const store = storage(await profile(asset.profile_id));
        try {
            const blob = await store.reference(asset.object_key, signal);
            body.append(image ? input.images.length > 1 ? "image[]" : "image" : "input_reference", blob, `reference.${asset.mime.split("/")[1]}`);
        } finally { store.close(); }
    }
    return { path: image ? "/images/edits" : "/videos", body };
}

async function credentials(job: Job) {
    const input = job.input;
    const auth = await connection(job.user_id,input.groupId,input.revision,input,db,job.remote_id ? job.key_version : undefined,true);
    if (auth.version !== job.key_version) throw new ApiError(409, "原渠道凭据已变更，任务已暂停");
    return auth;
}

async function archive(job: Job, signal: AbortSignal, originals: (Buffer | undefined)[] = []) {
    const p = await profile(job.profile_id);
    const store = storage(p);
    const { kind } = job.input;
    const sources = job.sources!;
    let saved = 0;
    const expected = job.input.kind === "image" ? Math.max(job.input.options.count,sources.length) : sources.length;
    let missing = sources.length < expected;
    try {
        for (const [ordinal, source] of sources.entries()) {
            if (signal.aborted) break;
            const exists = await db.query("SELECT 1 FROM canvas.task_outputs WHERE task_id=$1 AND ordinal=$2", [job.task_id,ordinal]);
            if (exists.rowCount) { saved++; continue; }
            const objectKey = `${p.prefix}/generated/${job.user_id}/${job.task_id}/${ordinal}`;
            try {
                let head = await store.head(objectKey).catch(error => {
                    if (error.$metadata?.httpStatusCode !== 404) throw error;
                });
                if (!head) {
                    let data = originals[ordinal];
                    if (!data && source) {
                        let result: IncomingMessage;
                        if (source === "content" && job.remote_id) {
                            const gateway = await credentials(job);
                            result = await upstream(new URL(buildModelApiUrl(gateway.base,`/videos/${job.remote_id}/content`)), gateway, signal);
                        } else {
                            const url = new URL(unseal(`${job.task_id}:${ordinal}`,source));
                            result = await upstream(url,null,signal);
                        }
                        data = await bytes(result,uploadLimit);
                    }
                    if (!data) { missing = true; continue; }
                    if (data.length > uploadLimit) throw new Error();
                    const mime = mediaMime.parse((await fileTypeFromBuffer(data))?.mime.replace("audio/x-wav","audio/wav"));
                    if (!mime.startsWith(`${kind}/`)) throw new Error();
                    await store.original(objectKey,data,mime,signal);
                    head = await store.head(objectKey);
                }
                const mime = mediaMime.parse(head.ContentType);
                if (!mime.startsWith(`${kind}/`) || !head.ContentLength || head.ContentLength > uploadLimit) throw new Error();
                const size = head.ContentLength;
                await locked(job, async client => {
                    const { rows: [asset] } = await client.query(`INSERT INTO canvas.assets
                        (id,user_id,profile_id,mime,bytes,object_key,collection,storage_key)
                        VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                    [job.user_id,p.id,mime,size,objectKey,kind === "image" ? "images" : "media",`${kind}:${job.task_id}-${ordinal}`]);
                    await client.query(`INSERT INTO canvas.task_outputs (user_id,task_id,asset_id,ordinal) VALUES ($1,$2,$3,$4)`,
                        [job.user_id,job.task_id,asset.id,ordinal]);
                });
                saved++;
            } catch {
                if (!source) missing = true;
            }
        }
    } finally { store.close(); }
    if (saved === expected) return release(job,"completed");
    await release(job,saved ? "partial" : "archive_failed", missing
        ? "部分原件未落盘且上游未提供可恢复的地址，无法重新获取。"
        : `已归档 ${saved}/${expected} 项。可核对存储并补归档，临时地址过期后可能无法恢复。`,true);
}

async function execute(job: Job, signal: AbortSignal) {
    if (job.status === "running") return release(job,"unknown",uncertain);
    if (job.status === "archiving") return archive(job,signal);
    // 只有首次排队可提交生成。等待查询时缺少上游编号，不能降级成新请求。
    if (job.status!=="queued" && !job.remote_id) return release(job,"unknown",uncertain);
    const input = job.input;
    const originals: (Buffer | undefined)[] = [];
    const sources: string[] = [];
    try {
        const request = job.remote_id ? null : await prepare(job,signal);
        const gateway = await credentials(job);
        const { base,key } = gateway;
        const endpoint = (path: string) => new URL(buildModelApiUrl(base,path));
        if (request) {
            const p = await profile(job.profile_id);
            if (p.status !== "active") throw new ApiError(409,"写入目标已切换，请检查原存储配置");
            storage(p).close();
            await locked(job, async client => {
                await checkSite(client,input.kind);
                const dispatch = await client.query(`SELECT 1 FROM canvas.queue_control
                    WHERE NOT paused AND NOT canvas.queue_restricted(rules,$1,$2,$3,true) FOR SHARE`,
                [input.kind,new URL(base).hostname,input.model]);
                if (!dispatch.rowCount || !await canDispatch(client,job.user_id)) {
                    await client.query("UPDATE canvas.media_jobs SET lease=NULL,lease_until=NULL WHERE task_id=$1", [job.task_id]);
                    return;
                }
                const channel = input.groupId.startsWith(platformPrefix)
                    ? await client.query(`SELECT 1 FROM canvas.platform_channels WHERE id=$1 AND version=$2 AND enabled AND models @> $3::jsonb FOR SHARE SKIP LOCKED`,
                        [input.groupId.slice(platformPrefix.length),job.key_version,JSON.stringify([{name:input.model,scriptId:input.scriptId}])])
                    : await client.query(`SELECT 1 FROM canvas.channel_keys k JOIN canvas.channel_settings s ON s.user_id=k.user_id
                        WHERE k.user_id=$1 AND k.group_id=$2 AND k.version=$3 AND s.revision=$4 FOR SHARE`,
                        [job.user_id,input.groupId,job.key_version,input.revision]);
                if (!channel.rowCount) throw new ApiError(409,"渠道或模型已变更，任务已暂停");
                const allowed = await client.query(`SELECT 1 FROM canvas.users u,canvas.storage_profiles p,canvas.model_policy policy
                    WHERE u.id=$1 AND u.status='active' AND p.id=$2 AND p.status='active'
                    AND NOT ($3=ANY(policy.disabled_models) OR $4=ANY(policy.disabled_scripts) OR $5=ANY(policy.deny_hosts))
                    AND (cardinality(policy.allow_hosts)=0 OR $5=ANY(policy.allow_hosts)) FOR SHARE`,
                [job.user_id,p.id,input.model,input.scriptId,new URL(base).hostname]);
                if (!allowed.rowCount) throw new ApiError(409,"账号、队列、渠道或访问策略已变更");
                await client.query("UPDATE canvas.generation_tasks SET status='running' WHERE id=$1", [job.task_id]);
                job.status = "running";
            });
            if (job.status !== "running") return;
            const response = await upstream(endpoint(request.path),gateway,signal,request.body);
            if (input.kind === "audio") {
                sources.push("");
                originals.push(await bytes(response,uploadLimit));
            } else {
                const data = await payload(response);
                if (input.kind === "video") {
                    const id = data.id ?? data.data?.id;
                    if (typeof id !== "string" || !/^[\w-]+$/.test(id) || id.includes(key)) throw new Error();
                    job.remote_id = id;
                    return release(job,"waiting");
                }
                const items = data.data ?? data.images ?? data.results;
                if (!Array.isArray(items) || !items.length) throw new Error();
                for (const [index,item] of items.entries()) {
                    sources.push(typeof item?.url === "string" && !item.url.includes(key) ? seal(`${job.task_id}:${index}`,item.url) : "");
                    originals.push(typeof item?.b64_json === "string" ? Buffer.from(item.b64_json,"base64") : undefined);
                }
            }
        } else {
            const data = await payload(await upstream(endpoint(`/videos/${job.remote_id}`),gateway,signal));
            const state = data.data ?? data;
            if (["failed","cancelled"].includes(state.status)) return release(job,"failed","上游视频任务失败或已取消");
            const url = state.video_url ?? state.result_url ?? state.url ?? state.content?.video_url ?? state.content?.url;
            if (typeof url === "string" && url && !url.includes(key)) sources.push(seal(`${job.task_id}:0`,url));
            else if (state.status === "completed") sources.push("content");
            else if (["queued","pending","running","in_progress","processing"].includes(state.status)) return release(job,"waiting");
            else throw new Error();
        }
    } catch (error) {
        if (job.status === "running") {
            if (error instanceof ApiError && [422,429].includes(error.status)) return release(job,"failed",error.message);
            return release(job,"unknown",uncertain);
        }
        return release(job,job.status,error instanceof ApiError ? error.message : "执行条件不满足或查询失败，任务已暂停",true);
    }
    await locked(job, async client => {
        await client.query("UPDATE canvas.media_jobs SET sources=$2,updated_at=now() WHERE task_id=$1", [job.task_id,JSON.stringify(sources)]);
        await client.query("UPDATE canvas.generation_tasks SET status='archiving' WHERE id=$1", [job.task_id]);
    });
    job.sources = sources;
    await archive(job,signal,originals);
}

export function startWorkers() {
    const active = new Set<Promise<void>>();
    let closing = false;
    async function work() {
        const job = await claim();
        metrics.lastSuccess = new Date();
        if (!job) return;
        const controller = new AbortController();
        const timer = setInterval(() => {
            void db.query(`UPDATE canvas.media_jobs SET lease_until=now()+$3*interval '1 second'
                WHERE task_id=$1 AND lease=$2 AND lease_until>now()`, [job.task_id,job.lease,timing.CANVAS_LEASE_SECONDS])
                .then(result => { if (!result.rowCount) controller.abort(); }, () => controller.abort());
        },timing.CANVAS_RENEW_SECONDS * 1000);
        try {
            await execute(job, AbortSignal.any([controller.signal,AbortSignal.timeout(timing.CANVAS_MEDIA_SECONDS * 1000)]));
        } catch (error) {
            if (job.sources && !controller.signal.aborted) {
                await release(job,"archive_failed","归档中断，请检查存储配置后补归档",true);
            } else throw error;
        } finally { clearInterval(timer); }
    }
    function tick() {
        metrics.tick = new Date();
        while (!closing && active.size < timing.CANVAS_MEDIA_WORKERS) {
            const task = work().catch(() => {
                metrics.failures++;
                console.error("媒体执行中断，等待核对租约");
            }).finally(() => active.delete(task));
            active.add(task);
        }
    }
    const timer = setInterval(tick,timing.CANVAS_POLL_SECONDS * 1000);
    tick();
    return async () => {
        closing = true;
        clearInterval(timer);
        await Promise.allSettled(active);
    };
}
