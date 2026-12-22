import { readFile } from "node:fs/promises";
import { db, transaction } from "./db.js";

try {
    const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
    await transaction(async client => { await client.query(schema); });
    console.log("画布账号数据库已初始化");
} finally {
    await db.end();
}
