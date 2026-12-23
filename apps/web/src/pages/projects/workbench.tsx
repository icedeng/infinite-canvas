import { createContext, useContext, useEffect, type ReactNode } from "react";
import { createBrowserRouter, Link, Outlet, RouterProvider, useBlocker } from "react-router-dom";
import { toast } from "sonner";
import { NavigationContext } from "@workbench/constant/navigation-tools";
import { AppProviders } from "@workbench/components/layout/app-providers";
import UserLayout from "@workbench/layouts/user-layout";
import { usePromptSourceScheduler } from "@workbench/hooks/use-prompt-source-scheduler";
import { storage } from "@workbench/services/storage/runtime";
import { stopAgentMessage } from "@workbench/services/api/agent-chat";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { flushAssetWrites } from "@workbench/stores/use-asset-store";
import { channelWrites } from "@workbench/stores/use-config-store";
import { navigationTools } from "@/navigation";
import { workbenchRoutes } from "@/router";
import { CloudEditor } from "./editor";

type WorkspaceProps = { actions: ReactNode; notice: ReactNode; error: string; title?: string; logo?: string };
const Workspace = createContext<WorkspaceProps | null>(null);
const projectId = storage.projects.initialProjectId;

function CloudLayout() {
    const { actions, error, title, logo } = useContext(Workspace)!;
    usePromptSourceScheduler();
    // 只有切换画布绑定时才重建适配器，首页到创作页保持同一份内存草稿。
    const blocker = useBlocker(({ currentLocation, nextLocation }) => currentLocation.pathname !== nextLocation.pathname &&
        (!!projectId || /^\/canvas\/[^/]+\/?$/.test(nextLocation.pathname)));
    useEffect(() => {
        if (blocker.state !== "blocked") return;
        const { pathname, search, hash } = blocker.location;
        void (async () => {
            if (projectId) await stopAgentMessage([projectId]);
            await Promise.all([useCanvasStore.getState().flush(), channelWrites.flush(), flushAssetWrites(), storage.accountPreferences?.flush(),
                projectId && useAgentChatStore.getState().flush(projectId)]);
            const destination = new URL(pathname + search + hash, location.origin);
            if (destination.origin !== location.origin) throw new Error("跨站跳转");
            // 后退时跳过自动新建入口，避免重复创建空画布。
            const mode = new URLSearchParams(location.search).get("mode");
            if (location.pathname === "/canvas" && (mode === "new" || mode === "recent")) location.replace(destination.href);
            else location.assign(destination.href);
        })().catch(() => {
            blocker.reset();
            toast.error("修改尚未保存，请检查网络后重试");
        });
    }, [blocker]);
    const brand = <Link to="/" className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-medium tracking-tight">
        {logo ? <img src={logo} alt="" className="size-5 object-contain" /> : <span className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />}
        <span className="max-w-32 truncate">{title || "Wayvia"}</span>
    </Link>;
    return <UserLayout accountActions={actions} brand={brand}>
        {projectId ? <CloudEditor projectId={projectId} error={error}><Outlet /></CloudEditor> : <Outlet />}
    </UserLayout>;
}

const router = createBrowserRouter([{ element: <CloudLayout />, children: workbenchRoutes }]);
export function CloudWorkbench(props: WorkspaceProps) {
    return <NavigationContext.Provider value={navigationTools}>
        <AppProviders>
            <div className="flex h-dvh flex-col bg-background text-foreground">
                {props.notice}
                <div className="min-h-0 flex-1">
                    <Workspace.Provider value={props}><RouterProvider router={router} /></Workspace.Provider>
                </div>
            </div>
        </AppProviders>
    </NavigationContext.Provider>;
}
