import { createParser } from "eventsource-parser";
import { assertModelTaskTarget, modelAssetUrl, ModelExecutionError, type ModelAsset, type ModelStreamEvent, type ModelTask } from "@infinite-canvas/shared/model-http";
import type { ModelCall } from "@infinite-canvas/shared/model-execution";
import type { ModelAdapter, ModelRequestOptions } from "./types";

type Request = (path: string, body?: object, signal?: AbortSignal | null) => Promise<Response>;
type Snapshot = ModelTask & { pollSeconds: number; blocked: boolean; stage: string };

function imageKey(image: { storageKey?: string }) {
    if (!image.storageKey) throw new ModelExecutionError("MODEL_REFERENCE_MISSING");
    return image.storageKey;
}

function delay(seconds: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return new Promise<void>((resolve,reject) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort",abort);
            resolve();
        },seconds * 1000);
        function abort() { clearTimeout(timer); reject(signal?.reason); }
        signal?.addEventListener("abort",abort,{ once: true });
    });
}

export function createCloudModels(projectId: string, request: Request, revision: (groupId?: string) => number | undefined): ModelAdapter {
    function unknownSubmission(): never {
        throw new ModelExecutionError("MODEL_UNAVAILABLE", "提交结果未知，请在云端任务中核对，避免重复生成");
    }
    async function submit(path: string, body: { groupId?: string; [key: string]: unknown }, signal?: AbortSignal | null) {
        const { channelWrites } = await import("@workbench/stores/use-config-store");
        await channelWrites.flush();
        signal?.throwIfAborted();
        const current = revision(body.groupId);
        if (current === undefined) throw new ModelExecutionError("MODEL_CONFIG_MISSING", "模型已不可用，请刷新渠道后重新选择");
        const response = await request(path, { ...body, projectId: projectId || null, revision: current }, signal).catch(error => {
            signal?.throwIfAborted();
            if (path !== "/tasks") throw error;
            unknownSubmission();
        });
        if (!response.ok) {
            const result = await response.json().catch(() => null);
            if (path === "/tasks" && (response.status >= 500 || !result)) unknownSubmission();
            throw new ModelExecutionError("MODEL_FAILED", result?.error ?? `请求失败（HTTP ${response.status}）`);
        }
        return response;
    }
    async function read(id: string, signal?: AbortSignal, action?: "resume" | "cancel"): Promise<Snapshot> {
        const response = await request(`/tasks/${encodeURIComponent(id)}${action ? `/${action}` : ""}`,action ? {} : undefined,signal).catch(() => {
            signal?.throwIfAborted();
            throw new ModelExecutionError("MODEL_UNAVAILABLE", "暂时无法读取云端任务，请稍后重新打开");
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data) throw new ModelExecutionError(response.status === 404 ? "MODEL_TASK_MISSING" : "MODEL_UNAVAILABLE", data?.error ?? "无法读取云端任务，请稍后重新打开画布");
        return data;
    }
    const tasks: NonNullable<ModelAdapter["tasks"]> = {
        read,
        async wait(id,{ signal,target,resume,onTerminalFailure,onArchiveFailure } = {}) {
            let task = await read(id,signal);
            assertModelTaskTarget(task,id,target);
            // 尚未发给上游的排队任务可能产生费用，只能由用户从任务记录中明确恢复。
            if (resume && task.status === "paused" && task.stage !== "queued" && !task.blocked) task = await read(id,signal,"resume");
            for (;;) {
                assertModelTaskTarget(task,id,target);
                if (task.status === "completed") return task;
                if (task.status !== "running") {
                    if (resume && task.status === "paused" && task.stage === "archive_failed" && !task.blocked) onArchiveFailure?.(task);
                    if (task.status !== "paused") onTerminalFailure?.(task);
                    throw new ModelExecutionError(task.code ?? "MODEL_FAILED",task.message);
                }
                await delay(task.pollSeconds,signal);
                task = await read(id,signal);
            }
        },
        async cancel(id,target,signal) {
            const task = await read(id,signal);
            assertModelTaskTarget(task,id,target);
            if (task.status !== "running") return task;
            return read(id,signal,"cancel");
        },
    };
    async function enqueue(kind: string, { groupId,model,scriptId }: ModelCall, input: object, options?: ModelRequestOptions) {
        if (!options?.taskId || !options.target || (projectId ? options.target.page !== "canvas" : options.target.page !== kind)) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
        const { taskId,target,signal } = options;
        await options.beforeSubmit?.();
        signal?.throwIfAborted();
        // 提交已开始时保留回执，停止操作等到受理结果后再取消。
        const receipt = submit("/tasks",{ kind,groupId,model,scriptId,taskId,target,...input })
            .then(async response => {
                const task = await response.json().catch(unknownSubmission) as Snapshot;
                if (!task) unknownSubmission();
                assertModelTaskTarget(task,taskId,target);
                return task;
            }).catch(error => {
                if (error instanceof ModelExecutionError && error.code !== "MODEL_UNAVAILABLE") options.onTerminal?.();
                throw error;
            });
        options.onTaskSubmission?.(receipt);
        await receipt;
        signal?.throwIfAborted();
        return taskId;
    }
    return {
        tasks,
        async generateImages({ call,prompt,images,options: { size,count,quality,background } }, options) {
            const id = await enqueue("image",call,{ prompt, images: images.map(imageKey), options: { size,count,quality,background } },options);
            const task = await tasks.wait(id,{ ...options, onTerminalFailure: options?.onTerminal });
            return (task.result as ModelAsset[]).map(modelAssetUrl);
        },
        async generateAudio({ call,prompt,options: audio }, options) {
            const id = await enqueue("audio",call,{ prompt,options: audio },options);
            const task = await tasks.wait(id,{ ...options, onTerminalFailure: options?.onTerminal });
            return modelAssetUrl(task.result as ModelAsset);
        },
        async createVideoTask({ call,prompt,images,videos,audios,options: { size,seconds } }, options) {
            if (videos?.length || audios?.length || images.length > 1) throw new ModelExecutionError("SCRIPT_VIDEO_REFERENCES_UNSUPPORTED");
            return { id: await enqueue("video",call,{ prompt,images: images.map(imageKey),options: { size,seconds } },options) };
        },
        async queryVideoTask({ taskId }, options) {
            const task = await read(taskId,options?.signal);
            assertModelTaskTarget(task,taskId,options?.target);
            if (task.status === "running") return { status: "pending" };
            if (task.status === "completed" && task.action === "video") return { status: "completed", result: { url: modelAssetUrl(task.result as ModelAsset) } };
            return { status: "failed",error: task.message ?? "视频任务未完成" };
        },
        async generateText({ call, messages }, options) {
            const input = messages.map(({ role, content }) => ({
                role, content: typeof content === "string" ? content : content.map(part => {
                    if (part.type === "text") return part;
                    if (!part.image_url.storageKey) throw new ModelExecutionError("MODEL_REFERENCE_MISSING");
                    return { type: "image_url", storageKey: part.image_url.storageKey };
                }),
            }));
            await options.beforeSubmit?.();
            const response = await submit("/models/execute", {
                groupId: call.groupId, model: call.model, scriptId: call.scriptId, messages: input, reasoningEffort: call.reasoningEffort,
            }, options.signal);
            if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) throw new ModelExecutionError("MODEL_FAILED");
            let result: string | undefined;
            const parser = createParser({ onEvent(event) {
                const data = JSON.parse(event.data) as ModelStreamEvent<string>;
                if (data.type === "error") throw new ModelExecutionError("MODEL_FAILED", data.message);
                if (data.type === "text") options.onEvent(data);
                if (data.type === "result") result = data.result;
            } });
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    parser.feed(value);
                }
            } finally { reader.releaseLock(); }
            if (result === undefined) throw new ModelExecutionError("SCRIPT_TEXT_INCOMPLETE");
            return result;
        },
        async fetchText(config, protocol, _url, init) {
            if (protocol !== "responses" && protocol !== "chat-completions") throw new ModelExecutionError("MODEL_CONFIG_MISSING");
            return submit("/models/chat", {
                groupId: config.groupId, model: config.model,
                scriptId: protocol === "responses" ? "openai-text" : "openai-chat-text",
                body: JSON.parse(String(init?.body)),
            }, init?.signal);
        },
    };
}
