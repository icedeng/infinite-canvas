import { lookup } from "node:dns/promises";
import { request } from "node:https";
import type { IncomingMessage } from "node:http";
import { once } from "node:events";
import ipaddr from "ipaddr.js";
import { isPublicMediaUrl } from "@infinite-canvas/model-runtime/object-storage";
import type { ModelPolicy } from "@infinite-canvas/shared/wayvia";
import { db } from "./db.js";
import { ApiError } from "./session.js";

export type ModelGateway = { base: string; key: string; platform: boolean };

const fakeIpRange = ipaddr.IPv4.parseCIDR("198.18.0.0/15");
function allowedAddress(address: string, platform: boolean) {
    const ip = ipaddr.process(address);
    const range = ip.range();
    return range === "unicast" || (platform && (range === "private" || range === "uniqueLocal"
        || (ip.kind() === "ipv4" && ip.match(fakeIpRange))));
}

export function modelBase(value: string, platform = false) {
    const invalid = new ApiError(400, platform
        ? "平台渠道需使用 HTTPS 网关地址，不能包含凭据、查询参数或片段"
        : "渠道需使用公网 HTTPS 地址，不能包含凭据、查询参数或非标准端口");
    if (!URL.canParse(value)) throw invalid;
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || host.endsWith(".")) throw invalid;
    if (!platform && (url.port || !isPublicMediaUrl(value))) throw invalid;
    if (ipaddr.isValid(host) ? !platform || !allowedAddress(host, platform) : !/^[a-z0-9.-]+$/.test(host)) throw invalid;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function isModelHost(host: string) {
    try {
        const base = `https://${host}`;
        return modelBase(base, true) === base && new URL(base).hostname === host;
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

// 固定实际连接的地址，同时保留原域名用于 TLS 证书校验。禁止继承代理或跟随跳转。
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
    const addresses = await Promise.race([
        lookup(host, { all: true }),
        once(signal, "abort").then(() => { throw signal.reason; }),
    ]);
    if (!addresses.length || addresses.some(({ address }) => !allowedAddress(address, gateway?.platform ?? false))) {
        throw new ApiError(403, gateway?.platform ? "平台网关解析到不可用的特殊地址，请检查 DNS" : "模型服务地址不在允许的公网范围内");
    }
    signal.throwIfAborted();
    const form = body instanceof FormData ? new Response(body) : null;
    const data = form ? Buffer.from(await form.arrayBuffer()) : body ? JSON.stringify(body) : undefined;
    const req = request({
        hostname: addresses[0].address, port: url.port || undefined, servername: ipaddr.isValid(host) ? undefined : host, agent: false, signal,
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
