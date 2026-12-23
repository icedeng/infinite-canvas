import type { StorageAdapter, StorageCollection, WorkSyncRecord } from "@infinite-canvas/shared/storage";
import { assertArchiveInstall } from "@infinite-canvas/shared/work-archive";
import type { CloudPreferences, CloudProject } from "@infinite-canvas/shared/wayvia";
import { StorageError, storedChatSyncRecord, type ChatSyncRecord } from "@infinite-canvas/shared/storage-data";
import { assetLibraryKey } from "@infinite-canvas/shared/sync-records";
import { pluginSyncStorageKey, pluginSyncStoragePrefix } from "@infinite-canvas/shared/sync-data";
import { canvasApi, CanvasApiError, errorMessage } from "./canvas-api";
import { editorGeneration, pluginGeneration } from "./cloud-plugins";

const unavailable = async (): Promise<never> => { throw new StorageError("STORAGE_UNAVAILABLE"); };
const inactive: StorageCollection = {
    getItem: async () => null, iterate: async () => undefined,
    setItem: unavailable, removeItem: unavailable, clear: unavailable,
};
const direct = { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store" } as const;

function files(collection: "images" | "media" | "previews" | "plugin-files",owner?: string): StorageCollection {
    const binding = (key: string) => ({ collection,key: owner === undefined ? key : JSON.stringify([owner,key]) });
    return {
        ...inactive,
        async getItem<T>(key: string) {
            const file = await canvasApi<{ url: string; originalMime: string | null } | null>("/assets/resolve", binding(key));
            if (!file) return null;
            const response = await fetch(file.url, direct);
            if (!response.ok) throw new StorageError("STORAGE_UNAVAILABLE");
            const blob = await response.blob();
            return (file.originalMime === null ? blob : blob.slice(0,blob.size,file.originalMime)) as T;
        },
        async setItem<T>(key: string, value: T) {
            if (!(value instanceof Blob)) throw new StorageError("STORAGE_INVALID");
            const mime = owner !== undefined ? "application/octet-stream" : value.type.split(";")[0].toLowerCase().replace(/^audio\/x-wav$/, "audio/wav");
            const upload = await canvasApi<{ id: string; url: string }>("/assets/uploads", {
                binding: binding(key), mime, bytes: value.size, originalMime: owner !== undefined ? value.type : undefined,
            });
            try {
                const response = await fetch(upload.url, { ...direct, method: "PUT", headers: { "Content-Type": mime }, body: value });
                if (!response.ok) throw new StorageError("STORAGE_UNAVAILABLE");
                await canvasApi(`/assets/${upload.id}/complete`, {});
                return value;
            } catch (error) {
                await canvasApi(`/assets/${upload.id}/cancel`, {}).catch(() => undefined);
                throw error;
            }
        },
    };
}

function creationRecords(kind: "agent" | "image" | "audio" | "video"): StorageCollection {
    const path = `/creation/${kind}`;
    // Agent 流式消息可能连续更新，同一对话不能让较早的请求覆盖最终回复。
    const pending = new Map<string, Promise<void>>();
    function write(id: string, body: object) {
        const request = (pending.get(id) ?? Promise.resolve()).catch(() => undefined)
            .then(() => canvasApi<void>(`${path}/${encodeURIComponent(id)}`, body));
        pending.set(id, request);
        return request.finally(() => { if (pending.get(id) === request) pending.delete(id); });
    }
    return {
        ...inactive,
        getItem: <T>(id: string) => canvasApi<T | null>(`${path}?id=${encodeURIComponent(id)}`),
        async setItem(id, value) { await write(id, { value }); return value; },
        removeItem: id => write(id, { remove: true }),
        async iterate<T, R>(iterator: (value: T, key: string, index: number) => R) {
            const rows = await canvasApi<(T & { id: string })[]>(path);
            for (const [index, row] of rows.entries()) {
                const result = iterator(row, row.id, index + 1);
                if (result !== undefined) return result;
            }
        },
    };
}

export function cloudStorage(userId: string, initialProjectId: string, report: (message: string) => void, initial: CloudPreferences = {}): StorageAdapter {
    let pending: Promise<void> | undefined;
    const revisions = new Map<string, number>();
    const preferencesKey = (key: string) => `wayvia:view:${userId}:${key}`;
    const records = () => !initialProjectId ? Promise.resolve([]) : canvasApi<ChatSyncRecord[]>(`/chats?project=${encodeURIComponent(initialProjectId)}`);
    const works = () => canvasApi<WorkSyncRecord[]>("/works");
    return {
        kind: "cloud",
        accountPreferences: {
            accountId: userId, initial,
            get saving() { return !!pending; },
            save(patch) {
                const request = (pending ?? Promise.resolve()).catch(() => undefined).then(() => canvasApi<void>("/preferences", patch));
                pending = request;
                return request.finally(() => { if (pending === request) pending = undefined; });
            },
            async flush() { while (pending) await pending; },
        },
        projects: {
            ...inactive,
            initialProjectId,
            tombstones: async () => [],
            async deleteProject(key) {
                await canvasApi(`/projects/${encodeURIComponent(key)}/delete`, { revision: revisions.get(key) });
                revisions.delete(key);
                return { key, value: null, deletedAt: new Date().toISOString() };
            },
            library: {
                list(after, signal) {
                    const params = new URLSearchParams({ count: "24" });
                    if (after) params.set("after", after);
                    return canvasApi(`/projects?${params}`, undefined, signal);
                },
                rename: ({ id, revision }, title) => canvasApi(`/projects/${encodeURIComponent(id)}/rename`, { revision, title }),
                remove: items => canvasApi("/projects/batch/remove", { items: items.map(({ id, revision }) => ({ id, revision })) }),
                async export(ids, signal) {
                    const { exportBundle } = await import("./cloud-archive");
                    return exportBundle(userId, ids, "canvas", signal);
                },
            },
            async getItem<T>(key: string) {
                try {
                    const result = await canvasApi<CloudProject>(`/projects/${encodeURIComponent(key)}`);
                    revisions.set(key, result.revision);
                    report("");
                    return result.document as T;
                } catch (error) {
                    if (error instanceof CanvasApiError && error.status === 404) return null;
                    report(errorMessage(error));
                    throw error;
                }
            },
            async setItem<T>(key: string, document: T) {
                try {
                    const result = await canvasApi<{ revision: number }>(`/projects/${encodeURIComponent(key)}`, {
                        document, revision: revisions.get(key) ?? null,
                    });
                    revisions.set(key, result.revision);
                    report("");
                    return document;
                } catch (error) {
                    report(errorMessage(error));
                    throw error;
                }
            },
        },
        preferences: {
            ...inactive,
            async getItem<T>(key: string) { return JSON.parse(localStorage.getItem(preferencesKey(key)) ?? "null") as T | null; },
            async setItem(key, value) { localStorage.setItem(preferencesKey(key), JSON.stringify(value)); return value; },
            async removeItem(key) { localStorage.removeItem(preferencesKey(key)); },
        },
        images: files("images"), media: files("media"), previews: files("previews"),
        state: {
            ...inactive,
            async getItem<T>(key: string) {
                if (key !== assetLibraryKey) return null;
                const library = await canvasApi("/library");
                return library ? JSON.stringify(library) as T : null;
            },
        },
        agentRecords: creationRecords("agent"), imageRecords: creationRecords("image"),
        audioRecords: creationRecords("audio"), videoRecords: creationRecords("video"),
        chats: {
            ...inactive,
            syncRecords: records,
            async getItem<T>(id: string) { return ((await records()).find(item => item.id === id)?.thread ?? null) as T | null; },
            async iterate<T, R>(iterator: (value: T, key: string, index: number) => R) {
                let index = 0;
                for (const row of await records()) if (row.thread) {
                    const result = iterator(row.thread as T, row.id, ++index);
                    if (result !== undefined) return result;
                }
            },
            async setItem<T>(key: string, value: T) {
                const saved = await canvasApi<T>("/chats", { next: storedChatSyncRecord({ key, value }) });
                if (!saved) throw new StorageError("STORAGE_INVALID");
                return saved;
            },
            compareSync: (expected, next) => canvasApi<boolean>("/chats", { expected, next }),
            async deleteThread(id, projectId, updatedAt) { await canvasApi("/chats", { next: { id, projectId, updatedAt, thread: null } }); },
        },
        works: {
            ...inactive,
            editorGeneration,
            create: work => canvasApi<boolean>("/works",{ create:true,work,generation:pluginGeneration(work.owner) }),
            syncRecords: works,
            compareSync: (expected,next) => canvasApi<boolean>("/works",{
                expected,next,generation:expected ? pluginGeneration(next.work.owner) : undefined,
            }),
            async getItem<T>(key:string) {
                const entry = await canvasApi<WorkSyncRecord|null>(`/works?id=${encodeURIComponent(key)}`);
                return (entry?.work ?? null) as T|null;
            },
            async setItem<T>(key: string,work: T) {
                if ((work as {workId?: string})?.workId !== key) throw new StorageError("STORAGE_INVALID");
                const owner = (work as { owner:string }).owner;
                await canvasApi("/works",{ create:false,work,generation:pluginGeneration(owner) });
                return work;
            },
            async iterate<T,R>(fn: (value: T,key: string,index: number) => R) {
                let index = 0;
                for (const row of await works()) {
                    const result = fn(row.work as T,row.id,++index);
                    if (result !== undefined) return result;
                }
            },
        },
        editAssetLibrary: edits => canvasApi<void>("/library", edits),
        async installArchive(install,preferences) {
            assertArchiveInstall(install,preferences);
            for (const { resource,blob } of install.files) {
                const store = resource.collection === "plugin-files" ? this.pluginFiles(resource.owner) : this[resource.collection];
                await store.setItem(resource.key,blob);
            }
            const { target } = install;
            if (target.kind === "work") {
                if (!await this.works.compareSync(null,{ id: target.work.workId,work: target.work,updatedAt: new Date().toISOString() })) {
                    throw new StorageError("STORAGE_FILE_EXISTS");
                }
                return;
            }
            const { document,threads } = target;
            await canvasApi(`/projects/${encodeURIComponent(document.id)}`,{ document,threads,revision: null });
            if (preferences) await this.preferences.setItem(document.id,preferences).catch(() => undefined);
        },
        comparePluginSyncData: (owner,domainId,expected,next) => canvasApi<boolean>("/plugins/data",{
            generation:pluginGeneration(owner),key:pluginSyncStorageKey(domainId),action:"compareDomain",expected,value:next,
        }),
        pluginFiles: owner => files("plugin-files",owner),
        pluginData(owner) {
            const generation = pluginGeneration(owner);
            return {
                ...inactive,
                getItem: <T>(key:string) => canvasApi<T|null>("/plugins/data",{
                    generation,key,action:key.startsWith(pluginSyncStoragePrefix) ? "readDomain" : "get",
                }),
                async setItem(key,value) {
                    await canvasApi("/plugins/data",{ generation,key,value,action:"set" });
                    return value;
                },
                removeItem: key => canvasApi<void>("/plugins/data",{ generation,key,action:"remove" }),
            };
        },
    };
}
