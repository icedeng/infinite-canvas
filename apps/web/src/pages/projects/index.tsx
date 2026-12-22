import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, FolderOpen, Plus, Trash2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { ProjectList, ProjectSummary } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

export function ProjectsPage() {
    const [items, setItems] = useState<ProjectSummary[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [action, setAction] = useState<"create" | ProjectSummary>();

    async function load(after?: string) {
        setLoading(true);
        setError("");
        try {
            const params = new URLSearchParams({ count: "24" });
            if (after) params.set("after", after);
            const page = await canvasApi<ProjectList>(`/projects?${params}`);
            setItems(previous => after ? previous.concat(page.items) : page.items);
            setNext(page.next);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setLoading(false); }
    }
    useEffect(() => { void load(); }, []);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!action || pending) return;
        setPending(true);
        setError("");
        try {
            if (action === "create") {
                const title = String(new FormData(event.currentTarget).get("title")).trim() || "未命名画布";
                const id = crypto.randomUUID();
                const now = new Date().toISOString();
                const document = { id, title, schemaVersion: 1, createdAt: now, updatedAt: now, nodes: [], connections: [] };
                await canvasApi(`/projects/${id}`, { document, revision: null });
                location.assign(`/canvas/${id}`);
            } else {
                await canvasApi(`/projects/${action.id}/delete`, { revision: action.revision });
                setItems(previous => previous.filter(item => item.id !== action.id));
                setAction(undefined);
            }
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }

    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">我的画布</h1>
            <Button className="h-11" onClick={() => { setError(""); setAction("create"); }}><Plus />新建画布</Button>
        </div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">在画布设置中配置个人渠道。保存后可在其他设备继续编辑，管理员可以查看生成任务和输出。</p>
        <a href="/history" className="mt-3 inline-flex items-center gap-2 text-sm underline underline-offset-4">查看媒体生成记录<ArrowRight className="size-4" /></a>
        {!action && error && <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 text-destructive">{error}<Button variant="outline" onClick={() => void load()}>重新加载</Button></div>}
        <ul className="mt-7 divide-y border-t">
            {items.map(item => <li key={item.id} className="flex items-center gap-3">
                <a href={`/canvas/${item.id}`} className="group flex min-w-0 flex-1 items-center gap-4 py-5 hover:text-primary focus-visible:outline-ring">
                    <div className="min-w-0 flex-1">
                        <h2 className="truncate font-medium">{item.title || "未命名画布"}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">{item.nodeCount} 个节点 · {new Date(item.updatedAt).toLocaleString("zh-CN")} 更新</p>
                    </div>
                    <ArrowRight className="size-4 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
                </a>
                <Button variant="ghost" size="icon" className="size-11 text-muted-foreground hover:text-destructive" aria-label={`删除画布 ${item.title}`} onClick={() => { setError(""); setAction(item); }}><Trash2 /></Button>
            </li>)}
        </ul>
        {!items.length && !loading && !error && <div className="flex flex-col items-center gap-3 py-20 text-muted-foreground">
            <FolderOpen className="size-9" aria-hidden /><p>还没有画布。新建一张，开始创作。</p>
        </div>}
        {loading ? <p role="status" className="py-8 text-center text-muted-foreground">正在读取画布…</p>
            : next && <Button variant="outline" className="mx-auto mt-6 flex" onClick={() => void load(next)}>加载更多</Button>}
        {action && <Dialog open onOpenChange={open => { if (!open && !pending) { setAction(undefined); setError(""); } }}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{action === "create" ? "新建画布" : "删除画布"}</DialogTitle>
                    <DialogDescription className="break-all">{action === "create" ? "可在编辑时修改名称。" : `从当前账号的所有设备移除「${action.title}」，已上传的文件仍会保留。`}</DialogDescription>
                </DialogHeader>
                <form className="grid gap-4" onSubmit={submit}>
                    {action === "create" && <label className="grid gap-2">画布名称<Input name="title" placeholder="未命名画布" /></label>}
                    {error && <p role="alert" className="text-destructive">{error}</p>}
                    <div className="flex justify-end gap-2">
                        <Button type="button" disabled={pending} variant="ghost" onClick={() => { setAction(undefined); setError(""); }}>取消</Button>
                        <Button disabled={pending} variant={action === "create" ? "default" : "destructive"}>{pending ? "正在处理…" : action === "create" ? "创建并打开" : "确认删除"}</Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>}
    </main>;
}
