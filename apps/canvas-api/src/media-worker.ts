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
import { failureReason, profile, storage, uploadLimit } from "./storage.js";
import { pendingMedia, preparePendingMedia } from "./pending-media.js";
import { missingPreviews, savePreview } from "./output-previews.js";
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

async function download(job: Job, ordinal: number, source: string, signal: AbortSignal) {
    if (source === "content" && job.remote_id) {
        const gateway = await credentials(job);
        const url = new URL(buildModelApiUrl(gateway.base,`/videos/${job.remote_id}/content`));
        return bytes(await upstream(url, gateway, signal), uploadLimit);
    }
    const url = new URL(unseal(`${job.task_id}:${ordinal}`,source));
    return bytes(await upstream(url,null,signal), uploadLimit);
}

async function archive(job: Job, signal: AbortSignal, originals?: (Buffer | undefined)[], stagingErrors: string[] = []) {
    const p = await profile(job.profile_id);
    const store = storage(p);
    const { kind } = job.input;
    const sources = job.sources!;
    const uploaded = new Map<number, Buffer>();
    let saved = 0;
    const expected = job.input.kind === "image" ? Math.max(job.input.options.count,sources.length) : sources.length;
    const problems = new Set<string>();
    if (sources.length < expected) problems.add(`上游只返回了 ${sources.length}/${expected} 项`);
    try {
        for (const [ordinal, source] of sources.entries()) {
            if (signal.aborted) { problems.add("归档超时或已中断"); break; }
            const pending = pendingMedia(job,ordinal);
            const objectKey = `${p.prefix}/generated/${job.user_id}/${job.task_id}/${ordinal}`;
            let step = "查询归档记录";
            try {
                const exists = await db.query("SELECT 1 FROM canvas.task_outputs WHERE task_id=$1 AND ordinal=$2", [job.task_id,ordinal]);
                if (exists.rowCount) {
                    await pending.clear();
                    saved++;
                    continue;
                }
                let data = originals?.[ordinal];
                const fetchOriginal = async () => {
                    step = "下载上游原件";
                    const body = await download(job,ordinal,source,signal);
                    try { await pending.save(body); }
                    catch (error) { stagingErrors[ordinal] = failureReason("加密暂存",error); }
                    return body;
                };
                // 首次拿到临时地址立即保存，避免存储故障期间链接过期。补归档先查已有对象。
                if (originals && !data && source) data = await fetchOriginal();
                step = "查询存储对象";
                let head = await store.head(objectKey).catch(error => {
                    if (error.$metadata?.httpStatusCode !== 404) throw error;
                });
                if (!head) {
                    step = "读取加密暂存原件";
                    data ??= await pending.read();
                    if (!data && source) data = await fetchOriginal();
                    if (!data) { problems.add("没有已保存的原件或可用的上游地址，无法重新获取"); continue; }
                    step = "校验原件格式";
                    if (data.length > uploadLimit) throw new ApiError(413,"原件超过文件大小限制");
                    const mime = mediaMime.parse((await fileTypeFromBuffer(data))?.mime.replace("audio/x-wav","audio/wav"));
                    if (!mime.startsWith(`${kind}/`)) throw new Error();
                    step = "写入存储原件";
                    await store.original(objectKey,data,mime,signal);
                    step = "校验写入结果";
                    head = await store.head(objectKey);
                    if (head.ContentLength !== data.length || head.ContentType !== mime) throw new Error();
                    // 复用内联结果和单件下载，避免多图链接任务在内存里累积整批原件。
                    if (kind !== "audio" && (originals?.[ordinal] || sources.length === 1)) uploaded.set(ordinal, data);
                }
                step = "校验存储对象类型和大小";
                const mime = mediaMime.parse(head.ContentType);
                if (!mime.startsWith(`${kind}/`) || !head.ContentLength || head.ContentLength > uploadLimit) throw new Error();
                const size = head.ContentLength;
                step = "登记归档结果";
                await locked(job, async client => {
                    const { rows: [asset] } = await client.query(`INSERT INTO canvas.assets
                        (id,user_id,profile_id,mime,bytes,object_key,collection,storage_key)
                        VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                    [job.user_id,p.id,mime,size,objectKey,kind === "image" ? "images" : "media",`${kind}:${job.task_id}-${ordinal}`]);
                    await client.query(`INSERT INTO canvas.task_outputs (user_id,task_id,asset_id,ordinal) VALUES ($1,$2,$3,$4)`,
                        [job.user_id,job.task_id,asset.id,ordinal]);
                });
                await pending.clear();
                saved++;
            } catch (error) {
                problems.add(failureReason(step,error));
                if (stagingErrors[ordinal]) problems.add(stagingErrors[ordinal]);
            }
        }
    } finally { store.close(); }
    // 先保全整批原件。预览失败不改变任务结果，补归档时也检查已登记的输出。
    if (kind !== "audio") {
        try {
            for (const row of await missingPreviews(job.task_id)) {
                await savePreview(row, signal, uploaded.get(row.ordinal));
            }
        } catch (error) { console.error(failureReason("查询缺失预览", error), job.task_id); }
    }
    if (saved === expected) return release(job,"completed");
    await release(job,saved ? "partial" : "archive_failed",
        `已归档 ${saved}/${expected} 项。${[...problems].join("。")}。补归档不会重新生成。`,true);
}

async function beginArchive(job: Job, sources: string[]) {
    job.sources = sources;
    await locked(job, async client => {
        await client.query("UPDATE canvas.media_jobs SET sources=$2,updated_at=now() WHERE task_id=$1", [job.task_id,JSON.stringify(sources)]);
        await client.query("UPDATE canvas.generation_tasks SET status='archiving' WHERE id=$1", [job.task_id]);
    });
    await pendingMedia(job,"sources").clear();
}

async function execute(job: Job, signal: AbortSignal) {
    if (job.status === "running") {
        let manifest;
        try { manifest = await pendingMedia(job,"sources").read(); }
        catch (error) {
            return release(job,"unknown",`${failureReason("读取暂存清单",error)}。请核对原件，系统不会重新生成。`);
        }
        if (!manifest) return release(job,"unknown",uncertain);
        await beginArchive(job, JSON.parse(manifest.toString()));
        return archive(job,signal);
    }
    if (job.status === "archiving") {
        await pendingMedia(job,"sources").clear();
        return archive(job,signal);
    }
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
            try { await preparePendingMedia(); }
            catch (error) { throw new ApiError(503,`${failureReason("检查原件暂存目录",error)}，未提交生成请求`); }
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
    // 在首次访问对象存储前保存整批内联结果，避免第一项超时导致后续项丢失。
    const stagingErrors: string[] = [];
    if (job.status === "running") {
        try { await pendingMedia(job,"sources").save(Buffer.from(JSON.stringify(sources))); }
        catch { console.error("归档来源清单暂存失败",job.task_id); }
    }
    for (const [ordinal, data] of originals.entries()) {
        if (!data) continue;
        try { await pendingMedia(job,ordinal).save(data); }
        catch (error) { stagingErrors[ordinal] = failureReason("加密暂存",error); }
    }
    await beginArchive(job,sources);
    await archive(job,signal,originals,stagingErrors);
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
                await release(job,"archive_failed",`${failureReason("准备归档",error)}。可补归档，不会重新生成。`,true);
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
