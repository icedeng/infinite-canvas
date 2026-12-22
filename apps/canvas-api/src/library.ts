import { Router } from "express";
import { applyAssetEdits, assetLibraryEditsSchema, assetResources } from "@infinite-canvas/shared/sync-records";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import { db, transaction } from "./db.js";
import { account, ApiError } from "./session.js";
import { checkSite } from "./site.js";

export const library = Router();

library.get("/", async (req, res) => {
    const user = await account(req);
    const { rows } = await db.query("SELECT document FROM canvas.libraries WHERE user_id = $1", [user.id]);
    res.json(rows[0]?.document ?? null);
});

library.post("/", async (req, res) => {
    const edits = assetLibraryEditsSchema.parse(req.body);
    await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client,"write");
        const { rows } = await client.query("SELECT document FROM canvas.libraries WHERE user_id = $1 FOR UPDATE", [user.id]);
        const current = rows[0]?.document ?? null;
        let next;
        try { next = applyAssetEdits(current, edits); }
        catch (error) {
            if (error instanceof StorageError) throw new ApiError(409, "素材或文件夹已变化，请重新加载");
            throw error;
        }
        const keys = new Map<string, { collection: string; key: string }>();
        for (const asset of next.state.assets) {
            if (asset.kind === "text") continue;
            if (!asset.data.storageKey) throw new ApiError(422, "请先上传素材原件");
            for (const ref of assetResources(asset)) keys.set(JSON.stringify([ref.collection, ref.key]), ref);
        }
        const json = JSON.stringify(next);
        if (/"(?:blob:|data:(?:image|video|audio)\/)|X-Amz-Signature=|"(?:apiKey|secretAccessKey|authorization)"\s*:/i.test(json)) {
            throw new ApiError(400, "素材库不能保存临时媒体地址或凭据");
        }
        await client.query(`INSERT INTO canvas.libraries (user_id, document) VALUES ($1,$2)
            ON CONFLICT (user_id) DO UPDATE SET document = EXCLUDED.document, updated_at = now()`, [user.id, json]);
        await client.query("DELETE FROM canvas.library_assets WHERE user_id = $1", [user.id]);
        if (!keys.size) return;
        const refs = await client.query(`INSERT INTO canvas.library_assets (user_id, asset_id)
            SELECT a.user_id, a.id FROM canvas.assets a
            JOIN jsonb_to_recordset($2::jsonb) AS r(collection text, key text)
                ON a.collection = r.collection AND a.storage_key = r.key
            WHERE a.user_id = $1 AND a.object_key IS NOT NULL`, [user.id, JSON.stringify([...keys.values()])]);
        if (refs.rowCount !== keys.size) throw new ApiError(422, "素材库包含未归档或不可用的文件");
    });
    res.sendStatus(204);
});
