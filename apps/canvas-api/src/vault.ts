import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const hex = readFileSync(process.env.CANVAS_MASTER_KEY_FILE!, "utf8").trim();
if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error("画布加密主密钥格式不正确");
const master = Buffer.from(hex, "hex");

export function seal(context: string, value: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", master, nonce);
    cipher.setAAD(Buffer.from(context));
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64");
}

export function unseal(context: string, encrypted: string) {
    const value = Buffer.from(encrypted, "base64");
    const cipher = createDecipheriv("aes-256-gcm", master, value.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(value.subarray(12, 28));
    return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString();
}
