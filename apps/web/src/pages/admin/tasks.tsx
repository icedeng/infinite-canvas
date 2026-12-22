import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, Eye, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { GenerationDetail, GenerationOutput, GenerationSummary } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const types = { text: "文本", chat: "画布聊天", image: "图片", video: "视频", audio: "音频" };
const states: Record<string, string> = {
    queued: "排队中", running: "执行中", waiting: "等待上游", archiving: "归档中", completed: "已完成",
    interrupted: "已中断", failed: "失败", cancelled: "已取消", partial: "部分成功", unknown: "待核实", archive_failed: "归档失败",
};
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const layout = "mx-auto w-full max-w-6xl px-5 py-8 sm:px-10 sm:py-12";
type Page = { items: (GenerationSummary & { outputCount: number })[]; next: string | null };

export function TasksPage() {
    const id = location.pathname.split("/")[3];
    if (id) return <TaskDetail id={id} />;
    return <TaskList />;
}

function TaskList() {
    const params = new URLSearchParams(location.search);
    const [page, setPage] = useState<Page>();
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    async function load() {
        setPending(true);
        setError("");
        const query = new URLSearchParams(location.search);
        query.set("count", "30");
        for (const key of ["from", "to"]) {
            const time = query.get(key);
            if (time && Number.isFinite(Date.parse(time))) query.set(key, new Date(time).toISOString());
        }
        try { setPage(await canvasApi<Page>(`/admin/tasks?${query}`)); }
        catch (reason) { setError(errorMessage(reason)); setPage(undefined); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(); }, []);
    function search(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const query = new URLSearchParams();
        for (const [key, field] of new FormData(event.currentTarget)) {
            const value = String(field).trim();
            if (value) query.set(key, value);
        }
        history.replaceState(null, "", `/admin/tasks?${query}`);
        void load();
    }
    const next = new URLSearchParams(params);
    if (page?.next) next.set("before", page.next);
    const first = new URLSearchParams(params);
    first.delete("before");
    return <main className={layout}>
        <h1 className="text-2xl font-semibold tracking-tight">全站任务与结果</h1>
        <p className="mt-2 text-sm text-muted-foreground">查询所有账号保留的生成记录，包含已禁用账号。查看详情和预览结果会记录在操作审计中。</p>
        <form className="my-6 grid grid-cols-2 items-end gap-3 lg:grid-cols-4" onSubmit={search}>
            {Object.entries({ username: "账号", model: "模型 ID", id: "任务 ID" }).map(([name, title]) =>
                <label key={name} className={`grid gap-1.5 text-sm ${name === "id" ? "col-span-2" : ""}`}>{title}
                    <Input name={name} className="h-11" defaultValue={params.get(name) ?? ""} placeholder={`完整${title}`} />
                </label>)}
            {Object.entries({ kind: types, status: states }).map(([name, values]) =>
                <label key={name} className="grid gap-1.5 text-sm">{name === "kind" ? "生成类型" : "任务状态"}
                    <select name={name} defaultValue={params.get(name) ?? ""} className="h-11 rounded-md border bg-background px-2">
                        <option value="">全部</option>
                        {Object.entries(values).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
                    </select>
                </label>)}
            {["from", "to"].map(name => <label key={name} className="grid min-w-0 gap-1.5 text-sm">{name === "from" ? "起始时间" : "截止时间（不含）"}
                <Input type="datetime-local" name={name} defaultValue={params.get(name) ?? ""} className="h-11 min-w-0" />
            </label>)}
            <div className="col-span-2 flex gap-2">
                <Button className="h-11" disabled={pending}><Search />查询</Button>
                <Button variant="ghost" asChild className="h-11"><a href="/admin/tasks">清除筛选</a></Button>
            </div>
        </form>
        {pending && <p role="status">正在读取任务…</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!pending && page && <ul className="divide-y border-y">
            {page.items.map(row => <li key={row.id}>
                <a className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-2 py-4 hover:bg-muted/40 md:grid-cols-[1fr_1fr_11rem_6rem_auto]" href={`/admin/tasks/${row.id}${location.search}`}>
                    <div className="min-w-0"><strong className="block truncate font-medium">{row.username}</strong><span className="text-sm text-muted-foreground">{types[row.kind]} · {row.outputCount} 项结果</span>
                        <p className="truncate text-sm md:hidden">{row.model} · {date(row.createdAt)}</p></div>
                    <div className="hidden min-w-0 md:block"><p className="truncate" title={row.model}>{row.model}</p><p className="truncate text-xs text-muted-foreground" title={row.id}>{row.id}</p></div>
                    <time className="hidden text-sm tabular-nums text-muted-foreground md:block">{date(row.createdAt)}</time>
                    <span className={row.problem ? "text-sm text-destructive" : "text-sm"}>{states[row.status]}</span>
                    <ChevronRight className="size-4" />
                </a>
            </li>)}
            {!page.items.length && <li className="py-12 text-center text-muted-foreground">没有匹配的生成任务</li>}
        </ul>}
        <nav className="mt-5 flex justify-end gap-3" aria-label="任务分页">
            {params.has("before") && <Button variant="outline" asChild><a href={`/admin/tasks?${first}`}>返回首页</a></Button>}
            {page?.next && <Button variant="outline" asChild><a href={`/admin/tasks?${next}`}>下一页</a></Button>}
        </nav>
    </main>;
}

function TaskDetail({ id }: { id: string }) {
    const [data, setData] = useState<GenerationDetail>();
    const [error, setError] = useState("");
    useEffect(() => {
        void canvasApi<GenerationDetail>(`/admin/tasks/${encodeURIComponent(id)}`).then(setData).catch(reason => setError(errorMessage(reason)));
    }, [id]);
    return <main className={layout}>
        <a href={`/admin/tasks${location.search}`} className="inline-flex items-center gap-2 text-sm hover:underline"><ArrowLeft className="size-4" />返回任务列表</a>
        <h1 className="mt-5 text-2xl font-semibold">任务详情</h1>
        {!data ? <p role="status" className="mt-5">{error || "正在读取详情…"}</p> : <>
            <dl className="my-6 grid gap-4 border-y py-6 text-sm sm:grid-cols-2">
                {Object.entries({
                    账号: data.username, 类型: types[data.kind], 模型: data.model, 调用方式: data.scriptId,
                    状态: states[data.status], 任务ID: data.id, 提交时间: date(data.createdAt),
                    结束时间: data.endedAt ? date(data.endedAt) : "尚未结束", 画布ID: data.projectId, 请求ID: data.requestId,
                }).map(([label, value]) => <div key={label} className="grid grid-cols-[5rem_1fr] gap-2">
                    <dt className="text-muted-foreground">{label}</dt><dd className="break-all">{value}</dd>
                </div>)}
            </dl>
            {data.problem && <p className="mb-5 text-destructive">{data.problem}</p>}
            <h2 className="text-lg font-semibold">生成结果 · {data.outputs.length}</h2>
            {data.status === "interrupted" && <p className="mt-2 text-sm text-muted-foreground">生成已中断，以下内容可能不完整。</p>}
            {data.outputs.length ? data.outputs.map(output => <Output key={output.id} taskId={id} output={output} />)
                : <p className="mt-3 text-muted-foreground">当前没有可预览的输出。</p>}
        </>}
    </main>;
}

function Output({ taskId, output }: { taskId: string; output: GenerationOutput }) {
    const [content, setContent] = useState<{ text?: string; url?: string }>();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    async function preview() {
        setPending(true);
        setError("");
        setContent(undefined);
        try { setContent(await canvasApi(`/admin/tasks/${taskId}/outputs/${output.id}/preview`, {})); }
        catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <section className="mt-4 border-t py-4">
        <div className="flex items-center justify-between gap-2">
            <h3>结果 {output.ordinal + 1} · {output.mime ?? "文本"} {output.bytes && `· ${Number(output.bytes).toLocaleString()} 字节`}</h3>
            <Button variant="outline" className="h-11" disabled={pending} onClick={() => void preview()}><Eye />{pending ? "正在授权…" : content ? "重新获取" : "查看结果"}</Button>
        </div>
        {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
        {content?.text !== undefined && <pre className="mt-4 whitespace-pre-wrap break-words font-sans leading-7">{content.text}</pre>}
        {content?.url && <div className="mt-4">
            {output.mime?.startsWith("image/") ? <img className="max-h-[65vh] max-w-full" referrerPolicy="no-referrer" src={content.url} alt={`生成结果 ${output.ordinal + 1}`} />
                : output.mime?.startsWith("video/") ? <video className="max-h-[65vh] max-w-full" controls src={content.url} />
                : <audio controls src={content.url} />}
        </div>}
    </section>;
}
