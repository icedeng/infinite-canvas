import { useEffect, useState, type ReactNode } from "react";
import { createBrowserRouter, RouterProvider, useBlocker } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { serializeCanvasDocument } from "@infinite-canvas/shared/storage-data";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";
import { AppConfigModal } from "@infinite-canvas/workbench/components/layout/app-config-modal";
import { AgentPanel } from "@infinite-canvas/workbench/components/agent/agent-panel";
import { channelWrites } from "@workbench/stores/use-config-store";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { stopAgentMessage } from "@workbench/services/api/agent-chat";
import CanvasProjectPage from "@infinite-canvas/workbench/pages/canvas/project";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

function EditorRoute() {
    const blocker = useBlocker(({ currentLocation, nextLocation }) => currentLocation.pathname !== nextLocation.pathname);
    useEffect(() => {
        if (blocker.state !== "blocked") return;
        const project = useCanvasStore.getState().projects[0]?.id;
        void (async () => {
            if (project) await stopAgentMessage([project]);
            await Promise.all([useCanvasStore.getState().flush(), channelWrites.flush(), useAgentChatStore.getState().flush(project)]);
        })().then(() => location.assign("/canvas"), () => blocker.reset());
    }, [blocker]);
    return <div className="flex h-full min-w-0">
        <div className="min-w-0 flex-1"><CanvasProjectPage /></div>
        <AgentPanel />
    </div>;
}
const router = createBrowserRouter([{ path: "/canvas/:id", element: <EditorRoute /> }]);

export function CloudEditor({ projectId, error, notice }: { projectId: string; error: string; notice: ReactNode }) {
    const status = useCanvasStore(state => state.saveStatus[projectId]);
    const loadError = useCanvasStore(state => state.loadError);
    const hydrated = useCanvasStore(state => state.hydrated);
    const exists = useCanvasStore(state => state.projects.some(item => item.id === projectId));
    const [pending, setPending] = useState(false);
    const [problem, setProblem] = useState("");
    useEffect(() => {
        const beforeUnload = (event: BeforeUnloadEvent) => {
            const state = useCanvasStore.getState().saveStatus[projectId];
            if (channelWrites.saving || (state && state !== "saved")) {
                event.preventDefault();
                event.returnValue = "";
            }
        };
        const flush = () => {
            if (document.visibilityState === "hidden" && useCanvasStore.getState().saveStatus[projectId] === "pending") {
                void useCanvasStore.getState().flush(projectId).catch(() => undefined);
            }
        };
        window.addEventListener("beforeunload", beforeUnload);
        document.addEventListener("visibilitychange", flush);
        return () => {
            window.removeEventListener("beforeunload", beforeUnload);
            document.removeEventListener("visibilitychange", flush);
        };
    }, [projectId]);
    async function recover(action: "copy" | "retry" | "reload") {
        const store = useCanvasStore.getState();
        setPending(true);
        setProblem("");
        try {
            if (action === "retry") return await store.flush(projectId);
            if (action === "reload") return await store.reloadProject(projectId);
            const current = store.openProject(projectId);
            if (!current) return;
            const { viewport, backgroundMode, showImageInfo, ...document } = current;
            const id = crypto.randomUUID();
            const now = new Date().toISOString();
            const copy = serializeCanvasDocument({ ...document, title: `${current.title}（副本）`, id, createdAt: now, updatedAt: now });
            await canvasApi(`/projects/${id}`, { document: copy, revision: null });
            setProblem(`副本已保存，可从“我的画布”打开。原画布仍有未保存的修改。`);
        } catch (reason) { setProblem(action === "copy" ? errorMessage(reason) : "操作未完成，当前修改已保留。"); }
        finally { setPending(false); }
    }
    if (loadError || !hydrated || !exists) return <main className="grid h-dvh place-content-center gap-4 bg-background px-5 text-foreground">
        <p role="status">{error || loadError || (hydrated ? "画布不存在或已删除。" : "正在读取云端画布…")}</p>
        {(loadError || hydrated) && <div className="flex gap-2"><Button onClick={() => location.reload()}>重新加载</Button><Button asChild variant="outline"><a href="/canvas">我的画布</a></Button></div>}
    </main>;
    return <AppProviders>
        <AppConfigModal noticeOpen={false} />
        <div className="flex h-dvh flex-col bg-background text-foreground">
            {notice}
            {status === "error" && <div role="alert" className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
                <span className="mr-auto">未保存 · {error || "请检查网络或浏览器存储"} {problem}</span>
                <Button size="sm" variant="ghost" asChild><a href="/" target="_blank" rel="noreferrer">在新页面登录</a></Button>
                <Button size="sm" disabled={pending} onClick={() => void recover("retry")}>重试保存</Button>
                <Button size="sm" disabled={pending} variant="outline" onClick={() => void recover("copy")}>另存副本</Button>
                <Button size="sm" disabled={pending} variant="ghost" onClick={() => void recover("reload")}>放弃修改并重新加载</Button>
            </div>}
            <div className="min-h-0 flex-1"><RouterProvider router={router} /></div>
        </div>
    </AppProviders>;
}
