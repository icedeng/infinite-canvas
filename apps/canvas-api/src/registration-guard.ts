import { isIP } from "node:net";
import type { Request, Response } from "express";
import ipaddr from "ipaddr.js";
import sharp from "sharp";
import svgCaptcha from "svg-captcha";
import { z } from "zod";
import { defaultRegistrationGuard, type RegistrationCaptcha } from "@infinite-canvas/shared/wayvia";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import { effectiveSecurity } from "./security.js";
import { ApiError, digest, token } from "./session.js";

function registrationSource(req: Request) {
    const peer = req.socket.remoteAddress;
    // 仅部署模板中的回环代理可提供客户端地址，开发直连忽略所有转发头。
    const address = config.CANVAS_REGISTRATION_PROXY === "caddy"
        ? peer === "127.0.0.1" && req.get("X-Canvas-Client-IP")
        : peer;
    if (!address || !isIP(address) || address.includes("%")) throw new ApiError(503, "无法确认注册来源，请联系管理员");
    return digest(ipaddr.process(address).toString());
}

// 计数独立提交，验证码错误、邀请码错误以及注册事务回滚均不能退回尝试次数。
async function reserve(req: Request, res: Response, kind: "images" | "attempts") {
    const source = registrationSource(req);
    const { lifetime, retry } = await transaction(async client => {
        const policy = await effectiveSecurity(client);
        if (policy.registration === "closed") throw new ApiError(403, "暂不开放自助注册");
        const limits = policy.registrationGuard ?? defaultRegistrationGuard;
        const identity = digest(`${kind}:${source}`);
        await client.query("DELETE FROM canvas.registration_attempts WHERE expires_at<=now()");
        const { rowCount } = await client.query(`INSERT INTO canvas.registration_attempts AS a(identity,attempts,expires_at)
            VALUES ($1,1,now()+make_interval(secs=>$2))
            ON CONFLICT (identity) DO UPDATE SET attempts=a.attempts+1 WHERE a.attempts<$3`,
        [identity, limits.window, limits[kind]]);
        if (rowCount) return { lifetime: limits.lifetime, retry: 0 };
        const { rows: [row] } = await client.query(`SELECT ceil(extract(epoch FROM expires_at-now()))::float8 AS retry
            FROM canvas.registration_attempts WHERE identity=$1`, [identity]);
        return { lifetime: limits.lifetime, retry: row.retry as number };
    });
    if (retry) {
        res.set("Retry-After", String(retry));
        throw new ApiError(429, `${kind === "images" ? "验证码获取" : "注册提交"}过于频繁，请在 ${retry} 秒后重试`);
    }
    return { source, lifetime };
}

export async function issueCaptcha(req: Request, res: Response) {
    const { source, lifetime } = await reserve(req, res, "images");
    const id = token();
    const { text, data } = svgCaptcha.create({ charPreset: "23456789ABCDEFGHJKMNPQRSTUVWXYZ", noise: 2 });
    const png = await sharp(Buffer.from(data)).flatten({ background: "white" }).png().toBuffer();
    await db.query("DELETE FROM canvas.registration_captchas WHERE expires_at<=now()");
    await db.query(`INSERT INTO canvas.registration_captchas(digest,source,answer,expires_at)
        VALUES ($1,$2,$3,now()+make_interval(secs=>$4))`, [digest(id), source, digest(`${id}:${text}`), lifetime]);
    res.json({ id, image: `data:image/png;base64,${png.toString("base64")}` } satisfies RegistrationCaptcha);
}

export async function verifyCaptcha(req: Request, res: Response) {
    const { source } = await reserve(req, res, "attempts");
    const { captchaId, captcha } = z.object({ captchaId: z.string(), captcha: z.string().catch("") }).parse(req.body);
    // 在注册事务外原子消费，答错、过期或后续业务失败也不能再次使用。
    const { rows: [row] } = await db.query(`DELETE FROM canvas.registration_captchas WHERE digest=$1 AND source=$2
        RETURNING expires_at>clock_timestamp() AND answer=$3 AS valid`,
    [digest(captchaId), source, digest(`${captchaId}:${captcha.trim().toUpperCase()}`)]);
    if (!row?.valid) throw new ApiError(400, "验证码错误或已过期，请输入新验证码");
}
