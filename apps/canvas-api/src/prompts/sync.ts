import type { Request } from "express";
import type { SourceEntry } from "@infinite-canvas/shared/prompt-sources";
import { db, transaction } from "../db.js";
import { admin, ApiError } from "../session.js";
import { checkSite } from "../site.js";
import { readSource } from "./import.js";

const running = new Set<string>();
const shutdown = new AbortController();
export const logFields = `source_id AS "sourceId", total AS count, added, changed, error, at`;

async function replace(entry: SourceEntry, req?: Request) {
    const { source } = entry;
    let items: Awaited<ReturnType<typeof readSource>> = [];
    let error = "";
    try { items = await readSource(source, shutdown.signal); }
    catch (reason) { error = reason instanceof ApiError ? reason.message : "读取失败"; }
    shutdown.signal.throwIfAborted();
    try { return await publish(entry, items, error, req); }
    catch (reason) {
        if (error || reason instanceof ApiError) throw reason;
        return publish(entry, [], "入库失败，请检查数据格式和数据库权限", req);
    }
}

export async function publish({ source, version }: SourceEntry, items: Awaited<ReturnType<typeof readSource>>, error: string, req?: Request) {
    if (!error && !items.length) throw new ApiError(422, "不能发布空来源");
    return transaction(async client => {
        const actor = req ? await admin(req, client) : null;
        await checkSite(client, "write");
        const locked = await client.query("SELECT 1 FROM canvas.prompt_sources WHERE id=$1 AND version=$2 FOR UPDATE", [source.id, version]);
        if (!locked.rowCount) throw new ApiError(409, "配置已变更，请重新同步");
        let added = 0, changed = 0;
        if (!error) {
            const incoming = JSON.stringify(items);
            const { rows: [delta] } = await client.query(`SELECT count(*) FILTER (WHERE p.id IS NULL OR NOT p.active)::int AS added,
                count(*) FILTER (WHERE p.active AND p.item<>data)::int AS changed
                FROM jsonb_array_elements($2::jsonb) data LEFT JOIN canvas.prompts p ON p.source_id=$1 AND p.id=data->>'id'`, [source.id, incoming]);
            added = delta.added;
            changed = delta.changed;
            await client.query(`UPDATE canvas.prompts SET active=false WHERE source_id=$1 AND active AND NOT (id=ANY($2::text[]))`,
                [source.id, items.map(item => item.id)]);
            await client.query(`INSERT INTO canvas.prompts AS p(source_id,id,item,position)
                SELECT $1,data->>'id',data,n FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS incoming(data,n)
                ON CONFLICT (source_id,id) DO UPDATE SET item=excluded.item,position=excluded.position,active=true
                WHERE NOT p.active OR p.item<>excluded.item OR p.position<>excluded.position`, [source.id, incoming]);
        }
        await client.query(`UPDATE canvas.prompt_sources SET last_attempt=now(),last_error=$2,
            last_success=CASE WHEN $2='' THEN now() ELSE last_success END WHERE id=$1`, [source.id, error]);
        const { rows: [result] } = await client.query(`INSERT INTO canvas.prompt_sync_logs(source_id,actor_id,total,added,changed,error)
            VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${logFields}`, [source.id, actor?.id, items.length, added, changed, error]);
        return result;
    });
}

export async function syncSource(entry: SourceEntry, req?: Request) {
    const id = entry.source.id;
    if (running.has(id)) throw new ApiError(409, "该来源正在同步");
    running.add(id);
    try { return await replace(entry, req); }
    finally { running.delete(id); }
}

// 沿用工作台每分钟检查一次的调度周期，失败后从本次尝试时间计算下一周期。
export function startPromptSync() {
    const tick = async () => {
        try {
            const { rows } = await db.query<SourceEntry>(`SELECT source,version FROM canvas.prompt_sources
                WHERE source->>'enabled'='true' AND (source->>'interval')::int>0
                AND (last_attempt IS NULL OR last_attempt + make_interval(mins => (source->>'interval')::int) <= now())`);
            for (const entry of rows) {
                if (running.has(entry.source.id) || shutdown.signal.aborted) continue;
                void syncSource(entry).catch(() => console.error("提示词同步未提交", entry.source.id));
            }
        } catch { console.error("提示词来源调度查询失败"); }
    };
    void tick();
    const timer = setInterval(tick, 60_000);
    return () => { clearInterval(timer); shutdown.abort(); };
}
