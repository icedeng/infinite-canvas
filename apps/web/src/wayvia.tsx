import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { LogOut, Moon, Sun } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { SiteStatus, WayviaAccount } from "@infinite-canvas/shared/wayvia";
import "@infinite-canvas/workbench/styles/app.css";
import { bindAccount, CanvasApiError, canvasApi, canvasRequest, errorMessage } from "@/lib/canvas-api";
import { AccountForm } from "@/pages/auth";
import { StoragePage } from "@/pages/admin/storage";
import { UsersPage } from "@/pages/admin/users";
import { AuditPage, OverviewPage } from "@/pages/admin/overview";
import { PolicyPage } from "@/pages/admin/policy";
import { TasksPage } from "@/pages/admin/tasks";
import { InventoryPage } from "@/pages/admin/inventory";
import { QuotasPage, UsagePage } from "@/pages/admin/quotas";
import { SitePage, SiteNotice } from "@/pages/admin/site";
import { OperationsPage } from "@/pages/admin/operations";
import { ProjectsPage } from "@/pages/projects";
import { MediaHistory } from "@/pages/projects/history";
import type { CloudEditor } from "@/pages/projects/editor";

const adminPage = location.pathname === "/admin" || location.pathname.startsWith("/admin/");
const projectId = location.pathname.match(/^\/canvas\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
const sections = { overview: "概览与用量", users: "用户与邀请", quotas: "平台配额", tasks: "任务与结果", policy: "模型访问", inventory: "作品与资产", storage: "对象存储", site: "站点与维护", operations: "运行与恢复", audit: "操作审计" };
const section = location.pathname.split("/")[2] || "overview";
const activation = location.pathname === "/activate";
const linkToken = activation ? location.hash.slice(1) : "";
if (activation) history.replaceState(null, "", "/activate");
document.title = "Wayvia · 无限画布";

function Wayvia() {
    const [account, setAccount] = useState<WayviaAccount | null>();
    const [error, setError] = useState("");
    const [exiting, setExiting] = useState(false);
    const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
    const [Editor, setEditor] = useState<typeof CloudEditor>();
    const [storageError, setStorageError] = useState("");
    const [site,setSite] = useState<SiteStatus>();
    useEffect(() => {
        let request: AbortController | undefined;
        function refresh() {
            request?.abort();
            request = new AbortController();
            void canvasApi<SiteStatus>("/site",undefined,request.signal).then(status => {
                setSite(status);
                document.title = `${status.title} · 无限画布`;
            }).catch(() => undefined);
        }
        refresh();
        const events = account ? new EventSource("/api/canvas/site/events") : undefined;
        events?.addEventListener("message",refresh);
        window.addEventListener("focus",refresh);
        return () => {
            request?.abort();
            events?.close();
            window.removeEventListener("focus",refresh);
        };
    },[account]);
    useEffect(() => {
        if (activation) return;
        void canvasApi<WayviaAccount>("/auth/me").then(async user => {
            bindAccount(user.id);
            if (projectId) {
                const { startCloud } = await import("@infinite-canvas/workbench/startup/cloud");
                const { cloudStorage } = await import("@/lib/cloud-storage");
                const { cloudChannels, channelRevision } = await import("@/lib/cloud-channels");
                const { createCloudModels } = await import("@infinite-canvas/workbench/services/api/models/cloud");
                await startCloud(cloudStorage(user.id, projectId, setStorageError), cloudChannels, createCloudModels(projectId, canvasRequest, channelRevision));
                const { CloudEditor } = await import("@/pages/projects/editor");
                setEditor(() => CloudEditor);
            }
            setAccount(user);
        }).catch(reason => {
            if (reason instanceof CanvasApiError && reason.status === 401) setAccount(null);
            else setError(errorMessage(reason));
        });
    }, []);
    useEffect(() => {
        const recover = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
        window.addEventListener("pageshow", recover);
        return () => window.removeEventListener("pageshow", recover);
    }, []);

    function changeTheme() {
        const root = document.documentElement;
        root.classList.toggle("dark", !dark);
        root.style.colorScheme = dark ? "light" : "dark";
        setDark(!dark);
    }

    async function exit() {
        setExiting(true);
        try {
            await canvasApi("/auth/logout", {});
            location.replace("/");
        } catch (reason) { setError(errorMessage(reason)); setExiting(false); }
    }

    if (Editor && projectId) return <Editor projectId={projectId} error={storageError} notice={<SiteNotice status={site} />} />;
    return <div className="flex h-dvh flex-col overflow-y-auto bg-background text-foreground">
        <header className="flex min-h-16 items-center gap-3 border-b px-5 sm:px-10">
            <img src="/logo.svg" alt="" className="size-7 shrink-0 dark:invert" />
            <span className="max-w-[35vw] truncate text-lg font-semibold tracking-tight">{site?.title ?? "Wayvia"}</span>
            <span className="hidden text-sm text-muted-foreground sm:block">{adminPage && account?.admin ? "系统管理" : "无限画布"}</span>
            <div className="ml-auto flex min-w-0 items-center gap-1">
                {account?.admin && <Button variant="ghost" asChild><a href={adminPage ? "/canvas" : "/admin/users"}>{adminPage ? "我的画布" : "系统管理"}</a></Button>}
                <Button variant="ghost" size="icon" onClick={changeTheme} aria-label={dark ? "使用浅色主题" : "使用深色主题"}>{dark ? <Sun /> : <Moon />}</Button>
                {account && <><span className="mx-2 truncate">{account.username}</span><Button variant="ghost" disabled={exiting} onClick={exit}><LogOut />退出</Button></>}
            </div>
        </header>
        <SiteNotice status={site} />
        {site?.loginNote && (activation || account === null) && <p className="break-words px-5 pt-5 text-center text-sm">{site.loginNote}</p>}
        {error && <div role="alert" className="m-auto text-center">{error} <Button variant="outline" onClick={() => location.reload()}>重新加载</Button></div>}
        {!error && (activation || account === null ? <AccountForm activation={activation} token={linkToken} />
            : !account ? <p role="status" className="m-auto">正在确认登录状态…</p>
            : location.pathname === "/history" ? <MediaHistory />
            : location.pathname === "/usage" ? <UsagePage />
            : !adminPage ? <ProjectsPage userId={account.id} readOnly={site?.mode === "readonly"} />
            : account.admin ? <>
                <nav aria-label="系统管理" className="flex shrink-0 gap-2 overflow-x-auto border-b px-5 sm:px-10">
                    {Object.entries(sections).map(([id, title]) => <Button key={id} asChild variant="ghost" className="h-12 shrink-0 rounded-none aria-[current=page]:border-b-2 aria-[current=page]:border-primary"><a href={`/admin/${id}`} aria-current={section === id ? "page" : undefined}>{title}</a></Button>)}
                </nav>
                {section === "storage" ? <StoragePage /> : section === "users" ? <UsersPage account={account} />
                    : section === "tasks" ? <TasksPage /> : section === "policy" ? <PolicyPage />
                    : section === "site" ? <SitePage />
                    : section === "operations" ? <OperationsPage />
                    : section === "quotas" ? <QuotasPage /> : section === "usage" ? <UsagePage username={new URLSearchParams(location.search).get("username") ?? account.username} />
                    : section === "inventory" ? <InventoryPage /> : section === "audit" ? <AuditPage /> : <OverviewPage />}
            </>
            : <main className="m-auto max-w-md px-6"><h1 className="text-xl font-semibold">需要管理员权限</h1>
                <a className="mt-3 inline-block underline" href="/canvas">返回我的画布</a></main>)}
    </div>;
}

createRoot(document.getElementById("root")!).render(<Wayvia />);
