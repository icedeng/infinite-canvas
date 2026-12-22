import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { accountName, userAction, type AccountLink, type ManagedUser } from "@infinite-canvas/shared/wayvia";
import { config } from "./config.js";
import { effectiveSecurity } from "./security.js";
import { audit, db, transaction } from "./db.js";
import { admin, ApiError, digest, recheck, sessionId, token } from "./session.js";

export const users = Router();
users.get("/", async (req, res) => {
    await admin(req);
    const { rows } = await db.query<ManagedUser>(`SELECT u.id, u.username, u.admin, u.duty, u.status, u.last_login AS "lastLogin",
        (SELECT count(*)::int FROM canvas.sessions s WHERE s.user_id = u.id AND s.expires_at > now()) AS sessions,
        i.expires_at AS "linkExpires"
        FROM canvas.users u LEFT JOIN canvas.invitations i ON i.user_id = u.id AND i.revoked_at IS NULL AND i.used_at IS NULL
        ORDER BY u.created_at DESC`);
    res.json(rows);
});

async function revoke(client: PoolClient, id: string) {
    await client.query(`UPDATE canvas.invitations SET revoked_at = now()
        WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`, [id]);
}

async function issue(client: PoolClient, id: string, purpose: "invite" | "reset"): Promise<AccountLink> {
    const value = token();
    const lifetime = (await effectiveSecurity(client))[purpose];
    await revoke(client, id);
    const { rows } = await client.query(`INSERT INTO canvas.invitations (digest, user_id, purpose, expires_at)
        VALUES ($1, $2, $3, now() + make_interval(secs => $4)) RETURNING expires_at`, [digest(value), id, purpose, lifetime]);
    return { url: `${config.CANVAS_ORIGIN}/activate#${value}`, expires: rows[0].expires_at.toISOString() };
}

users.post("/", async (req, res) => {
    const result = await transaction(async client => {
        const actor = await admin(req, client);
        const { username } = z.object({ username: accountName }).strict().parse(req.body);
        const { rows } = await client.query(`INSERT INTO canvas.users (username, status) VALUES ($1, 'pending')
            ON CONFLICT DO NOTHING RETURNING id`, [username]);
        if (!rows.length) throw new ApiError(409, "该账号已存在，请从列表中重新邀请");
        const link = await issue(client, rows[0].id, "invite");
        await audit(client, actor.id, "create", rows[0].id, res.locals.requestId);
        return link;
    });
    res.status(201).json(result);
});

users.post("/:id/actions", async (req, res) => {
    const user = await admin(req);
    const id = z.string().uuid().parse(req.params.id);
    const { action, password, session } = z.object({
        action: userAction, password: z.string().min(1), session: z.string().uuid().optional(),
    }).strict().parse(req.body);
    if (session && action !== "logout") throw new ApiError(400, "仅下线操作可指定会话");
    if (!session && id === user.id) throw new ApiError(409, "请由另一名管理员处理当前登录账号");
    await recheck(req,password);
    const result = await transaction(async client => {
        // 管理员互相撤权时串行校验，始终保留有效的操作人。
        await client.query("LOCK TABLE canvas.users IN SHARE ROW EXCLUSIVE MODE");
        const actor = await admin(req, client);
        if (actor.id !== user.id) throw new ApiError(401, "请重新登录");
        const { rows: [target] } = await client.query("SELECT status, admin, duty FROM canvas.users WHERE id = $1 FOR UPDATE", [id]);
        if (!target) throw new ApiError(404, "账号不存在");
        const allowed = target.status === "pending" ? ["invite", "revoke"] : target.status === "disabled" ? ["enable"]
            : ["reset", "revoke", "logout", "disable", ...(target.admin ? ["demote"] : ["promote","member","ops","reviewer"].filter(role => role!==target.duty))];
        if (!allowed.includes(action)) throw new ApiError(409, "账号状态已变化，请刷新列表");
        let link: AccountLink | undefined;
        if (session) {
            const removed = await client.query(`DELETE FROM canvas.sessions
                WHERE user_id = $1 AND public_id = $2 AND expires_at > now() AND digest <> $3`, [id, session, sessionId(req)]);
            if (!removed.rowCount) throw new ApiError(409, "无法下线当前会话或会话已失效，请刷新");
            await client.query(`INSERT INTO canvas.audit_logs (actor_id, subject_id, action, resource_id, request_id)
                VALUES ($1,$2,'session.revoke',$3,$4)`, [actor.id, id, session, res.locals.requestId]);
            return;
        } else if (action === "invite" || action === "reset") {
            link = await issue(client, id, action);
        } else {
            if (action !== "logout") await revoke(client, id);
            if (action === "enable" || action === "disable") {
                await client.query("UPDATE canvas.users SET status = $2,duty_version=gen_random_uuid() WHERE id = $1", [id, action === "enable" ? "active" : "disabled"]);
                if (action === "disable") {
                    await client.query(`WITH stopped AS (
                        UPDATE canvas.media_jobs j SET suspended=true,lease=NULL,lease_until=NULL,updated_at=now()
                        FROM canvas.generation_tasks t WHERE j.user_id=$1 AND j.task_id=t.id AND t.status='queued'
                        RETURNING j.task_id
                    ) UPDATE canvas.generation_tasks SET problem='账号曾被禁用，请确认后继续排队'
                        WHERE id IN (SELECT task_id FROM stopped) AND status='queued'`, [id]);
                }
            } else if (action === "promote" || action === "demote") {
                await client.query("UPDATE canvas.users SET admin=$2,duty='member',duty_version=gen_random_uuid() WHERE id=$1", [id, action === "promote"]);
            } else if (action==="member" || action==="ops" || action==="reviewer") {
                await client.query("UPDATE canvas.users SET duty=$2,duty_version=gen_random_uuid() WHERE id=$1",[id,action]);
            }
            if (action !== "revoke") await client.query("DELETE FROM canvas.sessions WHERE user_id = $1", [id]);
        }
        await audit(client, actor.id, action, id, res.locals.requestId);
        return link;
    });
    if (result) res.json(result);
    else res.sendStatus(204);
});

users.get("/:id/sessions", async (req, res) => {
    await admin(req);
    const id = z.string().uuid().parse(req.params.id);
    const { rows } = await db.query(`SELECT public_id AS id, created_at AS "createdAt", expires_at AS "expiresAt",
        digest = $2 AS current FROM canvas.sessions WHERE user_id = $1 AND expires_at > now()
        ORDER BY created_at DESC`, [id, sessionId(req)]);
    res.json(rows);
});
