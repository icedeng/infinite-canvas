import { hash, verify } from "@node-rs/argon2";
import { Router } from "express";
import { z } from "zod";
import { accountName } from "@infinite-canvas/shared/wayvia";
import { effectiveSecurity,reserveAttempt } from "./security.js";
import { audit, db, transaction } from "./db.js";
import { account, ApiError, digest, sessionId, setSession, token } from "./session.js";
import { checkSite } from "./site.js";
import { issueCaptcha, verifyCaptcha } from "./registration-guard.js";

export const auth = Router();
const password = z.string().refine(value => !!value.trim());
const anonymousHash = await hash(token());
const invalidLink = () => new ApiError(400, "链接已过期、已使用或已撤销，请联系管理员重新发送");

auth.get("/me", async (req, res) => { res.json(await account(req)); });
auth.post("/registration-captcha", issueCaptcha);

auth.post("/register", async (req, res) => {
    await verifyCaptcha(req, res);
    const input = z.object({
        mode: z.enum(["code", "approval", "mixed"]), username: accountName, password, code: z.string().trim().optional(),
        captchaId: z.string(), captcha: z.string(),
    }).strict().parse(req.body);
    if (input.mode === "code" && !input.code) throw new ApiError(400, "请输入邀请码");
    if (input.mode === "approval" && input.code) throw new ApiError(400, "当前仅接受审批注册");
    const key = input.code ? digest(input.code) : null;
    const changed = new ApiError(409, "注册方式已变更，请刷新页面后重试");
    const invalidCode = new ApiError(400, "邀请码无效、已撤销或次数已用完");
    // 先拒绝关闭注册和无效码，避免无效请求触发密码计算。提交时重新锁定策略并扣次。
    const { rows: [policy] } = await db.query(`SELECT settings->>'registration' AS mode,
        EXISTS (SELECT 1 FROM canvas.registration_codes WHERE digest=$1 AND revoked_at IS NULL AND used<max_uses) AS valid
        FROM canvas.security_policy`, [key]);
    if (policy.mode !== input.mode) throw changed;
    if (key && !policy.valid) throw invalidCode;
    const encoded = await hash(input.password);
    const status = key ? "active" : "reviewing";
    await transaction(async client => {
        await checkSite(client, "write");
        if ((await effectiveSecurity(client)).registration !== input.mode) throw changed;
        let codeId: string | undefined;
        if (key) {
            const { rows: [code] } = await client.query(`UPDATE canvas.registration_codes SET used=used+1
                WHERE digest=$1 AND revoked_at IS NULL AND used<max_uses RETURNING id`, [key]);
            if (!code) throw invalidCode;
            codeId = code.id;
        }
        const { rows: [user] } = await client.query(`INSERT INTO canvas.users (username,password_hash,status)
            VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`, [input.username, encoded, status]);
        if (!user) throw new ApiError(409, "该账号已被使用，请登录或更换账号");
        await client.query("DELETE FROM canvas.login_attempts WHERE identity=$1", [digest(input.username.toLowerCase())]);
        await client.query(`INSERT INTO canvas.audit_logs(action,subject_id,resource_id,request_id) VALUES ($1,$2,$3,$4)`,
            [key ? "register.code" : "register.apply", user.id, codeId, res.locals.requestId]);
    });
    res.status(201).json({ username: input.username, status });
});

auth.post("/login", async (req, res) => {
    const input = z.object({ username: accountName, password }).strict().parse(req.body);
    const identity = digest(input.username.toLowerCase());
    await reserveAttempt(identity,res.locals.requestId);
    const { rows: [user] } = await db.query(`SELECT id, password_hash, status FROM canvas.users
        WHERE lower(username) = lower($1) AND status IN ('active','reviewing','rejected')`, [input.username]);
    const valid = await verify(user?.password_hash ?? anonymousHash, input.password);
    const denied = new ApiError(401, "账号或密码错误，或账号不可用");
    if (!user || !valid || user.status !== "active") {
        await db.query(`INSERT INTO canvas.audit_logs (action,subject_id,request_id) VALUES ('login.denied',$1,$2)`,[user?.id,res.locals.requestId]);
        if (valid && user?.status === "reviewing") throw new ApiError(403, "注册申请待审批，请在管理员通过后登录");
        if (valid && user?.status === "rejected") throw new ApiError(403, "注册申请未通过，请联系管理员");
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
