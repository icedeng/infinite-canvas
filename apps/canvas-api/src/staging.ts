import { Router } from "express";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { StagingCheck } from "@infinite-canvas/shared/wayvia";
import { db, transaction } from "./db.js";
import { admin, ApiError, recheck } from "./session.js";
import { profile, storage } from "./storage.js";

export const staging = Router();
const uuid = z.string().uuid();
const columns = `c.id,c.asset_id AS "assetId",c.state,c.bytes,u.username,p.name AS profile,actor.username AS actor,
    c.created_at AS "createdAt",c.checked_at AS "checkedAt",c.reason
    FROM canvas.staging_checks c JOIN canvas.assets a ON a.id=c.asset_id
    JOIN canvas.users u ON u.id=a.user_id JOIN canvas.users actor ON actor.id=c.actor_id
    JOIN canvas.storage_profiles p ON p.id=a.profile_id`;

staging.get("/",async (req,res) => {
    await admin(req);
    const { before,count,assetId } = z.object({
        count:z.coerce.number().int().positive(),before:uuid.optional(),assetId:uuid.optional(),
    }).strict().parse(req.query);
    const { rows } = await db.query(`SELECT ${columns}
        WHERE ($1::uuid IS NULL OR (c.created_at,c.id)<(SELECT created_at,id FROM canvas.staging_checks WHERE id=$1))
        AND ($2::uuid IS NULL OR c.asset_id=$2) ORDER BY c.created_at DESC,c.id DESC LIMIT $3`,[before,assetId,count+1]);
    res.json({ items:rows.slice(0,count),next:rows.length>count ? rows[count-1].id : null });
});

type Candidate = { etag:string; bytes:string };
type Result = { state:StagingCheck["state"]; etag?:string; bytes?:number };

async function inspect(client:PoolClient,id:string,expected?:Candidate):Promise<Result> {
    // 只接受数据库内的上传标识。对象键从原配置和归属推导，不接受请求中的路径或前缀。
    const { rows:[row] } = await client.query(`SELECT user_id,profile_id,object_key,upload_expires_at,
        reserved_until>clock_timestamp() OR upload_expires_at>clock_timestamp() AS active
        FROM canvas.assets WHERE id=$1 FOR UPDATE`,[id]);
    if (!row) throw new ApiError(404,"上传记录不存在");
    if (row.object_key || !row.upload_expires_at) return { state:"protected" };
    if (row.active) return { state:"active" };
    if ((await client.query("SELECT 1 FROM canvas.asset_links WHERE asset_id=$1 AND user_id=$2 LIMIT 1",[id,row.user_id])).rowCount) {
        return { state:"protected" };
    }
    let deleting = false;
    try {
        const p = await profile(row.profile_id,client);
        const key = `${p.prefix}/staging/${row.user_id}/${id}`;
        const store = storage(p);
        try {
            const head = await store.head(key);
            if (!head.ETag || head.ContentLength===undefined) return { state:"protected" };
            if (!expected) return { state:"candidate",etag:head.ETag,bytes:head.ContentLength };
            if (head.ETag!==expected.etag || head.ContentLength!==Number(expected.bytes)) return { state:"changed" };
            deleting = true;
            await store.removeStaging(row.user_id,id,expected.etag);
            return { state:"removed" };
        } finally { store.close(); }
    } catch (error) {
        if (deleting) return { state:error instanceof Error && error.name==="PreconditionFailed" ? "changed" : "uncertain" };
        return { state:error instanceof Error && error.name==="NotFound" ? "absent" : "unavailable" };
    }
}

staging.post("/preview",async (req,res) => {
    const { assetId } = z.object({ assetId:uuid }).strict().parse(req.body);
    res.json(await transaction(async client => {
        const actor = await admin(req,client);
        const result = await inspect(client,assetId);
        const { rows:[check] } = await client.query(`INSERT INTO canvas.staging_checks(asset_id,actor_id,state,etag,bytes)
            VALUES ($1,$2,$3,$4,$5) RETURNING id`,[assetId,actor.id,result.state,result.etag,result.bytes]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_id,request_id)
            VALUES ($1,'staging.preview',$2,$3)`,[actor.id,check.id,res.locals.requestId]);
        return (await client.query(`SELECT ${columns} WHERE c.id=$1`,[check.id])).rows[0];
    }));
});

staging.post("/:id/remove",async (req,res) => {
    const id = uuid.parse(req.params.id);
    const { password,reason } = z.object({ password:z.string().min(1),reason:z.string().trim().min(1) }).strict().parse(req.body);
    await recheck(req,password);
    res.json(await transaction(async client => {
        const actor = await admin(req,client);
        const { rows:[check] } = await client.query(`SELECT asset_id,etag,bytes FROM canvas.staging_checks
            WHERE id=$1 AND actor_id=$2 AND state='candidate' FOR UPDATE`,[id,actor.id]);
        if (!check?.etag) throw new ApiError(409,"请先重新预演并核对暂存副本");
        const result = await inspect(client,check.asset_id,check);
        await client.query("UPDATE canvas.staging_checks SET state=$2,reason=$3,checked_at=now() WHERE id=$1",[id,result.state,reason]);
        await client.query(`INSERT INTO canvas.audit_logs(actor_id,action,resource_id,request_id)
            VALUES ($1,$2,$3,$4)`,[actor.id,result.state==="removed" ? "staging.removed" : "staging.stopped",id,res.locals.requestId]);
        return (await client.query(`SELECT ${columns} WHERE c.id=$1`,[id])).rows[0];
    }));
});
