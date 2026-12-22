import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hash } from "@node-rs/argon2";
import { accountName } from "@infinite-canvas/shared/wayvia";
import { db,transaction,audit } from "./db.js";
import { digest } from "./session.js";

try {
    const username = accountName.parse(process.argv[2]);
    const file = process.env.CANVAS_ADMIN_PASSWORD_FILE;
    if (!file) throw new Error("请指定独立临时密码文件 CANVAS_ADMIN_PASSWORD_FILE");
    const password = (await readFile(file,"utf8")).replace(/\r?\n$/,"");
    if (!password.trim()) throw new Error("密码不能为空");
    const encoded = await hash(password);
    await transaction(async client => {
        const { rows:[actor] } = await client.query(`UPDATE canvas.users SET password_hash=$2
            WHERE username=$1 AND admin AND status='active' RETURNING id`,[username,encoded]);
        if (!actor) throw new Error("仅允许恢复已启用的管理员，请核对完整账号名");
        await client.query("DELETE FROM canvas.sessions WHERE user_id=$1",[actor.id]);
        await client.query("UPDATE canvas.invitations SET revoked_at=now() WHERE user_id=$1 AND used_at IS NULL AND revoked_at IS NULL",[actor.id]);
        await client.query("DELETE FROM canvas.login_attempts WHERE identity=$1",[digest(username.toLowerCase())]);
        await audit(client,null,"admin.recover",actor.id,randomUUID());
    });
    console.log("管理员密码已更新，原有会话及重置链接已撤销");
} finally { await db.end(); }
