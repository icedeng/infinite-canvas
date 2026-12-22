import { mapCanvasResources, mapWorkResources } from "@infinite-canvas/shared/canvas/ops/archive-resources";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import { archiveResourceId, archiveResources, assertArchiveInstall, mapArchiveThread, type ArchiveEntry, type ArchiveInstall, type ArchivePreferences, type ArchiveResource, type WorkArchive } from "@infinite-canvas/shared/work-archive";
import { nanoid } from "nanoid";
import { cloneNodeForCopy } from "./node-copy";

export type Prepared = { install: ArchiveInstall; preferences?: ArchivePreferences; activeThreadId?: string | null };

export async function prepare(archive: WorkArchive, operation: "import" | "copy", signal: AbortSignal, title?: string): Promise<Prepared[]> {
    const blobs = new Map(archive.files.map(({ resource, blob }) => [archiveResourceId(resource), blob]));
    const prepared: Prepared[] = [];
    for (const entry of archive.entries) {
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        const files: ArchiveInstall["files"] = [];
        const targets = new Map<string, string>();
        for (const [identity, source] of archiveResources(entry)) {
            const blob = blobs.get(identity);
            if (!blob) throw new StorageError("STORAGE_INVALID");
            const key = source.collection === "plugin-files" ? crypto.randomUUID() : `${source.collection === "images" ? "image" : "file"}:${nanoid()}`;
            targets.set(identity, key);
            files.push({ resource: { ...source, key }, blob });
        }
        const remap = (resource: ArchiveResource) => targets.get(archiveResourceId(resource))!;
        let next: ArchiveEntry;
        if (entry.kind === "work") {
            next = { kind: "work", work: { ...mapWorkResources(entry.work, remap), workId: id, title: title ?? entry.work.title } };
        } else {
            const document = mapCanvasResources(entry.document, remap);
            const now = new Date().toISOString();
            const threadIds = new Map(entry.threads.map((thread) => [thread.id, crypto.randomUUID()]));
            next = { kind: "canvas", document: { ...document, id, title: title ?? document.title, createdAt: now, updatedAt: now, nodes: document.nodes.map(cloneNodeForCopy) },
                preferences: entry.preferences, activeThreadId: entry.activeThreadId && threadIds.get(entry.activeThreadId)!, threads: entry.threads.map((thread) => ({
                    ...mapArchiveThread(thread, remap), id: threadIds.get(thread.id)!, projectId: id,
                })) };
        }
        const transformed = next;
        if (transformed.kind === "work") prepared.push({ install: { target: transformed, files } });
        else {
            const { preferences, activeThreadId, ...target } = transformed;
            prepared.push({ install: { target, files }, preferences, activeThreadId });
        }
    }
    for (const { install, preferences } of prepared) assertArchiveInstall(install, preferences);
    return prepared;
}
