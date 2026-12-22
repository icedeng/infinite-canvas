import type { StorageAdapter, StorageCollection } from "@infinite-canvas/shared/storage";
import type { CloudProject } from "@infinite-canvas/shared/wayvia";
import { StorageError, storedChatSyncRecord, type ChatSyncRecord } from "@infinite-canvas/shared/storage-data";
import { assetLibraryKey } from "@infinite-canvas/shared/sync-records";
import { canvasApi, CanvasApiError, errorMessage } from "./canvas-api";

const unavailable = async (): Promise<never> => { throw new StorageError("STORAGE_UNAVAILABLE"); };
const inactive: StorageCollection = {
    getItem: async () => null, iterate: async () => undefined,
    setItem: unavailable, removeItem: unavailable, clear: unavailable,
};
const direct = { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store" } as const;

function files(collection: "images" | "media" | "previews"): StorageCollection {
    return {
        ...inactive,
        async getItem<T>(key: string) {
            const file = await canvasApi<{ url: string } | null>("/assets/resolve", { collection, key });
            if (!file) return null;
            const response = await fetch(file.url, direct);
            if (!response.ok) throw new StorageError("STORAGE_UNAVAILABLE");
            return await response.blob() as T;
        },
        async setItem<T>(key: string, value: T) {
            if (!(value instanceof Blob)) throw new StorageError("STORAGE_INVALID");
            const mime = value.type.split(";")[0].toLowerCase().replace(/^audio\/x-wav$/, "audio/wav");
            const upload = await canvasApi<{ id: string; url: string }>("/assets/uploads", {
                binding: { collection, key }, mime, bytes: value.size,
            });
            const response = await fetch(upload.url, { ...direct, method: "PUT", headers: { "Content-Type": mime }, body: value });
            if (!response.ok) throw new StorageError("STORAGE_UNAVAILABLE");
            await canvasApi(`/assets/${upload.id}/complete`, {});
            return value;
        },
    };
}

export function cloudStorage(userId: string, initialProjectId: string, report: (message: string) => void): StorageAdapter {
    const revisions = new Map<string, number>();
    const preferencesKey = (key: string) => `wayvia:view:${userId}:${key}`;
    const records = () => canvasApi<ChatSyncRecord[]>(`/chats?project=${encodeURIComponent(initialProjectId)}`);
    return {
        kind: "cloud",
        projects: {
            ...inactive,
            initialProjectId,
            iterate: unavailable,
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
        agentRecords: inactive, imageRecords: inactive, audioRecords: inactive, videoRecords: inactive,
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
        works: { ...inactive, create: unavailable, syncRecords: unavailable, compareSync: unavailable },
        editAssetLibrary: edits => canvasApi<void>("/library", edits),
        installArchive: unavailable, comparePluginSyncData: unavailable,
        pluginFiles: () => inactive, pluginData: () => inactive,
    };
}
