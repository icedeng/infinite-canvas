import { useEffect, useState, type FormEvent } from "react";
import { RefreshCw, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { backupComponents, backupResults, incidentStates, taskStates, type BackupRecord, type Incident, type Operations } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/operations";
const date = (value?: string | null) => value ? new Date(value).toLocaleString("zh-CN",{ hour12:false }) : "未知";
const select = "h-10 rounded-md border bg-background px-3 text-sm";
type Page<T> = { items: T[]; more: boolean };

export function OperationsPage() {
    const [data,setData] = useState<Operations>();
    const [error,setError] = useState("");
    const [tab,setTab] = useState<"incidents" | "backups">("incidents");
    async function refresh() {
        setData(undefined);
        setError("");
        try { setData(await canvasApi<Operations>(path)); }
        catch (reason) { setError(errorMessage(reason)); }
    }
    useEffect(() => { void refresh(); },[]);
    return <main className="mx-auto w-full max-w-6xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex items-center justify-between gap-4">
            <h1 className="text-2xl font-semibold">运行与恢复</h1>
            <Button variant="ghost" onClick={() => void refresh()}><RefreshCw />刷新</Button>
        </div>
        {error && <p role="alert" className="mt-4 text-destructive">{error}，无法确认运行状态。</p>}
        {!data && !error && <p role="status">正在采集运行信息…</p>}
        {data && <>
            <p className="mt-2 text-sm text-muted-foreground">采样于 {date(data.at)} · Web {__APP_VERSION__} · API {data.api} · Node.js {data.node}</p>
            <dl className="my-6 grid gap-5 border-y py-6 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries({
                    "数据库": `PostgreSQL ${data.database} · ${data.schema}`,
                    "对象存储上次验证": data.storage ? `${data.storage.name} · ${data.storage.failed ? "失败" : date(data.storage.checked)}` : "未启用",
                    "模型流连接": `${data.streams} 条`,
                    "执行器最近调度": data.worker.enabled ? date(data.worker.tick) : "未启用",
                    "最近成功查询队列": data.worker.enabled ? date(data.worker.lastSuccess) : "未启用",
                    "本次启动后执行中断": `${data.worker.failures} 次`,
                    "排队 / 过期租约": `${data.queued} / ${data.expired}`,
                    "最近媒体任务更新": date(data.lastMedia),
                    "主机容量": "未知，未接入主机监控",
                }).map(([label,value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 break-words font-medium tabular-nums">{value}</dd></div>)}
            </dl>
            <div className="mb-5 flex gap-2">
                <Button aria-pressed={tab==="incidents"} variant={tab==="incidents" ? "secondary" : "ghost"} onClick={() => setTab("incidents")}>任务告警</Button>
                <Button aria-pressed={tab==="backups"} variant={tab==="backups" ? "secondary" : "ghost"} onClick={() => setTab("backups")}>备份与恢复</Button>
            </div>
            {tab === "incidents" ? <Incidents admins={data.admins} /> : <Backups records={data.backups} refresh={refresh} />}
        </>}
    </main>;
}

function Incidents({ admins }: { admins:string[] }) {
    const [page,setPage] = useState<Page<Incident>>();
    const [filter,setFilter] = useState("");
    const [error,setError] = useState("");
    const [busy,setBusy] = useState(false);
    async function load(query:string,prior:Incident[] = []) {
        setBusy(true);
        setError("");
        try {
            const result = await canvasApi<Page<Incident>>(`${path}/incidents?count=25&offset=${prior.length}&${query}`);
            setPage({ ...result,items:prior.concat(result.items) });
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    useEffect(() => { void load(filter); },[filter]);
    function search(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const params = new URLSearchParams();
        for (const [key,value] of new FormData(event.currentTarget)) {
            if (!String(value).trim()) continue;
            params.set(key,["from","to"].includes(key) ? new Date(String(value)).toISOString() : String(value).trim());
        }
        setPage(undefined);
        if (params.toString() === filter) void load(filter);
        else setFilter(params.toString());
    }
    async function save(event:FormEvent<HTMLFormElement>,row:Incident) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        try {
            await canvasApi(`${path}/incidents/${row.id}`,{
                version:row.version, status:row.status, note:fields.get("note"), state:fields.get("state"), assigned:fields.get("assigned") || null,
            });
            await load(filter);
        } catch (reason) { setError(errorMessage(reason)); setBusy(false); }
    }
    return <section className="text-sm">
        <p className="text-muted-foreground">按任务归并异常。关闭告警只记录处理结论，不会改变任务、释放预占或重新生成。</p>
        <form onSubmit={search} className="my-5 flex flex-wrap items-end gap-2">
            <Input name="username" placeholder="所属账号" aria-label="所属账号" className="h-10 w-40" />
            <select name="state" aria-label="处理状态" className={select}><option value="">全部处理状态</option>
                {Object.entries(incidentStates).map(([key,value]) => <option key={key} value={key}>{value}</option>)}
            </select>
            <select name="status" aria-label="任务状态" className={select}><option value="">全部任务状态</option>
                {Object.entries(taskStates).map(([key,value]) => <option key={key} value={key}>{value}</option>)}
            </select>
            <label>更新自<Input className="h-10" name="from" type="datetime-local" /></label>
            <label>更新至<Input className="h-10" name="to" type="datetime-local" /></label>
            <Button className="h-10" disabled={busy}><Search />查询</Button>
        </form>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {page && !page.items.length && <p className="py-6">没有匹配的告警。</p>}
        {page?.items.map(row => <details key={`${row.id}-${row.version}`} className="border-t py-4">
            <summary className="cursor-pointer break-words leading-7">
                <strong>{taskStates[row.status]}</strong> · {row.username} · {date(row.updatedAt)} · {incidentStates[row.state]} · {row.assigned ?? "未指派"}
            </summary>
            <div className="my-3 flex flex-wrap gap-4 underline underline-offset-4">
                <a href={`/admin/tasks/${row.id}`}>查看任务与结果</a>
                <a href={`/admin/audit?resourceId=${row.id}`}>处理审计</a>
            </div>
            <p className="break-all text-muted-foreground">请求 ID {row.requestId}</p>
            {row.note && <p className="mt-2 break-words">{row.actor} · {row.note}</p>}
            <form className="mt-4 flex flex-wrap items-center gap-3" onSubmit={event => void save(event,row)}>
                <select name="state" aria-label="处理方式" defaultValue="acknowledged" className={select}>
                    <option value="acknowledged">确认并跟进</option>
                    {row.status === "completed" && <option value="recovered">标记恢复</option>}
                    <option value="closed">关闭告警</option>
                </select>
                <select name="assigned" aria-label="指派给" className={select} defaultValue={row.assigned ?? ""}><option value="">未指派</option>
                    {admins.map(name => <option key={name}>{name}</option>)}
                </select>
                <Input className="min-w-48 flex-1" required aria-label="处理说明" name="note" placeholder="处理说明，请勿填写凭据或私密内容" />
                <Button disabled={busy}>记录处理</Button>
            </form>
        </details>)}
        {page?.more && <Button disabled={busy} variant="outline" onClick={() => void load(filter,page.items)}>加载更多</Button>}
    </section>;
}

function Backups({ records, refresh }: { records:BackupRecord[]; refresh:()=>Promise<void> }) {
    const [component,setComponent] = useState<BackupRecord["component"]>("database");
    const [page,setPage] = useState<Page<BackupRecord>>();
    const [error,setError] = useState("");
    const [busy,setBusy] = useState(false);
    async function load(prior:BackupRecord[] = []) {
        setBusy(true);
        setError("");
        try {
            const result = await canvasApi<Page<BackupRecord>>(`${path}/backups?component=${component}&count=25&offset=${prior.length}`);
            setPage({ ...result,items:prior.concat(result.items) });
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    useEffect(() => { setPage(undefined); void load(); },[component]);
    async function save(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        try {
            await canvasApi(`${path}/backups`,{ ...Object.fromEntries(fields),component,happenedAt:new Date(String(fields.get("happenedAt"))).toISOString() });
            await refresh();
        } catch (reason) { setError(errorMessage(reason)); setBusy(false); }
    }
    return <section className="text-sm">
        <p className="leading-6 text-muted-foreground">仅展示人工登记的结果。备份成功与恢复演练分别记录，申请恢复不会直接操作数据库、存储或密钥。</p>
        <div className="my-5 grid gap-5 sm:grid-cols-3">
            {Object.entries(backupComponents).map(([key,title]) => {
                const items = records.filter(row => row.component===key).sort((a,b) => Date.parse(b.happenedAt)-Date.parse(a.happenedAt));
                const last = items.find(item => item.result==="saved");
                const drill = items.find(item => ["verified","invalid"].includes(item.result));
                return <div key={key} className="border-t pt-4 leading-6">
                    <h2 className="font-semibold">{title}</h2>
                    <p>最近成功 · {date(last?.happenedAt)}</p>
                    <p className="break-words">{drill ? `${backupResults[drill.result]} · ${drill.reference} · ${date(drill.happenedAt)}` : "演练结论未知"}</p>
                    {items.some(item => item.result==="failed" && (!last || item.happenedAt>=last.happenedAt)) && <p className="text-destructive">最近备份失败</p>}
                </div>;
            })}
        </div>
        <label className="flex items-center gap-3">管理对象<select className={select} disabled={busy} value={component}
            onChange={event => setComponent(event.target.value as BackupRecord["component"])}>
            {Object.entries(backupComponents).map(([key,label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
        <form key={component} onSubmit={save} className="my-5 flex flex-wrap items-end gap-3">
            <label className="grid gap-2">登记事项<select name="result" className={select}>
                {Object.entries(backupResults).map(([key,label]) => <option value={key} key={key}>{label}</option>)}
            </select></label>
            <label className="grid gap-2">备份批次<Input required name="reference" placeholder="仅填编号，严禁填写密钥" /></label>
            <label className="grid gap-2">发生时间（本地）<Input required name="happenedAt" type="datetime-local" /></label>
            <label className="grid gap-2">管理员密码<Input required name="password" autoComplete="current-password" type="password" /></label>
            <Button disabled={busy}>确认登记</Button>
        </form>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {page && !page.items.length && <p>未登记，状态未知。</p>}
        {page?.items.map(row => <p key={row.id} className="break-words border-t py-3">{date(row.happenedAt)} · {backupResults[row.result]} · {row.reference} · {row.actor}</p>)}
        {page?.more && <Button disabled={busy} variant="outline" onClick={() => void load(page.items)}>加载更多</Button>}
    </section>;
}
