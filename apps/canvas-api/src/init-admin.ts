import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hash } from "@node-rs/argon2";
import { accountName } from "@infinite-canvas/shared/wayvia";
import { audit, db, transaction } from "./db.js";

try {
    const name = accountName.parse(process.argv[2]);
    const file = process.env.CANVAS_ADMIN_PASSWORD_FILE;
    if (!file) throw new Error("请设置 CANVAS_ADMIN_PASSWORD_FILE 指向初始密码文件");
    const password = (await readFile(file, "utf8")).replace(/\r?\n$/, "");
    if (!password.trim()) throw new Error("初始密码不能为空");
    const encoded = await hash(password);
    await transaction(async client => {
        await client.query("LOCK TABLE canvas.users IN SHARE ROW EXCLUSIVE MODE");
        if ((await client.query("SELECT 1 FROM canvas.users WHERE admin")).rowCount) throw new Error("管理员已存在");
        const { rows } = await client.query(`INSERT INTO canvas.users (username, password_hash, admin, status)
            VALUES ($1, $2, true, 'active') RETURNING id`, [name, encoded]);
        await audit(client, null, "bootstrap", rows[0].id, randomUUID());
    });
    console.log("首个管理员已创建");
} finally {
    await db.end();
}
