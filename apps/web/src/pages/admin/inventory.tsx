import { useEffect, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { canvasApi, errorMessage } from "@/lib/canvas-api";
import { stagingStates, type StagingCheck } from "@infinite-canvas/shared/wayvia";

const kinds = { canvas: "画布", work: "独立作品", chat: "聊天会话", library: "素材库" };
const collections = { images: "图片", media: "媒体", previews: "预览", "plugin-files": "插件附件" };
const states = { ready: "有直接引用", unlinked: "无直接引用", pending: "待确认", released: "已取消或过期" };
const checks = { ready: "大小与类型匹配", missing: "未找到原件", mismatch: "原件信息不符" };
const references = { ...kinds, creation: "独立创作", input: "任务输入",output: "任务输出",plugin:"插件业务域" };
type Row = { username: string; id: string; updatedAt: string; bytes: string } & ({
    kind: keyof typeof kinds; items: number; deletedAt: string | null; files: number; revision: number | null; projectId: string | null;
} | {
    collection: keyof typeof collections | null; mime: string; profile: string; state: keyof typeof states;
    links: { kind: keyof typeof references; id: string }[];
});
const select = "h-11 rounded-md border bg-background px-3 text-sm";

export function InventoryPage() {
    const params = new URLSearchParams(location.search);
    const tab = params.get("tab") ?? "works";
    if (tab==="staging") return <StagingHistory />;
    return <InventoryList tab={tab} params={params} />;
}

function InventoryList({ tab,params }:{tab:string;params:URLSearchParams}) {
    const assets = tab === "assets";
    const bin = tab === "bin";
    const [rows,setRows] = useState<Row[]>([]);
    const [more,setMore] = useState(false);
    const [pending,setPending] = useState(true);
    const [error,setError] = useState("");
    const [restore,setRestore] = useState<Extract<Row,{ kind: string }>>();
    const [results,setResults] = useState<Record<string,string>>({});
    const [preview,setPreview] = useState<StagingCheck>();
    async function inspect(assetId:string) {
        setPending(true);
        setError("");
        try { setPreview(await canvasApi<StagingCheck>("/admin/staging/preview",{assetId})); }
        catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    async function remove(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!preview || pending) return;
        setPending(true);
        setError("");
        try {
            const fields = new FormData(event.currentTarget);
            const result = await canvasApi<StagingCheck>(`/admin/staging/${preview.id}/remove`,Object.fromEntries(fields));
            setPreview(result);
            setResults(current => ({ ...current,[preview.assetId]:stagingStates[result.state] }));
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    async function load(offset: number) {
        setPending(true);
        setError("");
        const query = new URLSearchParams({ count: "30", offset: String(offset) });
        for (const key of assets ? ["username","id","collection","state"] : ["username","id","kind"]) {
            const value = params.get(key)?.trim();
            if (value) query.set(key,value);
        }
        if (!assets) query.set("deleted",bin ? "yes" : "no");
        if (bin) query.set("kind","canvas");
        try {
            const data = await canvasApi<{ items: Row[]; more: boolean }>(`/admin/${assets ? "assets" : "workspaces"}?${query}`);
            setRows(previous => offset ? previous.concat(data.items) : data.items);
            setMore(data.more);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(0); },[]);
    async function check(id: string) {
        setPending(true);
        try {
            const { state } = await canvasApi<{ state: keyof typeof checks }>(`/admin/assets/${id}/check`,{});
            setResults(previous => ({ ...previous,[id]: checks[state] }));
        } catch (reason) { setResults(previous => ({ ...previous,[id]: errorMessage(reason) })); }
        finally { setPending(false); }
    }
    async function recover(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!restore || pending) return;
        const { username,id,revision } = restore;
        setPending(true);
        try {
            await canvasApi("/admin/workspaces/restore",{ username,id,revision,password: new FormData(event.currentTarget).get("password") });
            setRestore(undefined);
            await load(0);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <main className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight">作品与资产</h1>
        <nav className="mt-5 flex flex-wrap gap-2 border-b" aria-label="索引分类">
            {Object.entries({ works: "工作区", assets: "资产索引",bin: "画布回收站",staging:"暂存巡检记录" }).map(([key,label]) =>
                <Button variant="ghost" asChild key={key} className="h-11 rounded-none aria-[current=page]:border-b-2 aria-[current=page]:border-primary">
                    <a href={`?tab=${key}&username=${encodeURIComponent(params.get("username") ?? "")}`} aria-current={tab === key ? "page" : undefined}>{label}</a>
                </Button>)}
        </nav>
        <p className="mt-5 text-sm text-muted-foreground">{assets ? "仅显示引用和归档信息。预览文件可能通过原件间接关联，无直接引用不代表可以安全删除。"
            : bin ? "恢复前将核对画布和聊天引用的原件，恢复后仅原账号可打开画布。" : "按作品统计直接引用的文件。同一文件可被多个作品使用。这里不显示画布、聊天或素材正文。"}</p>
        <form method="get" className="my-6 flex flex-wrap gap-2">
            <input type="hidden" name="tab" value={tab} />
            <Input name="username" defaultValue={params.get("username") ?? ""} aria-label="账号全名" placeholder="账号全名" className="h-11 min-w-40 flex-1" />
            <Input name="id" defaultValue={params.get("id") ?? ""} aria-label="查询标识" placeholder={assets ? "资产或引用 ID" : "作品、画布或会话 ID"} className="h-11 min-w-48 flex-1" />
            {!bin && <select className={select} name={assets ? "collection" : "kind"} aria-label="类型" defaultValue={params.get(assets ? "collection" : "kind") ?? ""}>
                <option value="">全部类型</option>
                {Object.entries(assets ? collections : kinds).map(([key,value]) => <option value={key} key={key}>{value}</option>)}
            </select>}
            {assets && <select className={select} name="state" aria-label="引用状态" defaultValue={params.get("state") ?? ""}>
                <option value="">全部状态</option>
                {Object.entries(states).map(([key,value]) => <option value={key} key={key}>{value}</option>)}
            </select>}
            <Button className="h-11"><Search />查询</Button>
        </form>
        <ul className="divide-y border-y">{rows.map(row => <li className="grid gap-3 py-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]" key={JSON.stringify([row.username,"kind" in row ? row.kind : "asset",row.id])}>
            <div className="min-w-0 break-all">
                <p className="font-medium">{row.username} · {"kind" in row ? kinds[row.kind] : row.collection ? collections[row.collection] : "原件"}</p>
                <p className="mt-1 text-muted-foreground">{row.id}</p>
            </div>
            <div className="min-w-0 break-all">
                {"kind" in row ? <>
                    <p>{row.items} {({ canvas: "个节点",work: "个数据域",chat: "条消息",library: "项素材" })[row.kind]} · {row.files} 个文件</p>
                    {row.deletedAt && <p>删除于 {new Date(row.deletedAt).toLocaleString("zh-CN")}</p>}
                </> : <>
                    <p>{row.mime} · {row.profile} · {states[row.state]}</p>
                    {row.links.length > 0 && <details><summary className="cursor-pointer py-1">{row.links.length} 项引用</summary>
                        {row.links.map(link => <p key={`${link.kind}-${link.id}`}>{references[link.kind]} · {link.kind === "output" || link.kind === "input"
                            ? <a href={`/admin/tasks/${link.id}`} className="underline">{link.id}</a> : link.id}</p>)}
                    </details>}
                    {results[row.id] && <p role="status">{results[row.id]}</p>}
                </>}
                <p className="mt-1 text-muted-foreground">{Number(row.bytes).toLocaleString()} 字节 · {new Date(row.updatedAt).toLocaleString("zh-CN")}</p>
            </div>
            <div className="flex items-center gap-2">
                {"kind" in row ? <>
                    <Button variant="outline" asChild><a href={`?tab=assets&username=${encodeURIComponent(row.username)}&id=${encodeURIComponent(row.id)}`}>引用文件</a></Button>
                    {bin && <Button disabled={pending} onClick={() => { setError(""); setRestore(row); }}>恢复</Button>}
                </> : row.state==="ready" || row.state==="unlinked"
                    ? <Button variant="outline" disabled={pending} onClick={() => void check(row.id)}>核对原件</Button>
                    : <Button variant="outline" disabled={pending} onClick={() => void inspect(row.id)}>巡检暂存副本</Button>}
            </div>
        </li>)}</ul>
        {error && !restore && !preview && <p role="alert" className="mt-4 text-destructive">{error}</p>}
        {!error && !rows.length && <p className="py-10 text-center text-muted-foreground">{pending ? "正在查询…" : "没有匹配的记录"}</p>}
        {more && <Button className="mx-auto mt-5 flex" disabled={pending} variant="outline" onClick={() => void load(rows.length)}>加载更多</Button>}
        {preview && <Dialog open onOpenChange={open => { if (!open && !pending) { setPreview(undefined);setError(""); } }}>
            <DialogContent>
                <DialogHeader><DialogTitle>{stagingStates[preview.state]}</DialogTitle>
                    <DialogDescription className="break-all">{preview.username} · {preview.profile}<br />上传 ID · {preview.assetId}</DialogDescription>
                </DialogHeader>
                {preview.state==="candidate" && <form className="grid gap-4 text-sm" onSubmit={remove}>
                    <p className="leading-6">仅移除这 1 个未归档的暂存副本，大小为 {Number(preview.bytes).toLocaleString()} 字节。操作不可撤销，保留上传记录。启用版本控制的桶可能仍保留历史版本。</p>
                    <label className="grid gap-2">清理原因<Input name="reason" required /></label>
                    <label className="grid gap-2">管理员密码<Input name="password" type="password" autoComplete="current-password" required /></label>
                    <Button disabled={pending} variant="destructive">{pending ? "正在复核…" : "确认移除暂存副本"}</Button>
                </form>}
                {error && <p role="alert" className="text-destructive">{error}</p>}
                <a className="text-sm underline" href={`?tab=staging&assetId=${preview.assetId}`}>查看该上传的巡检记录</a>
            </DialogContent>
        </Dialog>}
        {restore && <Dialog open onOpenChange={open => { if (!open && !pending) { setRestore(undefined);setError(""); } }}>
            <DialogContent>
                <DialogHeader><DialogTitle>恢复到原账号</DialogTitle><DialogDescription className="break-all">画布 {restore.id} 与关联聊天将重新出现在 {restore.username} 的工作区。此操作不改变账号状态。</DialogDescription></DialogHeader>
                <form className="grid gap-4" onSubmit={recover}>
                    <label className="grid gap-2">管理员密码<Input type="password" name="password" autoComplete="current-password" required /></label>
                    {error && <p role="alert" className="text-destructive">{error}</p>}
                    <Button disabled={pending}>{pending ? "正在核对原件…" : "确认恢复"}</Button>
                </form>
            </DialogContent>
        </Dialog>}
    </main>;
}

function StagingHistory() {
    const [items,setItems] = useState<StagingCheck[]>([]);
    const [next,setNext] = useState<string|null>(null);
    const [pending,setPending] = useState(false);
    const [error,setError] = useState("");
    async function load(before?:string) {
        const assetId = new URLSearchParams(location.search).get("assetId");
        const query = new URLSearchParams({count:"30"});
        if (assetId) query.set("assetId",assetId);
        if (before) query.set("before",before);
        setError("");
        setPending(true);
        try {
            const page = await canvasApi<{items:StagingCheck[];next:string|null}>(`/admin/staging?${query}`);
            setItems(current => before ? current.concat(page.items) : page.items);
            setNext(page.next);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(); },[]);
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <a className="text-sm underline" href="?tab=assets&state=released">查看已取消或过期的上传</a>
        <h1 className="my-5 text-2xl font-semibold">暂存巡检记录</h1>
        <p className="mb-4 text-sm text-muted-foreground">以下为当次检查的结果。请从资产索引重新核对当前状态。<a className="underline" href="?tab=staging">全部记录</a></p>
        <ul className="divide-y border-y">{items.map(item => <li key={item.id} className="space-y-1 break-words py-4 text-sm">
            <h2 className="font-medium">{item.username} · {item.profile} · {stagingStates[item.state]} {item.bytes && `· ${Number(item.bytes).toLocaleString()} 字节`}</h2>
            <p className="text-muted-foreground">{item.actor} · {new Date(item.checkedAt ?? item.createdAt).toLocaleString("zh-CN")}</p>
            {item.reason && <p>{item.reason}</p>}
            <a className="break-all underline" href={`?tab=assets&id=${item.assetId}`}>上传 ID · {item.assetId}</a>
        </li>)}</ul>
        {!pending && !error && !items.length && <p className="py-6">暂无巡检记录</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {next && <Button variant="outline" disabled={pending} onClick={() => void load(next)}>加载更多</Button>}
    </main>;
}
