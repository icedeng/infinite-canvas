import { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { reviewStates, taskKinds, taskStates, type PersonalTask } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

export function GenerationHistory() {
    const filters = new URLSearchParams(location.search);
    const [rows,setRows] = useState<PersonalTask[]>([]);
    const [thumbnails,setThumbnails] = useState<Record<string,string>>({});
    const [mediaEnabled,setMediaEnabled] = useState(false);
    const [next,setNext] = useState<string | null>(null);
    const [pending,setPending] = useState(false);
    const [error,setError] = useState("");
    const [action,setAction] = useState<{ task: PersonalTask; resume: boolean }>();
    const [preview,setPreview] = useState<{ url: string; mime: string } | { text:string }>();
    async function load(before?: string) {
        setPending(true);
        setError("");
        try {
            const query = new URLSearchParams({ count:"24" });
            if (before) query.set("before",before);
            for (const key of ["project","kind","from","to"]) {
                const value = filters.get(key)?.trim();
                if (value) query.set(key,(key==="from" || key==="to") && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : value);
            }
            const page = await canvasApi<{ items: PersonalTask[]; next: string | null; mediaEnabled:boolean }>(`/history?${query}`);
            setMediaEnabled(page.mediaEnabled);
            setRows(previous => before ? previous.concat(page.items) : page.items);
            setNext(page.next);
            const ids = page.items.flatMap(task => task.outputs.flatMap(item => item.previewId && item.review !== "restricted" ? [item.previewId] : []));
            const urls = ids.length ? await canvasApi<Record<string,string>>("/assets/read-urls", { ids }).catch(() => ({})) : {};
            setThumbnails(previous => before ? { ...previous, ...urls } : urls);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(); },[]);
    async function control() {
        if (!action?.task.taskId) return;
        setPending(true);
        setError("");
        try {
            await canvasApi(`/tasks/${action.task.taskId}/${action.resume ? "resume" : "cancel"}`,{});
            setAction(undefined);
            await load();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    async function open(task:PersonalTask,{ id,mime }: PersonalTask["outputs"][number]) {
        setPending(true);
        setError("");
        try {
            if (mime===null) {
                setPreview(await canvasApi<{text:string}>(`/history/${task.id}/outputs/${id}`));
                return;
            }
            const urls = await canvasApi<Record<string,string>>("/assets/read-urls",{ ids: [id] });
            setPreview({ url: urls[id], mime });
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <a className="inline-flex items-center gap-2 text-sm hover:underline" href="/canvas"><ArrowLeft className="size-4" />我的画布</a>
        <div className="mt-5 flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">我的生成记录</h1>
            <Button variant="ghost" disabled={pending} onClick={() => void load()}><RefreshCw />刷新</Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">关页后已受理的媒体任务继续处理。文本和聊天回复可能中断，已保存的结果可在这里查看。</p>
        <p className="mt-1 text-sm text-muted-foreground">管理员可查看各任务的本轮聊天输入、提示词、朗读文本、参考图和生成结果。</p>
        <form action="/history" className="my-6 grid grid-cols-2 items-end gap-3 lg:grid-cols-[1fr_1.4fr_1.4fr_auto]">
            <label className="col-span-2 grid gap-1.5 text-sm lg:col-span-1">生成类型
                <select name="kind" defaultValue={filters.get("kind") ?? ""} className="h-11 rounded-md border bg-background px-2">
                    <option value="">全部</option>
                    {Object.entries(taskKinds).map(([kind,title]) => <option key={kind} value={kind}>{title}</option>)}
                </select>
            </label>
            {["from","to"].map(name => <label key={name} className="grid min-w-0 gap-1.5 text-sm">{name==="from" ? "起始时间" : "截止时间（不含）"}
                <Input name={name} type="datetime-local" className="h-11 min-w-0" defaultValue={filters.get(name) ?? ""} />
            </label>)}
            <div className="col-span-2 flex flex-wrap gap-2 lg:col-span-1">
                <Button className="h-11" disabled={pending}><Search />查询</Button>
                <Button className="h-11" variant="ghost" asChild><a href="/history">清除筛选</a></Button>
            </div>
            {filters.get("project") && <div className="col-span-full break-words text-sm text-muted-foreground">
                <input type="hidden" name="project" value={filters.get("project")!} />
                仅查看画布「{rows[0]?.projectTitle || filters.get("project")}」
            </div>}
        </form>
        {!action && error && <p role="alert" className="mt-5 text-destructive">{error}</p>}
        {pending && !rows.length && <p role="status">正在读取生成记录…</p>}
        <ul className="mt-6 divide-y border-y">
            {rows.map(task => <li key={task.id} className="grid gap-3 py-5 sm:grid-cols-[1fr_auto]">
                <div className="min-w-0">
                    <h2 className="truncate font-medium">{task.platform ? "平台" : "个人"} · {taskKinds[task.kind]} · {task.model} · {task.suspended && ["queued","waiting"].includes(task.status) ? "已暂停" : taskStates[task.status]}</h2>
                    <p className="mt-1 break-words text-sm text-muted-foreground">{new Date(task.createdAt).toLocaleString("zh-CN")} · {!task.projectId ? <a className="underline" href="/create/history">独立创作</a> : task.projectDeleted
                        ? `${task.projectTitle}（已删除）` : <a className="underline" href={`/canvas/${encodeURIComponent(task.projectId)}`}>{task.projectTitle || "未命名画布"}</a>}</p>
                    {task.projectId && !filters.get("project") && <a className="mt-1 inline-block text-sm hover:underline" href={`/history?${new URLSearchParams([...filters,["project",task.projectId]])}`}>只看此画布</a>}
                    {!task.outputs.length && task.status==="completed" && <p className="mt-2 text-sm text-muted-foreground">本次调用没有留存可查看的结果。</p>}
                    {task.problem && <p className="mt-2 text-sm text-destructive">{task.problem}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {task.outputs.map(item => <Button key={item.id} disabled={pending || item.review==="restricted"} variant="outline" className={item.previewId ? "h-auto p-1.5 pr-3" : undefined} onClick={() => void open(task,item)}>
                        {item.previewId && item.review !== "restricted" && thumbnails[item.previewId] && <img key={thumbnails[item.previewId]}
                            src={thumbnails[item.previewId]} alt="" referrerPolicy="no-referrer" className="size-12 rounded object-contain"
                            onError={event => { event.currentTarget.hidden = true; }} />}
                        结果 {item.ordinal+1} · {item.review ? reviewStates[item.review] : "查看"}
                    </Button>)}
                    {mediaEnabled && task.taskId && task.suspended && ["queued","waiting","partial","archive_failed"].includes(task.status) && <Button disabled={pending} onClick={() => setAction({ task,resume: true })}>{task.status === "queued" ? "继续排队" : task.status === "waiting" ? "继续查询" : "补归档"}</Button>}
                    {mediaEnabled && task.taskId && ["queued","running","waiting"].includes(task.status) && <Button disabled={pending} variant="ghost" onClick={() => setAction({ task,resume: false })}>取消任务</Button>}
                </div>
            </li>)}
        </ul>
        {!pending && !rows.length && !error && <p className="py-12 text-center text-muted-foreground">{filters.size ? "当前筛选条件下没有生成记录。" : "还没有生成记录。"}</p>}
        {next && <Button variant="outline" disabled={pending} className="mx-auto mt-6 flex" onClick={() => void load(next)}>加载更多</Button>}
        {action && <Dialog open onOpenChange={open => { if (!open && !pending) setAction(undefined); }}>
            <DialogContent>
                <DialogHeader><DialogTitle>{action.resume ? "恢复任务" : "取消任务"} · {action.task.model}</DialogTitle>
                    <DialogDescription>{action.resume ? action.task.status === "queued" ? "恢复排队后将向原渠道提交生成请求，可能计费。" : "仅查询已有任务或补归档，不会重新生成。"
                        : "将停止本地处理。已下发的任务仍可能在上游运行并计费。"}</DialogDescription>
                </DialogHeader>
                {error && <p role="alert" className="text-destructive">{error}</p>}
                <Button disabled={pending} onClick={() => void control()}>{action.resume ? "确认恢复" : "确认取消任务"}</Button>
            </DialogContent>
        </Dialog>}
        {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(undefined); }}>
            <DialogContent className="sm:max-w-3xl">
                <DialogHeader><DialogTitle>生成结果</DialogTitle><DialogDescription>{"text" in preview ? "已保存的回复正文" : `${preview.mime} · 链接过期后请重新打开。`}</DialogDescription></DialogHeader>
                {"text" in preview ? <div className="max-h-[65vh] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-7">{preview.text}</div>
                    : preview.mime.startsWith("image/") ? <img src={preview.url} alt="生成图片" referrerPolicy="no-referrer" className="mx-auto max-h-[70vh] max-w-full" />
                    : preview.mime.startsWith("video/") ? <video className="max-h-[70vh] w-full" controls src={preview.url} /> : <audio className="w-full" controls src={preview.url} />}
            </DialogContent>
        </Dialog>}
    </main>;
}
