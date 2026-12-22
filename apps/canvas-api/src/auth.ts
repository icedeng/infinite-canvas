import { hash, verify } from "@node-rs/argon2";
import { Router } from "express";
import { z } from "zod";
import { accountName } from "@infinite-canvas/shared/wayvia";
import { effectiveSecurity,reserveAttempt } from "./security.js";
import { audit, db, transaction } from "./db.js";
import { account, ApiError, digest, sessionId, setSession, token } from "./session.js";

export const auth = Router();
const password = z.string().refine(value => !!value.trim());
const anonymousHash = await hash(token());
const invalidLink = () => new ApiError(400, "链接已过期、已使用或已撤销，请联系管理员重新发送");

auth.get("/me", async (req, res) => { res.json(await account(req)); });

auth.post("/login", async (req, res) => {
    const input = z.object({ username: accountName, password }).strict().parse(req.body);
    const identity = digest(input.username.toLowerCase());
    await reserveAttempt(identity,res.locals.requestId);
    const { rows: [user] } = await db.query(`SELECT id, password_hash FROM canvas.users
        WHERE lower(username) = lower($1) AND status = 'active'`, [input.username]);
    const valid = await verify(user?.password_hash ?? anonymousHash, input.password);
    const denied = new ApiError(401, "账号或密码错误，或账号不可用");
    if (!user || !valid) {
        await db.query(`INSERT INTO canvas.audit_logs (action,subject_id,request_id) VALUES ('login.denied',$1,$2)`,[user?.id,res.locals.requestId]);
        throw denied;
    }
    const secret = token();
    const current = await transaction(async client => {
        // 校验密码期间可能发生停用或重置，写入会话前再次核对。
        const { rows } = await client.query(`UPDATE canvas.users SET last_login = now()
            WHERE id = $1 AND status = 'active' AND password_hash = $2 RETURNING id, username, admin, duty`, [user.id, user.password_hash]);
        if (!rows.length) throw denied;
        const { session } = await effectiveSecurity(client);
        await client.query("DELETE FROM canvas.login_attempts WHERE identity=$1",[identity]);
        await client.query("DELETE FROM canvas.sessions WHERE digest = $1 OR (user_id = $2 AND expires_at <= now())", [sessionId(req), user.id]);
        await client.query(`INSERT INTO canvas.sessions (digest, user_id, expires_at)
            VALUES ($1, $2, now() + make_interval(secs => $3))`, [digest(secret), user.id, session]);
        await audit(client, user.id, "login", user.id, res.locals.requestId);
        return { user:rows[0],session };
    });
    setSession(res, secret,current.session);
    res.json(current.user);
});

auth.post("/logout", async (req, res) => {
    if (req.get("X-Canvas-Account")) await account(req);
    await db.query("DELETE FROM canvas.sessions WHERE digest = $1", [sessionId(req)]);
    setSession(res);
    res.sendStatus(204);
});

auth.post("/activate", async (req, res) => {
    const input = z.object({ token: z.string().min(1), password }).strict().parse(req.body);
    const key = digest(input.token);
    const { rows: [link] } = await db.query(`SELECT user_id, purpose FROM canvas.invitations
        WHERE digest = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`, [key]);
    if (!link) throw invalidLink();
    const encoded = await hash(input.password);
    const user = await transaction(async client => {
        const { rows } = await client.query(`UPDATE canvas.users SET password_hash = $1, status = 'active'
            WHERE id = $2 AND status = $3 RETURNING username`, [encoded, link.user_id, link.purpose === "invite" ? "pending" : "active"]);
        if (!rows.length) throw invalidLink();
        const result = await client.query(`UPDATE canvas.invitations SET used_at = clock_timestamp()
            WHERE digest = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()`, [key]);
        if (!result.rowCount) throw invalidLink();
        await client.query("DELETE FROM canvas.sessions WHERE user_id = $1", [link.user_id]);
        await client.query("DELETE FROM canvas.login_attempts WHERE identity=$1",[digest(rows[0].username.toLowerCase())]);
        await audit(client, link.user_id, link.purpose === "invite" ? "activate" : "password-reset", link.user_id, res.locals.requestId);
        return rows[0];
    });
    res.json(user);
});
