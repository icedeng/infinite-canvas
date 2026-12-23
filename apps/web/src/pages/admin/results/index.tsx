import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown, Film, Image, Images, Music2, RefreshCw, Search, SlidersHorizontal, UserRound, X } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { reviewStates, taskStates } from "@infinite-canvas/shared/wayvia";
import { mediaKinds, resultMethods, type MediaKind, type ResultFilters, type ResultPage } from "@infinite-canvas/shared/wayvia-results";
import { canvasApi, errorMessage } from "@/lib/canvas-api";
import { Cover, method } from "./components/media";
import { ResultDialog } from "./components/detail";

const icons = { image: Image, video: Film, audio: Music2 };
const control = "h-11 min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-ring";
const timestamp = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
type Query = { kind: MediaKind; userId?: string; oldest: boolean; model?: string; source?: string; keyword?: string;
    from?: string; to?: string; entry?: string; method?: string; review?: string; taskId?: string };
const initial = new URLSearchParams(location.search);

function UserFilter({ users, value, change }: { users: ResultFilters["users"]; value?: string; change: (id?: string) => void }) {
    const [open, setOpen] = useState(false);
    const [term, setTerm] = useState("");
    const matches = users.filter(user => user.username.toLowerCase().includes(term.trim().toLowerCase()));
    return <Popover open={open} onOpenChange={show => { setOpen(show); setTerm(""); }}>
        <PopoverTrigger asChild><Button variant="outline" className="h-11 min-w-0 justify-start font-normal"><UserRound />
            <span className="truncate">{value ? users.find(u => u.id === value)?.username ?? "指定用户" : "全部用户"}</span><ChevronDown className="ml-auto" />
        </Button></PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-2">
            <Input value={term} onChange={event => setTerm(event.target.value)} aria-label="搜索账号" placeholder="输入部分账号名" type="search" />
            <div className="mt-1 max-h-64 overflow-y-auto">{[{ id: "", username: "全部用户" }, ...matches].map(user =>
                <Button key={user.id} variant="ghost" aria-pressed={(value ?? "") === user.id} className="h-10 w-full justify-start aria-pressed:bg-accent"
                    onClick={() => { change(user.id || undefined); setOpen(false); setTerm(""); }}><span className="truncate">{user.username}</span></Button>)}
                {!matches.length && <p className="p-2 text-sm text-muted-foreground">没有匹配的账号</p>}
            </div>
        </PopoverContent>
    </Popover>;
}

