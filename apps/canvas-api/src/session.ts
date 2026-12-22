import { createHash, randomBytes } from "node:crypto";
import { parse } from "cookie";
import { verify } from "@node-rs/argon2";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import type { WayviaAccount } from "@infinite-canvas/shared/wayvia";
import { config } from "./config.js";
import { db } from "./db.js";

export class ApiError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}
export const token = () => randomBytes(32).toString("base64url");
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const secure = config.CANVAS_ORIGIN.startsWith("https:");
const cookieName = secure ? "__Host-wayvia" : "wayvia-local";
const options = { httpOnly: true, secure, sameSite: "lax", path: "/" } as const;
export const sessionId = (req: Request) => digest(parse(req.headers.cookie ?? "")[cookieName] ?? "");
export function setSession(res: Response, value?: string, seconds = config.CANVAS_SESSION_SECONDS) {
    if (!value) res.clearCookie(cookieName, options);
    else res.cookie(cookieName, value, { ...options, maxAge: seconds * 1000 });
}

export async function account(req: Request, client?: PoolClient): Promise<WayviaAccount> {
    const { rows } = await (client ?? db).query<WayviaAccount>(`SELECT u.id, u.username, u.admin, u.duty
        FROM canvas.sessions s JOIN canvas.users u ON u.id = s.user_id
        WHERE s.digest = $1 AND s.expires_at > now() AND u.status = 'active'
        ${client ? 'FOR UPDATE OF u, s' : ''}`, [sessionId(req)]);
    const user = rows[0];
    if (!user) throw new ApiError(401, "请重新登录");
    const expected = req.get("X-Canvas-Account");
    if (expected !== undefined && expected !== user.id) throw new ApiError(401, "登录账号已切换，请使用原账号重新登录");
    return user;
}

export async function admin(req: Request, client?: PoolClient) {
    const user = await account(req, client);
    if (!user.admin) {
        if (!client) await db.query(`INSERT INTO canvas.audit_logs (actor_id,action,request_id) VALUES ($1,'admin.denied',$2)`,[user.id,req.res?.locals.requestId]);
        throw new ApiError(403, "需要管理员权限");
    }
    return user;
}

export async function recheck(req: Request, password: string) {
    const user = await admin(req);
    const { rows: [row] } = await db.query("SELECT password_hash FROM canvas.users WHERE id = $1", [user.id]);
    if (!await verify(row.password_hash, password)) {
        await db.query(`INSERT INTO canvas.audit_logs (actor_id,action,request_id) VALUES ($1,'recheck.denied',$2)`,[user.id,req.res?.locals.requestId]);
        throw new ApiError(403, "管理员密码验证失败");
    }
}
