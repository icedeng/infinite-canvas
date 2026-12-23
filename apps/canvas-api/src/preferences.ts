import { Router } from "express";
import { z } from "zod";
import { cloudPreferences } from "@infinite-canvas/shared/wayvia";
import { account } from "./session.js";
import { checkSite } from "./site.js";
import { db, transaction } from "./db.js";

export const preferences = Router();
preferences.get("/", async (req, res) => {
    const user = await account(req);
    const { rows } = await db.query("SELECT settings FROM canvas.preferences WHERE user_id=$1", [user.id]);
    res.json(rows[0]?.settings ?? {});
});
preferences.post("/", async (req, res) => {
    const patch = z.union([
        z.object({ appearance: cloudPreferences.shape.appearance.unwrap() }).strict(),
        z.object({ generation: cloudPreferences.shape.generation.unwrap().strict() }).strict(),
        z.object({ prompts: cloudPreferences.shape.prompts.unwrap() }).strict(),
    ]).parse(req.body);
    await transaction(async client => {
        const user = await account(req, client);
        await checkSite(client, "write");
        await client.query(`INSERT INTO canvas.preferences AS old (user_id, settings) VALUES ($1,$2)
            ON CONFLICT (user_id) DO UPDATE SET settings=old.settings || excluded.settings`, [user.id, patch]);
    });
    res.sendStatus(204);
});
