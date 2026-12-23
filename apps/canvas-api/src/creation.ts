import { Router } from "express";
import { z } from "zod";
import { generationRecordSchemas, generationResources } from "@infinite-canvas/shared/sync-records";
import { account, ApiError } from "./session.js";
import { db, transaction } from "./db.js";
import { checkSite } from "./site.js";

export const creation = Router();
const uuid = z.string().uuid();
const collection = z.enum(["image", "video", "audio", "agent"]);
const fields = { generationId: uuid, sessionId: z.string().optional(), error: z.string().optional() };
const records = {
    image: generationRecordSchemas.image.extend({ ...fields, kind: z.literal("image"),
        slots: z.array(z.object({ id: uuid, error: z.string().optional() })), tasks: z.array(z.object({ taskId: uuid })),
    }),
    video: generationRecordSchemas.video.extend({ ...fields, kind: z.literal("video"), taskId: uuid }),
    audio: generationRecordSchemas.audio.extend({ ...fields, kind: z.literal("audio"), taskId: uuid }),
};
const agent = z.object({
    id: uuid, title: z.string(), createdAt: z.number(), updatedAt: z.number(), contextTokens: z.number().optional(),
    items: z.array(z.object({ id: z.string(), role: z.string(), references: z.array(z.object({
        id: z.string(), name: z.string(), type: z.string(), storageKey: z.string().min(1),
    })).optional() }).passthrough()),
    messages: z.array(z.object({ role: z.string() }).passthrough()),
});

function prepare(kind: z.infer<typeof collection>, value: unknown) {
    if (kind === "agent") {
        const document = agent.parse(value);
        return { document, files: document.items.flatMap(item => (item.references ?? []).map(ref => ({ collection: "images", key: ref.storageKey }))) };
    }
    const document = records[kind].parse(value);
    const files = generationResources(kind, document);
    const outputs = document.kind === "image" ? document.images.length : Number(Boolean(document.kind === "audio" ? document.audio : document.video));
    if (files.length !== document.references.length + outputs) throw new ApiError(422, "请先归档创作素材");
    return { document, files };
}

creation.get("/:kind", async (req, res) => {
    const user = await account(req);
    const { id } = z.object({ id: uuid.optional() }).strict().parse(req.query);
    const { rows } = await db.query(`SELECT document FROM canvas.creation_records
        WHERE user_id=$1 AND kind=$2 AND ($3::uuid IS NULL OR id=$3) AND document IS NOT NULL`,
    [user.id, collection.parse(req.params.kind), id]);
    res.json(id ? rows[0]?.document ?? null : rows.map(row => row.document));
});

creation.post("/:kind/:id", async (req, res) => {
    const kind = collection.parse(req.params.kind);
    const id = uuid.parse(req.params.id);
    const body = z.union([z.object({ remove: z.literal(true) }).strict(), z.object({ value: z.unknown() }).strict()]).parse(req.body);
    await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client, "write");
        const params = [user.id, kind, id];
        if ("remove" in body) {
            // 留下标记，迟到的任务回执不能恢复用户已删除的对话。
            await client.query(`UPDATE canvas.creation_records SET document=NULL WHERE user_id=$1 AND kind=$2 AND id=$3`, params);
        } else {
            const { document, files } = prepare(kind, body.value);
            const json = JSON.stringify(document);
            if (document.id !== id || /"(?:blob:|data:(?:image|video|audio)\/)|X-Amz-Signature=|"(?:apiKey|secretAccessKey|authorization)"\s*:/i.test(json)) {
                throw new ApiError(400, "创作记录标识不符或包含临时地址、凭据");
            }
            const saved = await client.query(`INSERT INTO canvas.creation_records AS old (user_id,kind,id,document) VALUES ($1,$2,$3,$4)
                ON CONFLICT (user_id,kind,id) DO UPDATE SET document=excluded.document
                WHERE old.document IS NOT NULL AND old.document->>'generationId' IS NOT DISTINCT FROM excluded.document->>'generationId'`, [...params, json]);
            if (!saved.rowCount) throw new ApiError(409, "创作记录已删除或已变化");
            const keys = Array.from(new Map(files.map(file => [JSON.stringify(file), file])).values());
            await client.query("DELETE FROM canvas.creation_assets WHERE user_id=$1 AND kind=$2 AND id=$3", params);
            if (!keys.length) return;
            const linked = await client.query(`INSERT INTO canvas.creation_assets (user_id,kind,id,asset_id)
                SELECT a.user_id,$2,$3,a.id FROM canvas.assets a JOIN jsonb_to_recordset($4::jsonb) AS r(collection text,key text)
                ON a.collection=r.collection AND a.storage_key=r.key WHERE a.user_id=$1 AND a.object_key IS NOT NULL`, [...params, JSON.stringify(keys)]);
            if (linked.rowCount !== keys.length) throw new ApiError(422, "创作素材未归档或不可用");
            return;
        }
        await client.query("DELETE FROM canvas.creation_assets WHERE user_id=$1 AND kind=$2 AND id=$3", params);
    });
    res.sendStatus(204);
});
