import { useCallback, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { exportCanvasProjects } from "@workbench/lib/canvas/canvas-export";
import { readonlySnapshot } from "@infinite-canvas/plugin-sdk/readonly-snapshot";
import type { LibraryProject } from "./use-project-library";
import { storage } from "@workbench/services/storage/runtime";
import { saveAs } from "file-saver";

export function useProjectExport() {
    const current = useRef<AbortController | null>(null);
    useLayoutEffect(() => {
        const controller = new AbortController();
        current.current = controller;
        return () => {
            controller.abort();
            if (current.current === controller) current.current = null;
        };
    }, []);
    return useCallback(async (projects: LibraryProject[], fileName: string) => {
        const signal = current.current?.signal;
        if (!signal || signal.aborted) return;
        try {
            if (projects.every(project => "nodes" in project)) return await exportCanvasProjects(projects.map(project => readonlySnapshot(project)), fileName, signal);
            const zip = await storage.projects.library!.export(projects.map(item => item.id), signal);
            signal.throwIfAborted();
            saveAs(zip, `${fileName.replace(/[\\/:*?"<>|]/g, "_")}.zip`);
        } catch (error) {
            console.error("[canvas] project export", error);
            if (!signal.aborted) toast.error("导出失败，请重试。", workbenchMessageOptions.error);
        }
    }, []);
}
