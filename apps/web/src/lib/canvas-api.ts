export class CanvasApiError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}

let accountId: string | undefined;
export function bindAccount(id: string) {
    accountId = id;
}

export async function canvasRequest(path: string, body?: object, signal?: AbortSignal | null) {
    return fetch(`/api/canvas${path}`, {
        method: body ? "POST" : "GET",
        headers: {
            ...(body && { "Content-Type": "application/json" }),
            ...(accountId && { "X-Canvas-Account": accountId }),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal,
    });
}

export async function canvasApi<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const response = await canvasRequest(path, body, signal);
    if (response.status === 204) return undefined as T;
    if (!response.headers.get("content-type")?.includes("application/json")) {
        throw new CanvasApiError(response.status, "画布服务暂不可用，请检查 API 连接");
    }
    const data = await response.json();
    if (!response.ok) throw new CanvasApiError(response.status, data.error ?? "请求失败，请稍后再试");
    return data;
}

export function errorMessage(error: unknown) {
    return error instanceof CanvasApiError ? error.message : "无法连接到画布服务，请检查网络后重试";
}
