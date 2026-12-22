import { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { reviewStates, taskStates, type PersonalTask } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

export function MediaHistory() {
    const [rows,setRows] = useState<PersonalTask[]>([]);
    const [next,setNext] = useState<string | null>(null);
    const [pending,setPending] = useState(false);
    const [error,setError] = useState("");
    const [action,setAction] = useState<{ task: PersonalTask; resume: boolean }>();
    const [preview,setPreview] = useState<{ url: string; mime: string }>();
    async function load(before?: string) {
        setPending(true);
        setError("");
        try {
            const page = await canvasApi<{ items: PersonalTask[]; next: string | null }>(`/tasks?count=24${before ? `&before=${before}` : ""}`);
            setRows(previous => before ? previous.concat(page.items) : page.items);
            setNext(page.next);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(); },[]);
    async function control() {
        if (!action) return;
        setPending(true);
        setError("");
        try {
            await canvasApi(`/tasks/${action.task.taskId}/${action.resume ? "resume" : "cancel"}`,{});
            setAction(undefined);
            await load();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    async function open({ id,mime }: PersonalTask["outputs"][number]) {
        setPending(true);
        setError("");
        try {
            const urls = await canvasApi<Record<string,string>>("/assets/read-urls",{ ids: [id] });
            setPreview({ url: urls[id], mime });
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <a className="inline-flex items-center gap-2 text-sm hover:underline" href="/canvas"><ArrowLeft className="size-4" />我的画布</a>
        <div className="mt-5 flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">媒体生成记录</h1>
            <Button variant="ghost" disabled={pending} onClick={() => void load()}><RefreshCw />刷新</Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">关页后已受理的任务继续处理。重新打开画布时，只有仍匹配原任务的节点会接收结果。</p>
        {!action && error && <p role="alert" className="mt-5 text-destructive">{error}</p>}
        <ul className="mt-6 divide-y border-y">
            {rows.map(task => <li key={task.id} className="grid gap-3 py-5 sm:grid-cols-[1fr_auto]">
                <div className="min-w-0">
                    <h2 className="truncate font-medium">{task.model} · {task.suspended && ["queued","waiting"].includes(task.status) ? "已暂停" : taskStates[task.status]}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{new Date(task.createdAt).toLocaleString("zh-CN")} · <a className="underline" href={`/canvas/${task.projectId}`}>打开画布</a></p>
                    {task.problem && <p className="mt-2 text-sm text-destructive">{task.problem}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {task.outputs.map(item => <Button key={item.id} disabled={pending || item.review==="restricted"} variant="outline" onClick={() => void open(item)}>
                        结果 {item.ordinal+1} · {item.review ? reviewStates[item.review] : "查看"}
                    </Button>)}
                    {task.suspended && <Button disabled={pending} onClick={() => setAction({ task,resume: true })}>{task.status === "queued" ? "继续排队" : task.status === "waiting" ? "继续查询" : "补归档"}</Button>}
                    {["queued","running","waiting"].includes(task.status) && <Button disabled={pending} variant="ghost" onClick={() => setAction({ task,resume: false })}>取消任务</Button>}
                </div>
            </li>)}
        </ul>
        {!pending && !rows.length && !error && <p className="py-12 text-center text-muted-foreground">还没有媒体生成记录。</p>}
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
                <DialogHeader><DialogTitle>生成结果</DialogTitle><DialogDescription>{preview.mime} · 链接过期后请重新打开。</DialogDescription></DialogHeader>
                {preview.mime.startsWith("image/") ? <img src={preview.url} alt="生成图片" referrerPolicy="no-referrer" className="mx-auto max-h-[70vh] max-w-full" />
                    : preview.mime.startsWith("video/") ? <video className="max-h-[70vh] w-full" controls src={preview.url} /> : <audio className="w-full" controls src={preview.url} />}
            </DialogContent>
        </Dialog>}
    </main>;
}
