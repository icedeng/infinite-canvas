import { useEffect, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Search, Star } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { ManagedPrompt, ManagedPromptPage, PromptReview } from "@infinite-canvas/shared/prompt-data";
import type { SourceDirectory } from "@infinite-canvas/shared/prompt-sources";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/prompts";
const labels = { normal: "已上架", featured: "精选", hidden: "已下架" };
const count = 20;
const select = "h-10 min-w-0 rounded-md border bg-background px-2 text-sm";

export function PromptsPage() {
    const [sources, setSources] = useState<SourceDirectory>();
    const [filters, setFilters] = useState({ source: new URLSearchParams(location.search).get("source") ?? "", keyword: "", state: "all", offset: 0 });
    const [page, setPage] = useState<ManagedPromptPage>();
    const [detail, setDetail] = useState<ManagedPrompt>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [saveError, setSaveError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        const params = new URLSearchParams({ ...filters, count: String(count), offset: String(filters.offset) });
        setPage(undefined);
        setError("");
        void Promise.all([
            canvasApi<ManagedPromptPage>(`${path}?${params}`, undefined, controller.signal),
            canvasApi<SourceDirectory>("/admin/prompt-sources", undefined, controller.signal),
        ]).then(([data, directory]) => {
            if (controller.signal.aborted) return;
            setSources(directory);
            if (!data.items.length && filters.offset) setFilters({ ...filters, offset: 0 });
            else setPage(data);
        }, reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
        return () => controller.abort();
    }, [filters]);

    async function review(state: PromptReview) {
        if (!detail) return;
        setBusy(true);
        setSaveError("");
        try {
            await canvasApi(path, { key: detail.key, version: detail.version, state });
            setDetail(undefined);
            setFilters({ ...filters });
        } catch (reason) { setSaveError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    return <main className="mx-auto max-w-6xl space-y-6 p-5 sm:p-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <div><h1 className="text-2xl font-semibold">提示词管理</h1>
                <p className="mt-2 text-sm text-muted-foreground">保留各来源的署名与出处。相同正文共享精选和上下架设置，成员搜索只展示一条。</p></div>
            <Button asChild variant="outline"><a href="/admin/prompt-sources"><BookOpen />管理来源</a></Button>
        </header>
        <form className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto]" onSubmit={event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            setFilters({ keyword: String(form.get("keyword")), source: String(form.get("source")), state: String(form.get("state")), offset: 0 });
        }}>
            <Input name="keyword" placeholder="搜索标题、正文、作者或标签" aria-label="搜索提示词" />
            <select className={select} aria-label="提示词来源" name="source" key={sources ? "loaded" : "loading"} defaultValue={filters.source}>
                <option value="">全部来源</option>
                {sources?.entries.map(({ source }) => <option key={source.id} value={source.id}>{source.name}</option>)}
            </select>
            <select className={select} name="state" aria-label="内容状态">
                <option value="all">全部状态</option><option value="duplicates">重复内容</option>
                {Object.entries(labels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <Button disabled={!sources && !error}><Search />查询</Button>
        </form>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!page && !error && <p role="status">正在读取提示词…</p>}
        {page && <>
            <div className="flex items-center justify-between text-sm tabular-nums">
                <span>{page.total ? `第 ${filters.offset + 1}–${filters.offset + page.items.length} 条，共 ${page.total} 条` : "暂无符合条件的提示词"}</span>
                <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={!filters.offset} onClick={() => setFilters({ ...filters, offset: filters.offset - count })}><ChevronLeft />上一页</Button>
                    <Button variant="outline" size="sm" disabled={filters.offset + count >= page.total} onClick={() => setFilters({ ...filters, offset: filters.offset + count })}>下一页<ChevronRight /></Button>
                </div>
            </div>
            <div className="divide-y border-y">{page.items.map(row => <button key={`${row.sourceId}:${row.item.id}`} type="button"
                className="flex w-full items-center gap-4 px-2 py-4 text-left hover:bg-muted/50" onClick={() => { setDetail(row); setSaveError(""); }}>
                {row.item.coverUrl && <img loading="lazy" referrerPolicy="no-referrer" className="size-16 rounded-md object-cover" alt="" src={row.item.coverUrl} />}
                <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{row.item.title}</p>
                    <p className="my-1 truncate text-sm text-muted-foreground">{row.item.prompt}</p>
                    <p className="text-xs text-muted-foreground">{row.name}{!row.enabled && "（来源已停用）"} · {row.item.author || "未署名"}{row.copies > 1 && ` · ${row.copies} 条同文`}</p>
                </div>
                <span className="flex shrink-0 items-center gap-1 text-sm">{row.state === "featured" && <Star className="size-4 fill-current" />}{labels[row.state]}</span>
                <ChevronRight className="size-4 text-muted-foreground" />
            </button>)}</div>
        </>}
        <Dialog open={!!detail} onOpenChange={open => { if (!open && !busy) setDetail(undefined); }}>
            {detail && <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-2xl">
                <DialogHeader><DialogTitle className="pr-6">{detail.item.title}</DialogTitle>
                    <DialogDescription>{detail.name} · {detail.item.author || "未署名"} · {detail.license}</DialogDescription></DialogHeader>
                <a className="text-sm underline" href={detail.item.sourceUrl || detail.homepage} target="_blank" rel="noreferrer">查看原始出处</a>
                {detail.item.coverUrl && <img src={detail.item.coverUrl} className="max-h-56 w-full object-contain" referrerPolicy="no-referrer" alt="" />}
                <p className="max-h-[35vh] overflow-auto whitespace-pre-wrap break-words text-sm leading-6" tabIndex={0}>{detail.item.prompt}</p>
                <p className="text-sm text-muted-foreground">当前{labels[detail.state]}，操作会应用到全部 {detail.copies} 条相同正文。已停用的来源仍不可见。</p>
                {saveError && <p role="alert" className="text-destructive">{saveError}</p>}
                <div className="flex justify-end gap-2">
                    {detail.state !== "hidden" && <Button disabled={busy} variant="destructive" onClick={() => void review("hidden")}>下架</Button>}
                    {detail.state !== "normal" && <Button disabled={busy} variant="outline" onClick={() => void review("normal")}>{detail.state === "featured" ? "取消精选" : "重新上架"}</Button>}
                    {detail.state === "normal" && <Button disabled={busy} onClick={() => void review("featured")}><Star />设为精选</Button>}
                </div>
            </DialogContent>}
        </Dialog>
    </main>;
}
