import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { securitySettings,type SecuritySettings } from "@infinite-canvas/shared/wayvia";
import { config } from "./config.js";
import { db,transaction } from "./db.js";
import { admin,ApiError,recheck } from "./session.js";

export const security = Router();
const defaults = { invite:config.CANVAS_INVITE_SECONDS,reset:config.CANVAS_RESET_SECONDS,session:config.CANVAS_SESSION_SECONDS };

export async function effectiveSecurity(client:PoolClient) {
    const { rows:[row] } = await client.query<{settings:SecuritySettings}>("SELECT settings FROM canvas.security_policy FOR SHARE");
    return { ...defaults,...row.settings };
}

security.get("/",async (req,res) => {
    await admin(req);
    const { rows:[row] } = await db.query(`SELECT version,settings,
        (SELECT count(*)::int FROM canvas.sessions WHERE expires_at>now()) AS sessions,
        (SELECT count(*)::int FROM canvas.invitations WHERE expires_at>now() AND used_at IS NULL AND revoked_at IS NULL) AS invitations
        FROM canvas.security_policy`);
    res.json({ ...row,defaults });
});

security.post("/",async (req,res) => {
    const { version,settings,password } = z.object({
        version:z.number().int(),settings:securitySettings,password:z.string().min(1),
    }).strict().parse(req.body);
    await recheck(req,password);
    await transaction(async client => {
        const user = await admin(req,client);
        const saved = await client.query(`UPDATE canvas.security_policy SET version=version+1,settings=$1 WHERE version=$2`,[settings,version]);
        if (!saved.rowCount) throw new ApiError(409,"安全策略已变更，请刷新后重新确认");
        await client.query("DELETE FROM canvas.login_attempts");
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_key,request_id)
            VALUES ($1,'security.update',$2,$3)`,[user.id,`security/${version+1}`,res.locals.requestId]);
    });
    res.sendStatus(204);
});

// 校验密码前预占一次尝试。不同大小写、未知账号和并发登录走同一流程，不保存输入的账号明文。
export async function reserveAttempt(identity:string, requestId:string) {
    const allowed = await transaction(async client => {
        const { protection } = await effectiveSecurity(client);
        if (!protection) return true;
        await client.query("DELETE FROM canvas.login_attempts WHERE expires_at<=now()");
        const result = await client.query(`INSERT INTO canvas.login_attempts AS a(identity,attempts,expires_at)
            VALUES ($1,1,now()+make_interval(secs=>$2))
            ON CONFLICT (identity) DO UPDATE SET attempts=a.attempts+1 WHERE a.attempts<$3 RETURNING attempts`,
        [identity,protection.window,protection.attempts]);
        if (result.rowCount) return true;
        await client.query("INSERT INTO canvas.audit_logs(action,request_id) VALUES ('login.limited',$1)",[requestId]);
        return false;
    });
    if (!allowed) throw new ApiError(429,"该账号的登录尝试次数已达上限，请稍后再试");
}
