import { Pool, type PoolClient } from "pg";
import { z } from "zod";

const connectionString = z.string().min(1).parse(process.env.CANVAS_DATABASE_URL);
export const db = new Pool({ connectionString });
db.on("error", () => console.error("画布数据库连接中断"));

export async function transaction<T>(run: (client: PoolClient) => Promise<T>) {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        const result = await run(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function audit(client: PoolClient, actor: string | null, action: string, subject: string, requestId: string) {
    await client.query(`INSERT INTO canvas.audit_logs (actor_id, action, subject_id, request_id)
        VALUES ($1, $2, $3, $4)`, [actor, action, subject, requestId]);
}
