import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import { accountName, userAction, type AccountBatch, type AccountLink, type ManagedUser } from "@infinite-canvas/shared/wayvia";
import { config } from "./config.js";
import { effectiveSecurity } from "./security.js";
import { audit, db, transaction } from "./db.js";
import { admin, ApiError, digest, recheck, sessionId, token } from "./session.js";
import { notifySite } from "./site.js";

export const users = Router();
users.get("/", async (req, res) => {
    await admin(req);
    const { rows } = await db.query<ManagedUser>(`SELECT u.id, u.username, u.admin, u.duty, u.status, u.created_at AS "createdAt", u.last_login AS "lastLogin",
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

async function invite(client:PoolClient,actor:string,username:string,requestId:string) {
    const {rows:[user]} = await client.query(`INSERT INTO canvas.users (username,status) VALUES ($1,'pending')
        ON CONFLICT DO NOTHING RETURNING id`,[username]);
    if (!user) return;
    const link = await issue(client,user.id,"invite");
    await audit(client,actor,"create",user.id,requestId);
    return link;
}

users.post("/", async (req, res) => {
    const result = await transaction(async client => {
        const actor = await admin(req, client);
        const { username } = z.object({ username: accountName }).strict().parse(req.body);
        const link = await invite(client,actor.id,username,res.locals.requestId);
        if (!link) throw new ApiError(409, "该账号已存在，请从列表中查看账号状态");
        return link;
    });
    res.status(201).json(result);
});

const batchInput = z.object({
    action:z.enum(["invite","group"]),groupId:z.string().uuid().nullable(),
    names:z.array(z.string().trim().min(1).refine(name => !name.includes("\0"))).min(1),
}).strict();
const batchConfirm = batchInput.extend({
    version:z.number().int().positive(),password:z.string().min(1),reason:z.string().trim(),
});
async function batchPlan(client:PoolClient,input:z.infer<typeof batchInput>,apply:boolean) {
    const {action,groupId,names} = input;
    if (action==="invite" && groupId) throw new ApiError(400,"批量邀请只创建普通账号");
    const {rows:[{version}]} = await client.query(action==="group"
        ? `SELECT version FROM canvas.quota_policy FOR ${apply ? "UPDATE" : "SHARE"}`
        : "SELECT version FROM canvas.security_policy FOR SHARE");
    const group = groupId ? (await client.query("SELECT name FROM canvas.user_groups WHERE id=$1",[groupId])).rows[0]?.name : null;
    if (groupId && !group) throw new ApiError(409,"所选用户组已不存在");
    const {rows} = await client.query(`SELECT n.name,u.id,u.username,a.group_id,g.name AS previous,
        row_number() OVER (PARTITION BY lower(n.name) ORDER BY n.ord)>1 AS duplicate
        FROM unnest($1::text[]) WITH ORDINALITY AS n(name,ord)
        LEFT JOIN canvas.users u ON lower(u.username)=lower(n.name)
        LEFT JOIN canvas.quota_assignments a ON a.user_id=u.id
        LEFT JOIN canvas.user_groups g ON g.id=a.group_id ORDER BY n.ord`,[names]);
    const plan:AccountBatch = {action,groupId,group,version,rows:rows.map(row => ({
        username:row.username ?? row.name,previous:row.previous,
        skip:!accountName.safeParse(row.name).success ? "账号格式无效" : row.duplicate ? "重复输入"
            : action==="invite" ? row.id ? "账号已存在" : null
            : !row.id ? "账号不存在" : row.group_id===groupId ? "分组未变化" : null,
    }))};
    return {plan,rows};
}

users.post("/batch/preview",async (req,res) => {
    await admin(req);
    const input = batchInput.parse(req.body);
    const {plan} = await transaction(client => batchPlan(client,input,false));
    res.json(plan);
});

users.post("/batch",async (req,res) => {
    const user = await admin(req);
    const input = batchConfirm.parse(req.body);
    if (input.action==="group" && !input.reason) throw new ApiError(400,"请填写变更原因");
    await recheck(req,input.password);
    const requestId = res.locals.requestId;
    const result = await transaction(async client => {
        // 按相同顺序先锁定参与账号，再锁定配额版本，避免并发调整时互相等待。
        if (input.action==="group") await client.query(`SELECT id FROM canvas.users
            WHERE id=$1 OR lower(username) IN (SELECT lower(name) FROM unnest($2::text[]) AS n(name)) ORDER BY id FOR UPDATE`,
        [user.id,input.names]);
        const actor = await admin(req,client);
        const {plan,rows} = await batchPlan(client,input,true);
        if (input.version!==plan.version) throw new ApiError(409,"策略或分组已变化，请重新预览");
        if (plan.rows.some(item => item.skip)) throw new ApiError(409,"待处理账号已变化，请重新预览");
        if (plan.action==="invite") {
            for (const item of [...plan.rows].sort((a,b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()))) {
                item.link = await invite(client,actor.id,item.username,requestId);
                if (!item.link) throw new ApiError(409,"账号已被创建，请重新预览");
            }
        } else {
            const ids = rows.map(row => row.id);
            await client.query(`INSERT INTO canvas.quota_assignments(user_id,group_id)
                SELECT id,$2 FROM unnest($1::uuid[]) AS u(id)
                ON CONFLICT(user_id) DO UPDATE SET group_id=EXCLUDED.group_id`,[ids,input.groupId]);
            await client.query("UPDATE canvas.quota_policy SET version=version+1");
            const before = rows.map(row => ({id:row.id,groupId:row.group_id}));
            await client.query(`INSERT INTO canvas.quota_events(version,actor_id,target,before_value,after_value,reason)
                VALUES ($1,$2,'members',$3,$4,$5)`,[plan.version+1,actor.id,JSON.stringify(before),{ids,groupId:input.groupId},input.reason]);
            await client.query(`INSERT INTO canvas.audit_logs(actor_id,subject_id,action,resource_key,request_id)
                SELECT $1,id,'quota.members',$2,$3 FROM unnest($4::uuid[]) AS u(id)`,
            [actor.id,`quota/${plan.version+1}/members`,requestId,ids]);
        }
        return {...plan,requestId};
    });
    if (input.action==="group") notifySite();
    res.json(result);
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
        const { rows: [target] } = await client.query("SELECT username, status, admin, duty FROM canvas.users WHERE id = $1 FOR UPDATE", [id]);
        if (!target) throw new ApiError(404, "账号不存在");
        const allowed = target.status === "reviewing" ? ["approve", "reject"]
            : target.status === "rejected" ? ["invite"]
            : target.status === "pending" ? ["invite", "revoke"]
            : target.status === "disabled" ? ["enable"]
            : target.status === "active" ? ["reset", "revoke", "logout", "disable", ...(target.admin ? ["demote"] : ["promote","member","ops","reviewer"].filter(role => role!==target.duty))]
            : [];
        if (!allowed.includes(action)) throw new ApiError(409, "账号状态已变化，请刷新列表");
        let link: AccountLink | undefined;
        if (session) {
            const removed = await client.query(`DELETE FROM canvas.sessions
                WHERE user_id = $1 AND public_id = $2 AND expires_at > now() AND digest <> $3`, [id, session, sessionId(req)]);
            if (!removed.rowCount) throw new ApiError(409, "无法下线当前会话或会话已失效，请刷新");
            await client.query(`INSERT INTO canvas.audit_logs (actor_id, subject_id, action, resource_id, request_id)
                VALUES ($1,$2,'session.revoke',$3,$4)`, [actor.id, id, session, res.locals.requestId]);
            return;
        } else if (action === "approve" || action === "reject") {
            await client.query("UPDATE canvas.users SET status=$2 WHERE id=$1", [id, action === "approve" ? "active" : "rejected"]);
            if (action === "approve") await client.query("DELETE FROM canvas.login_attempts WHERE identity=$1", [digest(target.username.toLowerCase())]);
        } else if (action === "invite" || action === "reset") {
            if (target.status === "rejected") {
                await client.query("UPDATE canvas.users SET status='pending',password_hash=NULL WHERE id=$1", [id]);
            }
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
