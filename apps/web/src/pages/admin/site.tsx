import { useEffect, useState, type FormEvent } from "react";
import { ExternalLink, Menu } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { defaultBrand, generationKinds, siteLinks, siteModes, siteSettings, type SiteSettings, type SiteStatus, type SiteVersion } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const names = { text: "文本", chat: "画布聊天", image: "图片", video: "视频", audio: "音频" };
const guidance = {
    normal: "", paused: "新任务已暂停，仍可编辑和保存作品。",
    prepare: "即将切换只读，请尽快保存当前修改。", readonly: "暂时无法保存。请保留有未保存修改的页面，恢复后重试。",
};
const navigation = Object.keys(siteLinks) as (keyof typeof siteLinks)[];

export function SiteBrand({status=defaultBrand}:{status?:typeof defaultBrand}) {
    const links = navigation.filter(key => status[key]);
    const items = links.map(key => <a href={status[key]} key={key} target="_blank" rel="noopener noreferrer"
        title={status[key]} className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 text-sm hover:bg-accent hover:text-accent-foreground">
        {siteLinks[key]}<ExternalLink className="size-3.5" aria-hidden />
    </a>);
    return <>
        <img src={status.logo || "/logo.svg"} alt="" className={`size-7 shrink-0 object-contain ${status.logo ? "" : "dark:invert"}`}
            onError={event => { if (event.currentTarget.getAttribute("src")!=="/logo.svg") event.currentTarget.src="/logo.svg"; }} />
        <span className="max-w-[35vw] truncate text-lg font-semibold tracking-tight">{status.title}</span>
        {links.length>0 && <>
            <nav aria-label="站点导航" className="hidden xl:flex">{items}</nav>
            <Popover>
                <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon" className="xl:hidden" aria-label="站点导航"><Menu /></Button></PopoverTrigger>
                <PopoverContent align="start" className="w-auto p-1"><nav className="grid" aria-label="站点导航">{items}</nav></PopoverContent>
            </Popover>
        </>}
    </>;
}
export function SiteNotice({ status }: { status?: SiteStatus }) {
    if (!status) return null;
    const reasons = [
        status.mode !== "normal" && `${siteModes[status.mode]} · ${guidance[status.mode]} ${status.maintenance}`,
        !status.uploads && "新上传已暂停。",
        status.mode === "normal" && status.disabled.length > 0 && `已暂停生成：${status.disabled.map(key => names[key]).join("、")}。`,
        status.announcement,
    ].filter(Boolean);
    return reasons.length ? <div className="max-h-[25dvh] shrink-0 overflow-auto whitespace-pre-wrap break-words border-b bg-muted px-5 py-3 text-sm leading-6 sm:px-10"
        role="status">{reasons.join("\n")}</div> : null;
}

