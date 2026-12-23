import { useThemeStore } from "@workbench/stores/use-theme-store";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import {
    Activity, Bell, Blocks, BookOpen, Library, ChartColumn, ChevronDown, Database, FolderOpen, LayoutDashboard, ListChecks,
    LogOut, Moon, Network, PanelsTopLeft, Plug, ScrollText, Settings2, ShieldCheck, SlidersHorizontal,
    Sun, Users, Workflow, CircleUserRound, Server, Images,
} from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { siteLinks, type SiteStatus, type WayviaAccount } from "@infinite-canvas/shared/wayvia";
import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import "@infinite-canvas/workbench/styles/app.css";
import { bindAccount, CanvasApiError, canvasApi, canvasRequest, errorMessage } from "@/lib/canvas-api";
import { bindAppearance, loadAccountPreferences } from "@/lib/cloud-preferences";
import { AccountForm } from "@/pages/auth";
import { StoragePage } from "@/pages/admin/storage";
import { UsersPage } from "@/pages/admin/users";
import { AuditPage, OverviewPage } from "@/pages/admin/overview";
import { ReportsPage } from "@/pages/admin/reports";
import { PolicyPage } from "@/pages/admin/policy";
import { CatalogPage } from "@/pages/admin/catalog";
import { ManagedChannelsPage } from "@/pages/admin/channels";
import { PlatformModelsPage } from "@/pages/admin/platform-models";
import { DutyPage, TasksPage } from "@/pages/admin/tasks";
import { ResultsPage } from "@/pages/admin/results";
import { InventoryPage } from "@/pages/admin/inventory";
import { QuotasPage, UsagePage } from "@/pages/admin/quotas";
import { SiteBrand, SitePage, SiteNotice } from "@/pages/admin/site";
import { OperationsPage } from "@/pages/admin/operations";
import { PromptsPage } from "@/pages/admin/prompts";
import { PromptSourcesPage } from "@/pages/admin/prompt-sources";
import { PluginsPage } from "@/pages/admin/plugins";
import { SecurityPage } from "@/pages/admin/security";
import { StandaloneWorks } from "@/pages/projects";
import { GenerationHistory } from "@/pages/projects/history";
import { NoticesPage } from "@/pages/projects/notices";
import type { CloudWorkbench } from "@/pages/projects/workbench";
import type { ChannelSettings } from "@/pages/projects/channels";
import type { WorkEditor } from "@/pages/projects/work-editor";

