import { externalPresets, platformPresets } from "@infinite-canvas/shared/prompt-sources";
import { readFile } from "node:fs/promises";
import { db, transaction } from "./db.js";

try {
    const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
    await transaction(async client => {
        await client.query(schema);
        for (const source of [...platformPresets, ...externalPresets]) {
            await client.query("INSERT INTO canvas.prompt_sources(id,source) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [source.id, source]);
        }
    });
    console.log("画布账号数据库已初始化");
} finally {
    await db.end();
}
