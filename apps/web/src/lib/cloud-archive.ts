import { archivePreferencesSchema, archiveResources, decodeWorkArchive, encodeWorkArchive, type ArchiveEntry, type ArchiveFile } from "@infinite-canvas/shared/work-archive";
import type { CanvasDocument, PluginStandaloneWork } from "@infinite-canvas/shared/canvas/schema/canvas";
import { cloneNodeForCopy } from "@workbench/lib/canvas/node-copy";
import { prepare } from "@workbench/lib/canvas/prepare-archive";
import { cloudStorage } from "./cloud-storage";

export async function importBundle(userId: string,file: Blob) {
    const archive = decodeWorkArchive(new Uint8Array(await file.arrayBuffer()));
    const items = await prepare(archive,"import",new AbortController().signal);
    const storage = cloudStorage(userId,"",() => {});
    let count = 0;
    for (const item of items) {
        try { await storage.installArchive(item.install,item.preferences); }
        catch (cause) {
            throw new Error(`已导入 ${count}/${items.length} 部作品。请检查存储和附件。再次导入会创建新副本。`,{ cause });
        }
        count++;
    }
    return count;
}

async function archiveEntry(userId: string, id: string, kind: "canvas" | "work"): Promise<ArchiveEntry> {
    const storage = cloudStorage(userId,id,() => {});
    if (kind === "work") {
        const work = await storage.works.getItem<PluginStandaloneWork>(id);
        if (!work) throw new Error("独立作品不存在");
        return { kind, work };
    }
    const document = await storage.projects.getItem<CanvasDocument>(id);
    if (!document) throw new Error("画布不存在");
    document.nodes = document.nodes.map(cloneNodeForCopy);
    const local = archivePreferencesSchema.safeParse(await storage.preferences.getItem(id));
    const threads = (await storage.chats.syncRecords()).flatMap(row => row.thread ? [row.thread] : []);
    return {
        kind, document, threads, activeThreadId: null,
        preferences: local.success ? local.data : { viewport: { x: 0,y: 0,k: 1 },backgroundMode: "lines",showImageInfo: false },
    };
}

export async function exportBundle(userId: string, ids: string[], kind: "canvas" | "work", signal?: AbortSignal) {
    const storage = cloudStorage(userId, "", () => {});
    const entries: ArchiveEntry[] = [];
    const files: ArchiveFile[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
        signal?.throwIfAborted();
        const entry = await archiveEntry(userId, id, kind);
        entries.push(entry);
        for (const [key, resource] of archiveResources(entry)) {
            signal?.throwIfAborted();
            if (seen.has(key)) continue;
            seen.add(key);
            const collection = resource.collection === "plugin-files" ? storage.pluginFiles(resource.owner) : storage[resource.collection];
            const blob = await collection.getItem<Blob>(resource.key);
            if (!blob) throw new Error("附件缺失，无法完整导出作品");
            files.push({ resource, blob });
        }
    }
    return encodeWorkArchive({ entries, files });
}