const adminPage = location.pathname === "/admin" || location.pathname.startsWith("/admin/");
const projectId = location.pathname.match(/^\/canvas\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
const workPage = location.pathname==="/works";
const workspace = !adminPage && !["/activate", "/channels", "/works", "/history", "/notices", "/usage"].includes(location.pathname);
const usesWorkbench = workspace || workPage || location.pathname === "/channels";
const sections = [
    ["总览与统计", [["overview","概览与用量",LayoutDashboard],["reports","趋势与汇总",ChartColumn]]],
    ["账号与权限", [["users","用户与邀请",Users],["security","账号安全",ShieldCheck],["quotas","分组与配额",SlidersHorizontal]]],
    ["模型与任务", [
        ["results","生成结果",Images],
        ["tasks","任务与结果",ListChecks],["platform-models","平台模型",Server],["channels","个人渠道",Plug],["channel-templates","推荐渠道",Network],
        ["models","模型目录",Workflow],["policy","模型访问",Settings2],
    ]],
    ["作品与存储", [["inventory","作品与资产",FolderOpen],["storage","对象存储",Database]]],
    ["工作台与站点", [["site","站点与维护",PanelsTopLeft],["prompt-sources","提示词来源",BookOpen],["prompts","提示词管理",Library],["plugins","已审核插件",Blocks]]],
    ["运行与安全", [["operations","运行与恢复",Activity],["audit","操作审计",ScrollText]]],
] as const;
const section = location.pathname.split("/")[2] || "overview";
const activation = location.pathname === "/activate";
const linkToken = activation ? location.hash.slice(1) : "";
if (activation) history.replaceState(null, "", "/activate");
document.title = "Wayvia · 无限画布";
document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

function AdminNavigation() {
    const sidebar = useRef<HTMLDivElement>(null);
    const current = section==="usage" ? "overview" : section;
    const active = sections.find(([,links]) => links.some(([id]) => id===current)) ?? sections[0];
    const page = active[1].find(([id]) => id===current) ?? sections[0][1][0];
    useEffect(() => {
        const panel = sidebar.current;
        const link = panel?.querySelector<HTMLElement>('[aria-current="page"]');
        if (panel && link && link.offsetTop+link.offsetHeight>panel.clientHeight) {
            panel.scrollTop = link.offsetTop - panel.clientHeight/2;
        }
    },[]);
    const menu = <nav aria-label="系统管理" className="space-y-5">
        {sections.map(([title,links]) => <div key={title}>
            <h2 className="mb-1 px-3 text-xs font-medium text-muted-foreground">{title}</h2>
            {links.map(([id,label,Icon]) => <a key={id} href={`/admin/${id}`} aria-current={page[0]===id ? "page" : undefined}
                className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-accent-foreground xl:min-h-9">
                <Icon aria-hidden="true" className="size-4" />{label}
            </a>)}
        </div>)}
    </nav>;
    return <>
        <div ref={sidebar} className="hidden overflow-y-auto border-r px-4 py-6 xl:relative xl:block">{menu}</div>
        <div className="border-b px-3 py-1 sm:px-7 xl:hidden">
            <Popover>
                <PopoverTrigger asChild>
                    <Button variant="ghost" className="h-11 gap-3" aria-label={`切换管理页面，当前为${page[1]}`}>
                        <span className="text-muted-foreground">{active[0]}</span>{page[1]}<ChevronDown />
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="start" aria-label="切换管理页面"
                    className="max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain p-3 xl:hidden"
                    onOpenAutoFocus={event => {
                        const link = (event.target as HTMLElement).querySelector<HTMLElement>('[aria-current="page"]');
                        if (link) { event.preventDefault(); link.focus(); }
                    }}>
                    {menu}
                </PopoverContent>
            </Popover>
        </div>
    </>;
}

function Wayvia() {
    const [account, setAccount] = useState<WayviaAccount | null>();
    const [error, setError] = useState("");
    const [exiting, setExiting] = useState(false);
    const dark = useThemeStore(state => state.theme === "dark");
    useLayoutEffect(() => {
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = dark ? "dark" : "light";
    }, [dark]);
    const [Workbench, setWorkbench] = useState<typeof CloudWorkbench>();
    const [Channels,setChannels] = useState<typeof ChannelSettings>();
    const [Works,setWorks] = useState<typeof WorkEditor>();
    const [storageError, setStorageError] = useState("");
    const [appearanceError, setAppearanceError] = useState("");
    const accountPreferences = useRef<StorageAdapter["accountPreferences"]>(undefined);
    const [pluginError,setPluginError] = useState("");
    const [site,setSite] = useState<SiteStatus>();
    useEffect(() => {
        let request: AbortController | undefined;
        function refresh(event?:Event) {
            if ((workspace || workPage) && account && event?.type!=="notices") {
                void import("@workbench/lib/plugins/manager").then(({ refreshPlugins }) => refreshPlugins())
                    .then(() => setPluginError(""),() => setPluginError("无法更新已审核插件清单，请检查网络"));
            }
            request?.abort();
            request = new AbortController();
            void canvasApi<SiteStatus>("/site",undefined,request.signal).then(status => {
                setSite(status);
                document.title = `${status.title} · 无限画布`;
                const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
                if (icon && icon.getAttribute("href")!==(status.icon || "/logo.svg")) icon.href = status.icon || "/logo.svg";
            }).catch(() => undefined);
        }
        refresh();
        const events = account ? new EventSource("/api/canvas/site/events") : undefined;
        events?.addEventListener("message",refresh);
        events?.addEventListener("notices",refresh);
        window.addEventListener("focus",refresh);
        return () => {
            request?.abort();
            events?.close();
            window.removeEventListener("focus",refresh);
        };
    },[account]);
    useEffect(() => {
        if (activation) return;
        let unbind: (() => void) | undefined;
        function protect(event: BeforeUnloadEvent) {
            if (!accountPreferences.current?.saving) return;
            event.preventDefault();
            event.returnValue = "";
        }
        window.addEventListener("beforeunload", protect);
        void canvasApi<WayviaAccount>("/auth/me").then(async user => {
            bindAccount(user.id);
            const preferences = await loadAccountPreferences(user.id, usesWorkbench);
            accountPreferences.current = preferences;
            unbind = bindAppearance(preferences, message => {
                if (!usesWorkbench || workPage) setAppearanceError(message);
                else if (message) toast.error(message);
            });
            if (usesWorkbench) {
                const { startCloud } = await import("@infinite-canvas/workbench/startup/cloud");
                const { cloudStorage } = await import("@/lib/cloud-storage");
                const { cloudChannels, channelRevision } = await import("@/lib/cloud-channels");
                const { createCloudModels } = await import("@infinite-canvas/workbench/services/api/models/cloud");
                const plugins = workspace || workPage ? (await import("@/lib/cloud-plugins")).cloudPlugins : undefined;
                await startCloud(cloudStorage(user.id, projectId ?? "", setStorageError, preferences), cloudChannels, createCloudModels(projectId ?? "", canvasRequest, channelRevision), plugins);
                if (plugins) {
                    const { refreshPlugins } = await import("@workbench/lib/plugins/manager");
                    await refreshPlugins().catch(() => setPluginError("无法读取插件清单，暂时仅使用内置功能"));
                }
                if (workPage) {
                    const { WorkEditor } = await import("@/pages/projects/work-editor");
                    setWorks(() => WorkEditor);
                } else if (workspace) {
                    const { CloudWorkbench } = await import("@/pages/projects/workbench");
                    setWorkbench(() => CloudWorkbench);
                } else {
                    const { ChannelSettings } = await import("@/pages/projects/channels");
                    setChannels(() => ChannelSettings);
                }
            }
            setAccount(user);
        }).catch(reason => {
            unbind?.();
            accountPreferences.current = undefined;
            if (reason instanceof CanvasApiError && reason.status === 401) setAccount(null);
            else setError(errorMessage(reason));
        });
        return () => {
            unbind?.();
            window.removeEventListener("beforeunload", protect);
        };
    }, []);
    useEffect(() => {
        const recover = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
        window.addEventListener("pageshow", recover);
        return () => window.removeEventListener("pageshow", recover);
    }, []);

    function changeTheme() {
        useThemeStore.getState().setTheme(dark ? "light" : "dark");
    }

    async function exit() {
        setExiting(true);
        try {
            await accountPreferences.current?.flush();
            await canvasApi("/auth/logout", {});
            useThemeStore.persist?.clearStorage();
            location.replace("/");
        } catch (reason) { setError(errorMessage(reason)); setExiting(false); }
    }

    if (Workbench && account) {
        const actions = <Popover>
            <PopoverTrigger asChild>
                <Button variant="ghost" size="sm" className="ml-1 h-7 shrink-0 gap-1 px-1.5" aria-label={`${account.username}，账号菜单，${site?.unread ?? 0} 条未读通知`}>
                    <CircleUserRound /><span className="hidden max-w-28 truncate sm:inline">{account.username}</span>
                    {site?.unread ? <span className="text-xs">{site.unread}</span> : <ChevronDown />}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-[var(--radix-popover-content-available-height)] w-52 overflow-y-auto p-1">
                <nav aria-label="账号" className="grid text-sm [&_a]:flex [&_a]:items-center [&_a]:gap-2 [&_a]:rounded-md [&_a]:px-3 [&_a]:py-2 [&_a:hover]:bg-accent [&_svg]:size-4">
                    <p className="truncate border-b px-3 py-2 text-muted-foreground">{account.username}</p>
                    <a href="/notices"><Bell />站内通知 {site?.unread || null}</a>
                    <a href="/history"><ListChecks />云端任务与结果</a>
                    <a href="/usage"><ChartColumn />我的用量</a>
                    <a href="/works"><FolderOpen />独立作品</a>
                    <a href="/channels"><Plug />个人渠道</a>
                    {account.admin && <a href="/admin/overview"><Settings2 />系统管理</a>}
                    {account.duty !== "member" && <a href="/admin/duty"><ShieldCheck />{account.duty === "ops" ? "故障记录" : "审核任务"}</a>}
                    {site && (Object.keys(siteLinks) as (keyof typeof siteLinks)[]).map(key => site[key] &&
                        <a key={key} href={site[key]} target="_blank" rel="noopener noreferrer">{siteLinks[key]}</a>)}
                    <Button variant="ghost" className="justify-start" disabled={exiting} onClick={exit}><LogOut />退出登录</Button>
                </nav>
            </PopoverContent>
        </Popover>;
        return <Workbench actions={actions} title={site?.title} logo={site?.logo} error={storageError} notice={<>
            <SiteNotice status={site} />
            {(pluginError || error) && <p role="alert" className="px-5 py-2 text-sm">{error || pluginError}</p>}
        </>} />;
    }
    return <div className="flex h-dvh flex-col overflow-y-auto bg-background text-foreground">
        <header className="flex min-h-16 shrink-0 flex-wrap items-center gap-1 border-b px-2 py-2 sm:gap-3 sm:px-10">
            <SiteBrand status={site} />
            <span className="hidden text-sm text-muted-foreground sm:block">{adminPage && account?.admin ? "系统管理" : "无限画布"}</span>
            <div className="ml-auto flex items-center gap-1 sm:min-w-0">
                {account && <Button variant="ghost" asChild><a href="/">工作台</a></Button>}
                {account?.admin && !adminPage && <Button variant="ghost" asChild><a href="/admin/overview">系统管理</a></Button>}
                {account && !adminPage && account.duty!=="member" && <Button variant="ghost" asChild><a href="/admin/duty">{account.duty==="ops" ? "故障记录" : "审核任务"}</a></Button>}
                <Button variant="ghost" size="icon" disabled={exiting || (!activation && account === undefined)} onClick={changeTheme} aria-label={dark ? "使用浅色主题" : "使用深色主题"}>{dark ? <Sun /> : <Moon />}</Button>
                {account && <>
                    <Button variant="ghost" asChild><a href="/notices" aria-label={`站内通知，${site?.unread ?? 0} 条未读`}><Bell />{site?.unread || null}</a></Button>
                    <span className="mx-2 hidden truncate sm:inline">{account.username}</span><Button variant="ghost" aria-label="退出" disabled={exiting} onClick={exit}><LogOut /><span className="hidden sm:inline">退出</span></Button>
                </>}
            </div>
        </header>
        <SiteNotice status={site} />
        {appearanceError && <p role="alert" className="px-5 py-2 text-sm text-destructive">{appearanceError}</p>}
        {site?.loginNote && (activation || account === null) && <p className="break-words px-5 pt-5 text-center text-sm">{site.loginNote}</p>}
        {error && <div role="alert" className="m-auto text-center">{error} <Button variant="outline" onClick={() => location.reload()}>重新加载</Button></div>}
        {!error && (activation || account === null ? <AccountForm activation={activation} token={linkToken} registration={site?.registration} />
            : !account ? <p role="status" className="m-auto">正在确认登录状态…</p>
            : Channels ? <Channels />
            : Works ? <><Works readOnly={site?.mode==="readonly"} error={pluginError} />
                {!new URLSearchParams(location.search).has("id") && <StandaloneWorks userId={account.id} readOnly={site?.mode === "readonly"} />}</>
            : location.pathname === "/notices" ? <NoticesPage />
            : location.pathname === "/history" ? <GenerationHistory />
            : location.pathname === "/usage" ? <UsagePage />
            : section==="duty" && account.duty!=="member" ? <DutyPage duty={account.duty} />
            : account.admin ? <div className="xl:grid xl:min-h-0 xl:flex-1 xl:grid-cols-[14rem_minmax(0,1fr)] xl:grid-rows-[minmax(0,1fr)]">
                <AdminNavigation />
                <div className="min-w-0 xl:overflow-y-auto">
                {section === "storage" ? <StoragePage /> : section === "users" ? <UsersPage account={account} />
                    : section === "results" ? <ResultsPage />
                    : section === "tasks" ? <TasksPage /> : section === "policy" ? <PolicyPage />
                    : section === "platform-models" ? <PlatformModelsPage />
                    : section === "channels" ? <ManagedChannelsPage />
                    : section === "models" || section === "channel-templates" ? <CatalogPage section={section} />
                    : section === "reports" ? <ReportsPage />
                    : section === "site" ? <SitePage />
                    : section === "operations" ? <OperationsPage />
                    : section === "prompts" ? <PromptsPage />
                    : section === "prompt-sources" ? <PromptSourcesPage />
                    : section === "plugins" ? <PluginsPage />
                    : section === "security" ? <SecurityPage />
                    : section === "quotas" ? <QuotasPage /> : section === "usage" ? <UsagePage username={new URLSearchParams(location.search).get("username") ?? account.username} />
                    : section === "inventory" ? <InventoryPage /> : section === "audit" ? <AuditPage /> : <OverviewPage />}
                </div>
            </div>
            : <main className="m-auto max-w-md px-6"><h1 className="text-xl font-semibold">需要管理员权限</h1>
                <a className="mt-3 inline-block underline" href="/canvas">返回我的画布</a></main>)}
    </div>;
}

createRoot(document.getElementById("root")!).render(<Wayvia />);
