import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { once } from "node:events";
import ipaddr from "ipaddr.js";
import { isPublicMediaUrl } from "@infinite-canvas/model-runtime/object-storage";
import type { ModelPolicy } from "@infinite-canvas/shared/wayvia";
import { db } from "./db.js";
import { ApiError } from "./session.js";

export type ModelGateway = { base: string; key: string; platform: boolean };

export function modelBase(value: string, platform = false) {
    const invalid = new ApiError(400, platform
        ? "平台渠道需使用 HTTP 或 HTTPS 网关地址，不能包含凭据、查询参数或片段"
        : "渠道需使用公网 HTTPS 地址，不能包含凭据、查询参数或非标准端口");
    if (!URL.canParse(value)) throw invalid;
    const url = new URL(value);
    if (url.protocol !== "https:" && !(platform && url.protocol === "http:")) throw invalid;
    if (url.username || url.password || url.search || url.hash || url.hostname.endsWith(".")) throw invalid;
    if (!platform && (url.port || !isPublicMediaUrl(value) || ipaddr.isValid(url.hostname)
        || !/^[a-z0-9.-]+$/.test(url.hostname))) throw invalid;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function isModelHost(host: string) {
    try {
        const base = `https://${host}`;
        return !host.includes("*") && modelBase(base, true) === base && new URL(base).hostname === host;
    } catch { return false; }
}

export async function readPolicy(client: Pick<typeof db, "query"> = db) {
    const { rows: [policy] } = await client.query<ModelPolicy>(`SELECT version, allow_hosts AS "allowHosts", deny_hosts AS "denyHosts",
        disabled_models AS "disabledModels", disabled_scripts AS "disabledScripts" FROM canvas.model_policy`);
    if (!policy) throw new ApiError(503, "模型访问策略未初始化");
    return policy;
}

export function checkPolicy(policy: ModelPolicy, base: string, model?: string, scriptId?: string) {
    const host = new URL(base).hostname;
    if (policy.denyHosts.includes(host) || (policy.allowHosts.length && !policy.allowHosts.includes(host))
        || (model && policy.disabledModels.includes(model)) || (scriptId && policy.disabledScripts.includes(scriptId))) {
        throw new ApiError(403, "该渠道、模型或调用方式已被管理员停用");
    }
}

export function operationSignal(seconds: number | undefined, disconnect: AbortSignal) {
    if (!seconds) throw new ApiError(503, "管理员尚未设置该模型操作的超时时间");
    return AbortSignal.any([disconnect, AbortSignal.timeout(seconds * 1000)]);
}

// 平台网关由管理员指定。个人渠道和外部结果只连接已校验的公网地址，所有请求均不跟随跳转。
export async function upstream(url: URL, gateway: ModelGateway | null, signal: AbortSignal, body?: object, gemini = false) {
    if (!gateway) {
        if (body || url.username || url.password || url.hash) throw new ApiError(400, "结果地址无效");
        checkPolicy(await readPolicy(), modelBase(url.origin));
    } else {
        // 仅管理员配置的网关可连接内网，不能将权限或密钥转交给上游返回的地址。
        if (url.origin !== new URL(gateway.base).origin) throw new ApiError(403, "请求地址与渠道不匹配");
        modelBase(url.href, gateway.platform);
    }
    signal.throwIfAborted();
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let hostname = host;
    if (!gateway?.platform) {
        const addresses = await Promise.race([
            lookup(host, { all: true }),
            once(signal, "abort").then(() => { throw signal.reason; }),
        ]);
        if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast")) {
            throw new ApiError(403, "模型服务地址不在允许的公网范围内");
        }
        hostname = addresses[0].address;
    }
    signal.throwIfAborted();
    const form = body instanceof FormData ? new Response(body) : null;
    const data = form ? Buffer.from(await form.arrayBuffer()) : body ? JSON.stringify(body) : undefined;
    const request = url.protocol === "http:" ? httpRequest : httpsRequest;
    const req = request({
        hostname, port: url.port || undefined, agent: false, signal,
        ...(url.protocol === "https:" && !ipaddr.isValid(host) ? { servername: host } : {}),
        path: url.pathname + url.search, method: body ? "POST" : "GET",
        headers: {
            Host: url.host, "Content-Type": form?.headers.get("content-type") ?? "application/json",
            ...(!gateway ? {} : gemini ? { "x-goog-api-key": gateway.key } : { Authorization: `Bearer ${gateway.key}` }),
        },
    });
    const response = once(req, "response");
    req.on("error", () => { /* 响应头到达后的中断由响应流处理。 */ });
    req.end(data);
    const [result] = await response as [IncomingMessage];
    const status = result.statusCode ?? 0;
    if (status < 200 || status >= 300) {
        result.destroy();
        if (status === 401 || status === 403) throw new ApiError(422, "上游鉴权失败，请检查分组密钥及权限");
        if (status === 429) throw new ApiError(429, "上游限流或额度不足");
        throw new ApiError(502, `模型服务请求失败（HTTP ${status}）`);
    }
    return result;
}
