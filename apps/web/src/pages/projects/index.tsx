import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Download, FolderOpen, Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { ProjectList, ProjectSummary } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

type WorkSummary = { id: string; title: string; owner: string; updatedAt: string };
export function ProjectsPage({ userId, readOnly }: { userId: string; readOnly: boolean }) {
    const fileInput = useRef<HTMLInputElement>(null);
    const [works,setWorks] = useState<WorkSummary[]>([]);
    const [notice,setNotice] = useState("");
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
            if (!after) setWorks(await canvasApi<WorkSummary[]>("/works?summary=1"));
            setItems(previous => after ? previous.concat(page.items) : page.items);
            setNext(page.next);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setLoading(false); }
    }
    useEffect(() => { void load(); }, []);

    async function transfer(input: File | { id: string; title: string; kind: "canvas" | "work" }) {
        setPending(true);
        setError("");
        setNotice(input instanceof File ? "正在校验并导入作品包…" : "正在整理作品与附件…");
        try {
            const { importBundle,exportBundle } = await import("@/lib/cloud-archive");
            if (input instanceof File) {
                const count = await importBundle(userId,input);
                await load();
                setNotice(`已导入 ${count} 部作品，原有作品未改动。`);
            } else {
                const url = URL.createObjectURL(await exportBundle(userId,input.id,input.kind));
                const link = document.createElement("a");
                link.href = url;
                link.download = `${input.title.replace(/[\\/:*?"<>|]/g,"_") || "作品"}.zip`;
                link.click();
                requestAnimationFrame(() => URL.revokeObjectURL(url));
                setNotice("已发起下载。作品包可能包含聊天内容和私人附件，请妥善保管。");
            }
        } catch (reason) {
            setNotice("");
            setError(reason instanceof Error && reason.message.startsWith("已导入") ? reason.message : "操作未完成，请检查作品包格式和附件访问权限。");
        } finally { setPending(false); }
    }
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
        <div className="flex flex-wrap items-center gap-3">
            <h1 className="mr-auto text-2xl font-semibold tracking-tight">我的画布</h1>
            <input hidden ref={fileInput} type="file" accept=".zip" onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void transfer(file);
            }} />
            <Button variant="outline" className="h-11" disabled={pending || readOnly} onClick={() => fileInput.current?.click()}><Upload />导入作品包</Button>
            <Button disabled={pending || readOnly} className="h-11" onClick={() => { setError(""); setAction("create"); }}><Plus />新建画布</Button>
        </div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">在<a href="/channels" className="underline underline-offset-4">个人渠道</a>中配置模型。保存后可在其他设备继续编辑，管理员可以查看生成任务和输出。</p>
        <a href="/history" className="mt-3 inline-flex items-center gap-2 text-sm underline underline-offset-4">查看媒体生成记录<ArrowRight className="size-4" /></a>
        <a href="/usage" className="ml-5 mt-3 inline-flex items-center gap-2 text-sm underline underline-offset-4">我的用量<ArrowRight className="size-4" /></a>
        <a href="/works" className="ml-5 mt-3 inline-flex items-center gap-2 text-sm underline underline-offset-4">独立作品编辑器<ArrowRight className="size-4" /></a>
        {notice && <p className="mt-4 text-sm text-muted-foreground" role="status">{notice}</p>}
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
                <Button disabled={pending} variant="ghost" size="icon" className="size-11" aria-label={`导出画布 ${item.title} 及聊天附件`} title="导出作品包（含聊天和附件）" onClick={() => void transfer({ ...item,kind: "canvas" })}><Download /></Button>
                <Button disabled={pending || readOnly} variant="ghost" size="icon" className="size-11 text-muted-foreground hover:text-destructive" aria-label={`删除画布 ${item.title}`} onClick={() => { setError(""); setAction(item); }}><Trash2 /></Button>
            </li>)}
        </ul>
        {!items.length && !loading && !error && <div className="flex flex-col items-center gap-3 py-20 text-muted-foreground">
            <FolderOpen className="size-9" aria-hidden /><p>还没有画布。新建一张，开始创作。</p>
        </div>}
        {loading ? <p role="status" className="py-8 text-center text-muted-foreground">正在读取画布…</p>
            : next && <Button variant="outline" className="mx-auto mt-6 flex" onClick={() => void load(next)}>加载更多</Button>}
        {works.length > 0 && <section className="mt-9">
            <h2 className="text-lg font-semibold">独立作品</h2>
            <p className="mt-2 text-sm text-muted-foreground">这里保留作品与附件，导入作品包不会安装或运行插件。</p>
            <ul className="mt-4 divide-y border-y">{works.map(work => <li key={work.id} className="flex items-center justify-between gap-3 py-4">
                <a href={`/works?id=${encodeURIComponent(work.id)}`} className="min-w-0 flex-1 hover:underline"><p className="truncate font-medium">{work.title}</p><p className="truncate text-sm text-muted-foreground">{work.owner} · {new Date(work.updatedAt).toLocaleString("zh-CN")}</p></a>
                <Button disabled={pending} variant="ghost" onClick={() => void transfer({ ...work,kind: "work" })}><Download />导出</Button>
            </li>)}</ul>
        </section>}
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
                        <Button disabled={pending || readOnly} variant={action === "create" ? "default" : "destructive"}>{pending ? "正在处理…" : action === "create" ? "创建并打开" : "确认删除"}</Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>}
    </main>;
}
