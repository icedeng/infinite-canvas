import { Router, type Response } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { siteSettings, type GenerationKind, type SiteSettings, type SiteStatus } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { account, admin, ApiError, recheck } from "./session.js";

export const site = Router();
const listeners = new Set<Response>();
async function read(client?: PoolClient, update = false) {
    if (client) await client.query(`SELECT version FROM canvas.site_current FOR ${update ? "UPDATE" : "SHARE"}`);
    const { rows: [row] } = await (client ?? db).query<{version:number;settings:SiteSettings}>("SELECT version,settings FROM canvas.site");
    return row;
}

export async function checkSite(client: PoolClient, action: "write" | "upload" | GenerationKind) {
    const { settings } = await read(client);
    if (settings.mode === "readonly") throw new ApiError(503,"只读维护中，请保留当前页面，恢复后重试保存");
    if (action === "write") return;
    if (action === "upload") {
        if (!settings.uploads) throw new ApiError(403,"管理员已暂停新上传");
        return;
    }
    if (settings.mode !== "normal") throw new ApiError(503,"站点已暂停新生成任务");
    if (settings.disabled.includes(action)) throw new ApiError(403,"管理员已暂停此类生成");
}

site.get("/site",async (req,res) => {
    const { settings } = await read();
    const { starts,ends,audience,...publicFields } = settings;
    const now = Date.now();
    const start = starts ? Date.parse(starts) : null;
    const end = ends ? Date.parse(ends) : null;
    const active = (start === null || now >= start) && (end === null || now < end);
    const visible = active && (audience === "all" || !!await account(req).catch(error => {
        if (!(error instanceof ApiError && error.status === 401)) throw error;
    }));
    const status: SiteStatus = { ...publicFields, announcement: visible ? settings.announcement : "" };
    res.json(status);
});

// 仅发送失效通知。每个页面重新获取当前会话可见的公告，不在长连接上推送私有数据。
site.get("/site/events", async (req,res) => {
    await account(req);
    res.set({ "Content-Type":"text/event-stream", "X-Accel-Buffering":"no" });
    res.write("data: refresh\n\n");
    listeners.add(res);
    res.on("close",() => listeners.delete(res));
});

let timer: NodeJS.Timeout | undefined;
export function notifySite() {
    for (const res of listeners) res.write("data: refresh\n\n");
}
function publish(settings: SiteSettings) {
    clearTimeout(timer);
    notifySite();
    const now = Date.now();
    const next = [settings.starts,settings.ends].map(value => value && Date.parse(value)).find(time => time && time > now);
    // Node 的 setTimeout 只支持有符号 32 位毫秒值，远期公告分段等待。
    if (next) timer = setTimeout(() => publish(settings),Math.min(next-now,2 ** 31 - 1)).unref();
}
export async function startSite() {
    publish((await read()).settings);
    return () => {
        clearTimeout(timer);
        for (const res of listeners) res.end();
    };
}

site.get("/admin/site",async (req,res) => {
    await admin(req);
    const { rows } = await db.query(`SELECT v.version,v.settings,v.updated_at AS "updatedAt",u.username AS actor
        FROM canvas.site_versions v LEFT JOIN canvas.users u ON v.actor_id=u.id ORDER BY version DESC`);
    res.json(rows);
});
site.post("/admin/site",async (req,res) => {
    const { version,settings,password } = z.object({
        version: z.number().int(), settings: siteSettings, password: z.string().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    await transaction(async client => {
        const actor = await admin(req,client);
        const old = await read(client,true);
        if (old.version !== version) throw new ApiError(409,"站点已更新，请刷新后重新确认");
        if (settings.mode === "readonly" && !["prepare","readonly"].includes(old.settings.mode)) {
            throw new ApiError(409,"请先发布维护预告，提醒用户保存后再切换只读");
        }
        await client.query("INSERT INTO canvas.site_versions(version,settings,actor_id) VALUES ($1,$2,$3)",[version+1,settings,actor.id]);
        await client.query("UPDATE canvas.site_current SET version=$1",[version+1]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,$2,$3,$4)`,[actor.id,`site.${settings.mode}`,`site/${version+1}`,res.locals.requestId]);
    });
    publish(settings);
    res.sendStatus(204);
});