function formatDate(value?: string) {
    if (!value) return "";
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function ResultsPage() {
    const [query, setQuery] = useState<Query>(() => ({ kind: initial.get("kind") === "audio" ? "audio" : initial.get("kind") === "video" ? "video" : "image",
        userId: initial.get("userId") || undefined, taskId: initial.get("taskId") || undefined, oldest: false }));
    const [filters, setFilters] = useState<ResultFilters>({ users: [], models: [] });
    const [page, setPage] = useState<ResultPage>();
    const [error, setError] = useState("");
    const [filterError, setFilterError] = useState("");
    const [loading, setLoading] = useState(true);
    const [more, setMore] = useState(!!query.taskId);
    const [active, setActive] = useState<number>();
    const [playing, setPlaying] = useState<string>();
    const [refresh, setRefresh] = useState(0);
    const [formVersion, setFormVersion] = useState(0);
    const opener = useRef<HTMLElement | null>(null);
    const request = useRef<AbortController | null>(null);
    const { kind } = query;
    const items = page?.items ?? [];
    const audio = kind === "audio";
    const advanced = [query.from, query.to, query.method, query.entry, query.review, query.taskId].filter(Boolean).length;

    useEffect(() => {
        const controller = new AbortController();
        setFilterError("");
        void canvasApi<ResultFilters>("/admin/results/filters", undefined, controller.signal).then(setFilters)
            .catch(reason => { if (!controller.signal.aborted) setFilterError(errorMessage(reason)); });
        return () => controller.abort();
    }, [refresh]);
    async function load(before?: string, advance = false) {
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        setLoading(true);
        setError("");
        try {
            const data = await canvasApi<ResultPage>("/admin/results/search", { ...query, count: 30, before }, controller.signal);
            if (controller.signal.aborted) return;
            setPage(before ? { ...data, items: [...items, ...data.items] } : data);
            if (advance && data.items.length) setActive(items.length);
        } catch (reason) { if (!controller.signal.aborted) setError(errorMessage(reason)); }
        finally { if (!controller.signal.aborted) setLoading(false); }
    }
    useEffect(() => {
        const params = new URLSearchParams({ kind });
        if (query.userId) params.set("userId", query.userId);
        if (query.taskId) params.set("taskId", query.taskId);
        history.replaceState(null, "", `/admin/results?${params}`);
        setPage(undefined);
        setPlaying(undefined);
        void load();
        return () => request.current?.abort();
    }, [query, refresh]);
    function userResults(userId: string) {
        setActive(undefined);
        setMore(false);
        setFormVersion(v => v + 1);
        setQuery({ kind, userId, oldest: false });
    }
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
        const time = (name: string) => value(name) ? new Date(value(name)!).toISOString() : undefined;
        const from = time("from"), to = time("to");
        if (from && to && from >= to) return setError("截止时间应晚于起始时间");
        setQuery({ ...query, keyword: value("keyword"), model: value("model"), source: value("source"), entry: value("entry"),
            method: value("method"), review: value("review"), taskId: value("taskId"), from, to });
    }
    const reset = () => { setQuery({ kind, oldest: false }); setMore(false); setFormVersion(v => v + 1); };
    return <main className="mx-auto w-full max-w-[104rem] px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">生成结果</h1>
            <Button variant="ghost" className="h-11" onClick={() => setRefresh(v => v + 1)} disabled={loading}>
                <RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} />刷新
            </Button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-5 border-b sm:gap-x-8" role="group" aria-label="媒体类型">
            {(Object.keys(mediaKinds) as MediaKind[]).map(type => {
                const Icon = icons[type];
                return <button key={type} aria-pressed={type === kind} onClick={() => { if (kind !== type) setQuery({ ...query, kind: type, method: undefined }); }}
                    className="flex h-12 items-center gap-1.5 border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:font-semibold aria-pressed:text-foreground">
                    <Icon className="hidden size-4 sm:block" />{mediaKinds[type]}<span className="text-xs font-normal tabular-nums">{page?.counts[type].toLocaleString() ?? "…"}</span>
                </button>;
            })}
            <select aria-label="排序" className="ml-auto h-11 bg-background text-sm text-muted-foreground" value={query.oldest ? "old" : "new"}
                onChange={e => setQuery({ ...query, oldest: e.target.value === "old" })}><option value="new">最新优先</option><option value="old">最早优先</option></select>
        </div>
        <form key={formVersion} className="my-5 space-y-3" onSubmit={submit}>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(9rem,1fr)_minmax(10rem,2fr)_minmax(8rem,1fr)_auto] 2xl:grid-cols-[1fr_2fr_1fr_auto_auto_auto_auto]">
                <UserFilter users={filters.users} value={query.userId} change={userId => setQuery({ ...query, userId })} />
                <Input name="keyword" aria-label="搜索提示词或朗读文本" className="h-11" type="search" defaultValue={query.keyword} placeholder="提示词或朗读文本" />
                <select name="model" className={control} defaultValue={query.model} aria-label="生成模型"><option value="">全部模型</option>
                    {filters.models.map(model => <option key={model}>{model}</option>)}</select>
                <select name="source" aria-label="模型来源" className={control} defaultValue={query.source}><option value="">全部来源</option><option value="platform">平台模型</option><option value="personal">个人渠道</option></select>
                <Button type="button" variant="outline" className="h-11" aria-expanded={more} onClick={() => setMore(!more)}><SlidersHorizontal />{more ? "收起" : "更多筛选"}{advanced || ""}</Button>
                <Button type="submit" className="h-11"><Search />查询</Button>
                <Button type="button" variant="ghost" className="h-11" onClick={reset}><X />清除筛选</Button>
            </div>
            <div className={more ? "grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1.5" : "hidden"}>
                <label>起始时间<input type="datetime-local" className={control} name="from" defaultValue={formatDate(query.from)} /></label>
                <label>截止时间（不含）<input type="datetime-local" className={control} name="to" defaultValue={formatDate(query.to)} /></label>
                <label>任务 ID<Input name="taskId" className="h-11" defaultValue={query.taskId} placeholder="完整任务编号" /></label>
                <label>生成入口<select className={control} name="entry" defaultValue={query.entry}><option value="">全部入口</option><option value="canvas">画布</option><option value="create">独立创作</option></select></label>
                <label>生成方式<select key={kind} className={control} name="method" defaultValue={query.method}><option value="">全部方式</option>
                    {Object.entries(resultMethods[kind]).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                <label>复核状态<select className={control} name="review" defaultValue={query.review}><option value="">全部状态</option><option value="none">未复核</option>
                    {Object.entries(reviewStates).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
            </div>
        </form>
        {(error || filterError) && <p role="alert" className="mb-5 text-sm text-destructive">{error || filterError}</p>}
        {loading && !page && <div role="status" aria-label="正在读取生成结果" className="grid animate-pulse grid-cols-2 gap-4 md:grid-cols-4 motion-reduce:animate-none">
            {[0,1,2,3].map(i => <div key={i} className={`rounded-lg bg-muted ${audio ? "col-span-full h-20" : "aspect-square"}`} />)}
        </div>}
        {page && !items.length && <div className="grid justify-items-center gap-3 py-20 text-sm text-muted-foreground">
            <Images className="size-8" />当前条件下没有已归档的{mediaKinds[kind]}<Button variant="link" onClick={reset}>清除筛选</Button>
        </div>}
        <div className={audio ? "divide-y border-y" : `grid gap-x-4 gap-y-7 ${kind === "image" ? "grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5" : "sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"}`}>
            {items.map((item, index) => {
                const open = () => { opener.current = document.activeElement as HTMLElement; setPlaying(undefined); setActive(index); };
                const review = item.review && item.review !== "verified" ? reviewStates[item.review] : null;
                const cover = <Cover item={item} open={open} playing={playing === item.id} play={() => setPlaying(item.id)} />;
                return <article key={item.id} className={audio ? "grid min-w-0 items-center gap-4 py-5 md:grid-cols-[1fr_20rem_auto]" : "min-w-0"}>
                    {!audio && cover}
                    <div className="min-w-0 text-sm">
                        <button onClick={open} className={`block w-full text-left hover:underline ${audio ? "" : "mt-3"}`}>
                            <span className="line-clamp-2 min-h-10 break-all leading-5">{item.prompt || "查看生成详情"}</span>
                        </button>
                        <p className="mt-1.5 flex gap-1 text-xs text-muted-foreground"><span className="truncate" title={item.model}>{item.model}</span>
                            <span className="shrink-0">· {method(item)} · {item.projectId ? "画布" : "独立创作"}</span></p>
                        {audio && <p className="mt-1 text-xs text-muted-foreground">{[item.options.voice, item.options.speed && `${item.options.speed} 倍速`, item.mime].filter(Boolean).join(" · ")}</p>}
                        <div className="mt-1 flex items-center gap-2 text-xs">
                            <button className="min-w-0 truncate py-1.5 font-medium hover:underline" title="只看该用户" onClick={() => userResults(item.userId)}>{item.username}</button>
                            <time className="shrink-0 text-muted-foreground" dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()}>{timestamp.format(new Date(item.createdAt))}</time>
                            {!audio && <button className="ml-auto shrink-0 py-1.5 hover:underline" onClick={open}>详情</button>}
                        </div>
                        {(review || item.status !== "completed") && <p className="text-xs font-medium">{[review, item.status !== "completed" && taskStates[item.status]].filter(Boolean).join(" · ")}</p>}
                    </div>
                    {audio && <div className="flex items-center justify-between gap-3 md:contents"><div className="min-w-0 flex-1">{cover}</div><Button variant="ghost" onClick={open}>查看详情</Button></div>}
                </article>;
            })}
        </div>
        {page?.next && <div className="mt-8 text-center"><Button variant="outline" disabled={loading} onClick={() => void load(page.next!)}>{loading ? "正在读取…" : "加载更多"}</Button></div>}
        {active !== undefined && items[active] && <ResultDialog item={items[active]} trigger={opener.current} filter={() => userResults(items[active].userId)}
            close={() => { request.current?.abort(); setLoading(false); setActive(undefined); }}
            locate={id => { const index = items.findIndex(item => item.id === id); if (index >= 0) setActive(index); }}
            previous={active > 0 ? () => setActive(active - 1) : undefined}
            next={active + 1 < items.length ? () => setActive(active + 1) : page?.next && !loading ? () => void load(page.next!, true) : undefined} />}
    </main>;
}
