import { useEffect,useState,type FormEvent } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { recoveryActions, type GenerationSummary, type RecoveryList } from "@infinite-canvas/shared/wayvia";
import { canvasApi,errorMessage } from "@/lib/canvas-api";

const path = "/admin/queues/recovery";
export function RecoveryDialog({tasks,close}:{tasks:GenerationSummary[];close:(changed:boolean)=>void}) {
    const [report,setReport] = useState<RecoveryList>();
    const [error,setError] = useState("");
    const [pending,setPending] = useState(false);
    const [submitted,setSubmitted] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        void canvasApi<RecoveryList>(`${path}/preview`,{ids:tasks.map(task => task.id)},controller.signal)
            .then(setReport,reason => {if (!controller.signal.aborted) setError(errorMessage(reason));});
        return () => controller.abort();
    },[]);
    const eligible = report?.items.filter(row => row.action) ?? [];
    async function apply(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!eligible.length || pending || submitted) return;
        setPending(true);
        setError("");
        try {
            const items = eligible.map(({id,action,stamp}) => ({id,action,stamp}));
            const result = await canvasApi<RecoveryList>(path,{items,password:new FormData(event.currentTarget).get("password")});
            const updated = new Map(result.items.map(item => [item.id,item]));
            setReport({requestId:result.requestId,items:report!.items.map(item => updated.get(item.id) ?? item)});
            setSubmitted(true);
        } catch (reason) {setError(errorMessage(reason));}
        finally {setPending(false);}
    }
    return <Dialog open onOpenChange={open => {if (!open && !pending) close(submitted);}}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
                <DialogTitle>{submitted ? "恢复处理清单" : "批量恢复预览"}</DialogTitle>
                <DialogDescription>仅继续查询已有视频或补归档。提交后由执行器处理，不会重新生成。实际结果请在任务详情核对。</DialogDescription>
            </DialogHeader>
            {!report && !error && <p role="status">正在检查所选任务…</p>}
            {report && <>
                <p className="text-sm">{submitted ? "已安排" : "可恢复"} {eligible.length} 项，跳过 {report.items.length-eligible.length} 项</p>
                <ol className="max-h-[40dvh] divide-y overflow-y-auto border-y text-sm">
                    {report.items.map(item => {
                        const task = tasks.find(row => row.id===item.id)!;
                        return <li key={item.id} className="grid gap-2 py-3 sm:grid-cols-[1fr_auto] sm:items-center">
                            <div className="min-w-0">
                                <p className="truncate font-medium">{task.username} · {task.model}</p>
                                <a className="break-all text-xs text-muted-foreground underline" href={`/admin/tasks/${task.id}`} target="_blank" rel="noopener noreferrer">{task.id}</a>
                            </div>
                            <span className={item.skip ? "text-muted-foreground" : ""}>{item.action ? recoveryActions[item.action] : item.skip}</span>
                        </li>;
                    })}
                </ol>
                {!submitted && eligible.length>0 && <form onSubmit={apply} className="grid gap-3 text-sm sm:grid-cols-[1fr_auto] sm:items-end">
                    <label className="grid gap-2">管理员密码<Input type="password" name="password" autoComplete="current-password" required /></label>
                    <Button disabled={pending}>{pending ? "正在核对…" : `确认恢复 ${eligible.length} 项`}</Button>
                </form>}
                {submitted && <p className="break-all text-xs text-muted-foreground">审计请求 ID · {report.requestId}</p>}
                {(submitted || !eligible.length) && <Button onClick={() => close(submitted)}>返回任务列表</Button>}
            </>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </DialogContent>
    </Dialog>;
}
