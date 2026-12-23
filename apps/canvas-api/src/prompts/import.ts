import { sourceData } from "./adapters.js";
import { ZodError } from "zod";
import { get } from "node:https";
import { text } from "node:stream/consumers";
import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { parseJsonSource } from "@infinite-canvas/shared/prompt-data";
import type { PlatformSource } from "@infinite-canvas/shared/prompt-sources";
import { publicLookup } from "../public-lookup.js";
import { modelBase } from "../upstream.js";
import { ApiError } from "../session.js";

export async function download(url: URL, signal: AbortSignal) {
    modelBase(url.origin);
    if (url.username || url.password || url.hash) throw new ApiError(400, "来源地址无效");
    const req = get(url, { lookup: publicLookup, agent: false, signal, headers: { "User-Agent": "Wayvia-Prompts" } });
    req.on("error", () => { /* 请求中断由等待响应或读取响应流的一方处理 */ });
    const [result] = await once(req, "response") as [IncomingMessage];
    if (result.statusCode !== 200) {
        result.destroy();
        throw new ApiError(502, `来源返回 HTTP ${result.statusCode}，请检查公开数据地址`);
    }
    return text(result);
}

function publicLink(value?: string) {
    if (!value || !URL.canParse(value)) return "";
    const url = new URL(value);
    if (url.username || url.password) return "";
    try { modelBase(url.origin); return url.href; } catch { return ""; }
}

export async function readSource(source: PlatformSource, signal: AbortSignal, preview = false) {
    try {
        const data = await sourceData(source, signal, download, preview);
        if (!Array.isArray(data)) throw new ApiError(422, "标准来源必须返回 JSON 数组");
        const items = parseJsonSource(data, source);
        if (!items.length) throw new ApiError(422, "没有可用提示词，请检查数据格式和标题、正文");
        return items.map(item => ({ ...item, type: source.kind, coverUrl: publicLink(item.coverUrl),
            referenceImageUrls: item.referenceImageUrls.map(publicLink).filter(Boolean), sourceUrl: publicLink(item.sourceUrl) }));
    } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error instanceof Error && error.message === "服务地址需解析至公网") throw new ApiError(422, "来源域名解析到非公网地址，请检查服务器 DNS 配置");
        if (error instanceof ZodError) throw new ApiError(422, "数据结构与所选解析方式不匹配");
        if (error instanceof SyntaxError) throw new ApiError(422, "来源未返回有效 JSON");
        throw new ApiError(502, "无法读取来源，请检查公网连接与解析格式");
    }
}