function local(value: string | null) {
    if (!value) return "";
    const date = new Date(value);
    return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

export function SitePage() {
    const [versions,setVersions] = useState<SiteVersion[]>([]);
    const [source,setSource] = useState<SiteVersion>();
    const [brandVersion,setBrandVersion] = useState(0);
    const [draft,setDraft] = useState<SiteSettings>();
    const [error,setError] = useState("");
    const [pending,setPending] = useState(false);
    function choose(version: SiteVersion) {
        setSource(version);
        setBrandVersion(version.version);
        setDraft(undefined);
        setError("");
    }
    useEffect(() => {
        void canvasApi<SiteVersion[]>("/admin/site").then(rows => {
            setVersions(rows);
            choose(rows[0]);
        },reason => setError(errorMessage(reason)));
    },[]);
    function preview(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const instant = (key: string) => data.get(key) ? new Date(String(data.get(key))).toISOString() : null;
        const checked = siteSettings.safeParse({
            ...Object.fromEntries(data), starts: instant("starts"), ends: instant("ends"),
            disabled: data.getAll("disabled"), uploads: data.has("uploads"),
        });
        if (!checked.success) {
            const key = String(checked.error.issues[0].path[0]);
            if (key==="logo" || key==="icon") return setError("图片须使用本站 /branding/ 或 /sponsors/ 下的文件路径。");
            if (key in siteLinks) return setError("导航链接需使用不含凭据、查询参数和非标准端口的 HTTPS 地址。");
            return setError("请检查站点名称和公告起止时间。");
        }
        setError("");
        setDraft(checked.data);
    }
    async function publish(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!draft || pending) return;
        setPending(true);
        try {
            await canvasApi("/admin/site",{ settings:draft, version:versions[0].version, password:new FormData(event.currentTarget).get("password") });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); setPending(false); }
    }
    const fields = source?.settings;
    const brand = versions.find(item => item.version===brandVersion)?.settings ?? defaultBrand;
    return <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight">站点与维护</h1>
        {source && fields && <>
            <p className="mt-3 text-sm text-muted-foreground">当前为{siteModes[versions[0].settings.mode]}，版本 {versions[0].version}。从历史版本恢复会发布新版本。</p>
            <label className="mt-6 grid gap-2 text-sm">编辑起点
                <select className="h-10 w-full rounded-md border bg-background px-3" value={source.version} disabled={pending}
                    onChange={e => choose(versions.find(item => item.version === Number(e.target.value))!)}>
                    {versions.map(item => <option key={item.version} value={item.version}>
                        {item.version} · {siteModes[item.settings.mode]} · {item.actor ?? "初始配置"} · {new Date(item.updatedAt).toLocaleString()}
                    </option>)}
                </select>
            </label>
            <form key={source.version} onSubmit={preview} className="mt-6 grid gap-5 text-sm sm:grid-cols-2" onChange={() => setDraft(undefined)}>
                <fieldset className="grid min-w-0 gap-4 border-y py-5 sm:col-span-2 sm:grid-cols-2">
                    <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
                        <h2 className="text-base font-semibold">品牌与导航</h2>
                        <label className="flex flex-wrap items-center gap-2">仅恢复品牌
                            <select className="h-10 rounded-md border bg-background px-3" value={brandVersion} disabled={pending}
                                onChange={event => setBrandVersion(Number(event.target.value))}>
                                <option value={0}>默认品牌</option>
                                {versions.map(item => <option key={item.version} value={item.version}>版本 {item.version} · {item.settings.title}</option>)}
                            </select>
                        </label>
                    </div>
                    <div key={brandVersion} className="contents">
                        <label className="grid gap-2">站点名称<Input name="title" defaultValue={brand.title} required /></label>
                        <label className="grid gap-2">登录说明<Input name="loginNote" defaultValue={brand.loginNote} /></label>
                        <label className="grid gap-2">站点标志<Input name="logo" placeholder="/branding/logo.svg" defaultValue={brand.logo} /></label>
                        <label className="grid gap-2">浏览器标签图标<Input name="icon" placeholder="/branding/icon.png" defaultValue={brand.icon} /></label>
                        {navigation.map(key => <label key={key} className="grid gap-2">{siteLinks[key]}
                            <Input name={key} type="url" defaultValue={brand[key]} placeholder="https://" />
                        </label>)}
                    </div>
                    <p className="leading-6 text-muted-foreground sm:col-span-2">图片仅使用已部署在 /branding/ 或 /sponsors/ 的 PNG、WebP、JPEG 或 SVG 文件。链接向访客公开，留空隐藏。仅恢复品牌会保留下方公告与维护设置。</p>
                </fieldset>
                <label className="grid gap-2 sm:col-span-2">站点公告
                    <textarea rows={3} className="rounded-md border bg-background p-3" name="announcement" defaultValue={fields.announcement} placeholder="留空撤回公告" />
                </label>
                <label className="grid gap-2 sm:col-span-2">可见范围<select name="audience" className="h-10 rounded-md border bg-background px-3" defaultValue={fields.audience}>
                    <option value="members">已登录成员</option><option value="all">所有访客（含登录页）</option>
                </select></label>
                <label className="grid gap-2">生效时间（本地，留空即刻生效）<Input type="datetime-local" name="starts" defaultValue={local(fields.starts)} /></label>
                <label className="grid gap-2">结束时间（本地，可留空）<Input type="datetime-local" name="ends" defaultValue={local(fields.ends)} /></label>
                <label className="grid gap-2">运行模式<select className="h-10 rounded-md border bg-background px-3" defaultValue={fields.mode} name="mode">
                    {Object.entries(siteModes).map(([mode,label]) => <option key={mode} value={mode}>{label}</option>)}
                </select></label>
                <label className="grid gap-2">公开维护说明<Input name="maintenance" defaultValue={fields.maintenance} /></label>
                <p className="leading-6 text-muted-foreground sm:col-span-2">只读前请先发布“准备只读维护”，给用户留出保存时间。两种维护模式都会停止新生成和排队任务下发，已提交上游的任务继续收尾。恢复正常后队列按原设置调度。</p>
                <fieldset className="flex flex-wrap gap-x-6 sm:col-span-2"><legend className="mb-1 font-medium">暂停指定生成类型</legend>
                    {generationKinds.map(kind => <label key={kind} className="flex min-h-10 items-center gap-2">
                        <input type="checkbox" name="disabled" value={kind} defaultChecked={fields.disabled.includes(kind)} />{names[kind]}
                    </label>)}
                </fieldset>
                <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" name="uploads" defaultChecked={fields.uploads} />允许新上传（只读期间始终暂停）</label>
                <Button variant="outline" className="w-fit" disabled={pending}>预览变更</Button>
            </form>
            {draft && <form onSubmit={publish} className="mt-6 grid gap-4 border-t pt-6 text-sm">
                <h2 className="text-lg font-semibold">将发布到全站 · {siteModes[draft.mode]}</h2>
                <div className="flex flex-wrap items-center gap-3 rounded-md border px-4 py-3"><SiteBrand status={draft} /></div>
                <p className="flex items-center gap-2">标签图标<img src={draft.icon || "/logo.svg"} alt="" className="size-5 object-contain" /></p>
                <p className="break-words">{draft.loginNote || "使用默认登录说明"}</p>
                {navigation.map(key => draft[key] && <p className="break-all" key={key}>{siteLinks[key]} · {draft[key]}</p>)}
                <SiteNotice status={draft} />
                <p>{draft.announcement ? `公告对${draft.audience === "all" ? "所有访客" : "已登录成员"}可见，按所选时间生效。` : "发布后无站点公告。"}</p>
                <label className="grid max-w-sm gap-2">管理员密码<Input type="password" required name="password" autoComplete="current-password" /></label>
                <Button className="w-fit" disabled={pending}>确认发布</Button>
            </form>}
        </>}
        {error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
    </main>;
}
