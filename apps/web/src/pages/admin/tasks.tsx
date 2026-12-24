import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, ChevronRight, Eye, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { cloudScriptLabels, reviewStates, taskKinds as types, taskStates as states, type AssignedOutput, type FaultSummary, type GenerationDetail, type GenerationOutput, type GenerationSummary, type QueueEvent, type QueueImpact, type QueuePolicy, type QueueRule } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";
import { RecoveryDialog } from "./tasks/recovery";
import { TaskSubmission } from "./tasks/components/task-submission";

const date = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const layout = "mx-auto w-full max-w-6xl px-5 py-8 sm:px-10 sm:py-12";
type Page = { items: (GenerationSummary & { outputCount: number })[]; next: string | null; mediaEnabled:boolean };

export function TasksPage() {
    const id = location.pathname.split("/")[3];
    if (id) return <TaskDetail id={id} />;
    return <TaskList />;
}

function QueueControl() {
    const [state,setState] = useState<QueuePolicy>();
    const [scope,setScope] = useState("all");
    const [value,setValue] = useState("");
    const [impact,setImpact] = useState<QueueImpact>();
    const [changes,setChanges] = useState<QueueEvent[]>();
    const [next,setNext] = useState<number | null>(null);
    const [draft,setDraft] = useState<QueueRule>();
    const [error,setError] = useState("");
    const [pending,setPending] = useState(false);
    const target = scope==="host" ? `host:${value.trim().toLowerCase()}` : scope==="model" ? `model:${value.trim()}` : scope;
    const rule = draft ?? (scope==="all" ? state : state?.rules[target]) ?? { accepting:true,paused:false };
    const labels:Record<string,string> = { all:"全站媒体", "kind:image":"图片", "kind:video":"视频", "kind:audio":"音频", host:"供应商主机", model:"模型 ID" };
    function title(key:string) {
        return labels[key] ?? `${labels[key.split(":")[0]]} · ${key.slice(key.indexOf(":")+1)}`;
    }
    function describe(item:QueueRule) {
        return `${item.accepting ? "允许接收" : "停止接收"} · ${item.paused ? "暂停领取" : "允许领取"}`;
    }
    async function historyPage(before?:number) {
        setPending(true);
        setError("");
        try {
            const page = await canvasApi<{items:QueueEvent[];next:number|null}>(`/admin/queues/events?count=20${before ? `&before=${before}` : ""}`);
            setChanges(old => before && old ? old.concat(page.items) : page.items);
            setNext(page.next);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    useEffect(() => {
        void canvasApi<NonNullable<typeof state>>("/admin/queues").then(setState).catch(reason => setError(errorMessage(reason)));
    },[]);
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setError("");
        setPending(true);
        try {
            const change = { target,version:state?.version,paused:form.has("paused"),accepting:form.has("accepting") };
            if (!impact) {
                setImpact(await canvasApi<QueueImpact>("/admin/queues/preview",change));
                return;
            }
            await canvasApi("/admin/queues",{ ...change,reason:form.get("reason"),password:form.get("password") });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <details className="mt-5 border-y py-4 text-sm">
        <summary className="cursor-pointer font-medium">媒体队列 {state && `· ${state.queued} 项排队 · ${state.running} 项处理中 · ${Object.keys(state.rules).length} 条细分规则`}</summary>
        {state && <>
            <p className="my-3 leading-6 text-muted-foreground">全站和各匹配规则同时生效。任一规则可阻止接收或领取。已下发的任务继续查询和归档。</p>
            <ul className="divide-y border-y">
                {Object.entries({ all:state,...state.rules }).map(([key,item]) => <li key={key} className="flex items-center justify-between gap-3 py-2">
                    <span className="break-all">{title(key)} · {describe(item)}</span>
                    <Button variant="ghost" disabled={pending} onClick={() => {
                        setScope(labels[key] ? key : key.split(":")[0]);
                        setValue(labels[key] ? "" : key.slice(key.indexOf(":")+1));
                        setDraft(undefined);
                        setImpact(undefined);
                        setError("");
                    }}>选择</Button>
                </li>)}
            </ul>
            <form className="mt-4 space-y-4" onSubmit={submit}>
                <fieldset disabled={pending} className="flex min-w-0 flex-wrap items-center gap-4" onChange={() => { setImpact(undefined); setError(""); }}>
                    <select aria-label="队列范围" className="h-10 rounded-md border bg-background px-2" value={scope}
                        onChange={event => { setScope(event.target.value); setValue(""); setDraft(undefined); }}>
                        {Object.entries(labels).map(([key,label]) => <option value={key} key={key}>{label}</option>)}
                    </select>
                    {(scope==="host" || scope==="model") && <Input className="w-auto max-w-full" value={value} required aria-label={labels[scope]}
                        placeholder={scope==="host" ? "域名或 IP，不含端口" : "完整模型 ID"} onChange={event => { setValue(event.target.value); setDraft(undefined); }} />}
                    <div className="flex flex-wrap gap-4">
                        <label className="flex items-center gap-2"><input name="accepting" type="checkbox" checked={rule.accepting} onChange={event => setDraft({ ...rule,accepting:event.target.checked })} />接收新任务</label>
                        <label className="flex items-center gap-2"><input name="paused" type="checkbox" checked={rule.paused} onChange={event => setDraft({ ...rule,paused:event.target.checked })} />暂停领取</label>
                    </div>
                </fieldset>
                {impact ? <div className="space-y-3">
                    <p role="status" className="break-words bg-muted p-3 leading-6">{title(impact.target)} · {describe(impact)}
                        <br />匹配 {impact.queued} 项排队，新增暂停 {impact.stopping} 项，解除队列限制 {impact.restarting} 项。另有 {impact.running} 项处理中、{impact.suspended} 项已单独暂停。
                        <br />数量按预览时统计。恢复领取后，符合账号、渠道和配额条件的任务可能产生费用。</p>
                    <div className="flex flex-wrap gap-3">
                        <Input className="min-w-40 flex-1" name="reason" required aria-label="变更原因" placeholder="变更原因" />
                        <Input className="w-auto max-w-full" type="password" name="password" required autoComplete="current-password" aria-label="管理员密码" placeholder="管理员密码" />
                        <Button disabled={pending}>确认更新队列</Button>
                    </div>
                </div> : <Button disabled={pending} variant="outline">预览影响</Button>}
            </form>
            <details className="mt-4" onToggle={event => { if (event.currentTarget.open && !changes) void historyPage(); }}>
                <summary className="cursor-pointer py-2">变更记录 · 当前版本 {state.version}</summary>
                {changes?.length===0 && <p>暂无变更</p>}
                <ol className="divide-y">{changes?.map(item => <li key={item.version} className="break-words py-3 leading-6">
                    <p>版本 {item.version} · {title(item.target)} · {item.username} · {date(item.at)}</p>
                    <p className="text-muted-foreground">{describe(item.previous)} → {describe(item.current)}</p>
                    <p>{item.reason}</p>
                </li>)}</ol>
                {next && <Button variant="outline" disabled={pending} onClick={() => void historyPage(next)}>加载更早记录</Button>}
            </details>
        </>}
        {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
    </details>;
}

function localTime(value:string | null) {
    if (!value?.endsWith("Z") || !Number.isFinite(Date.parse(value))) return value ?? "";
    const time = new Date(value);
    return new Date(time.getTime()-time.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

function TaskList() {
    const params = new URLSearchParams(location.search);
    const [page, setPage] = useState<Page>();
    const [selection,setSelection] = useState<string[]>([]);
    const [recover,setRecover] = useState(false);
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    async function load() {
        setPending(true);
        setSelection([]);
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
    const media = page?.mediaEnabled ? page.items.filter(item => ["image","audio","video"].includes(item.kind)) : [];
    return <main className={layout}>
        <h1 className="text-2xl font-semibold tracking-tight">全站任务与结果</h1>
        <p className="mt-2 text-sm text-muted-foreground">查询所有账号保留的生成记录，包含已禁用账号。查看详情和预览结果会记录在操作审计中。</p>
        <QueueControl />
        <form className="my-6 grid grid-cols-2 items-end gap-3 lg:grid-cols-4" onSubmit={search}>
            {Object.entries({ username: "账号", model: "模型 ID", id: "任务 ID" }).map(([name, title]) =>
                <label key={name} className={`grid gap-1.5 text-sm ${name === "id" ? "col-span-2" : ""}`}>{title}
                    <Input name={name} className="h-11" defaultValue={params.get(name) ?? ""} placeholder={`完整${title}`} />
                </label>)}
            <label className="grid min-w-0 gap-1.5 text-sm">供应商主机
                <Input name="host" className="h-11" defaultValue={params.get("host") ?? ""} placeholder="域名或 IP，不含端口" />
            </label>
            {Object.entries({ source:{platform:"平台",personal:"个人"},script:cloudScriptLabels,kind: types, status: states }).map(([name, values]) =>
                <label key={name} className="grid min-w-0 gap-1.5 text-sm">{name === "source" ? "模型来源" : name === "kind" ? "生成类型" : name==="script" ? "调用协议" : "任务状态"}
                    <select name={name} defaultValue={params.get(name) ?? ""} className="h-11 min-w-0 rounded-md border bg-background px-2">
                        <option value="">全部</option>
                        {Object.entries(values).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
                    </select>
                </label>)}
            {["from", "to"].map(name => <label key={name} className="grid min-w-0 gap-1.5 text-sm">{name === "from" ? "起始时间" : "截止时间（不含）"}
                <Input type="datetime-local" name={name} defaultValue={localTime(params.get(name))} className="h-11 min-w-0" />
            </label>)}
            <div className="col-span-2 flex gap-2">
                <Button className="h-11" disabled={pending}><Search />查询</Button>
                <Button variant="ghost" asChild className="h-11"><a href="/admin/tasks">清除筛选</a></Button>
            </div>
        </form>
        {pending && <p role="status">正在读取任务…</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!pending && media.length>0 && <div className="mb-3 flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2">
                <input type="checkbox" className="size-4" checked={selection.length===media.length}
                    ref={input => { if (input) input.indeterminate=selection.length>0 && selection.length<media.length; }}
                    onChange={event => setSelection(event.target.checked ? media.map(row => row.id) : [])} />
                本页媒体任务
            </label>
            <Button variant="outline" disabled={!selection.length} onClick={() => setRecover(true)}>预览批量恢复 · {selection.length}</Button>
        </div>}
        {recover && page && <RecoveryDialog tasks={page.items.filter(row => selection.includes(row.id))}
            close={changed => {setRecover(false);if (changed) void load();}} />}
        {!pending && page && <ul className="divide-y border-y">
            {page.items.map(row => <li key={row.id} className="flex items-center">
                {media.length>0 && <div className="w-7 shrink-0">{media.includes(row) && <input type="checkbox" className="size-4"
                    aria-label={`选择任务 ${row.id}`} checked={selection.includes(row.id)}
                    onChange={event => setSelection(event.target.checked ? [...selection,row.id] : selection.filter(id => id!==row.id))} />}</div>}
                <a className="grid min-w-0 flex-1 grid-cols-[1fr_auto_auto] items-center gap-3 px-2 py-4 hover:bg-muted/40 md:grid-cols-[1fr_1fr_11rem_6rem_auto]" href={`/admin/tasks/${row.id}${location.search}`}>
                    <div className="min-w-0"><strong className="block truncate font-medium">{row.username}</strong><span className="text-sm text-muted-foreground">{row.platform ? "平台" : "个人"} · {types[row.kind]} · {row.outputCount} 项结果</span>
                        <p className="truncate text-sm md:hidden">{row.model} · {date(row.createdAt)}</p></div>
                    <div className="hidden min-w-0 md:block"><p className="truncate" title={row.model}>{row.model}</p><p className="truncate text-xs text-muted-foreground" title={row.id}>{row.id}</p></div>
                    <time className="hidden text-sm tabular-nums text-muted-foreground md:block">{date(row.createdAt)}
                        {row.endedAt && <span className="block text-xs">耗时 {((Date.parse(row.endedAt)-Date.parse(row.createdAt))/1000).toLocaleString()} 秒</span>}
                    </time>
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
    const [pending,setPending] = useState(false);
    const cancel = data && ["image","audio","video"].includes(data.kind) && ["queued","running","waiting"].includes(data.status);
    const resume = data?.suspended && ["waiting","partial","archive_failed"].includes(data.status);
    async function control(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
        if (!action) return;
        setPending(true);
        try {
            await canvasApi(`/admin/tasks/${id}/${action}`,{ password: form.get("password") });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); setPending(false); }
    }
    useEffect(() => {
        void canvasApi<GenerationDetail>(`/admin/tasks/${encodeURIComponent(id)}`).then(setData).catch(reason => setError(errorMessage(reason)));
    }, [id]);
    return <main className={layout}>
        <a href={`/admin/tasks${location.search}`} className="inline-flex items-center gap-2 text-sm hover:underline"><ArrowLeft className="size-4" />返回任务列表</a>
        <h1 className="mt-5 text-2xl font-semibold">任务详情</h1>
        {!data ? <p role="status" className="mt-5">{error || "正在读取详情…"}</p> : <>
            <dl className="my-6 grid gap-4 border-y py-6 text-sm sm:grid-cols-2">
                {Object.entries({
                    账号: data.username, 来源: data.platform ? "平台" : "个人", 类型: types[data.kind], 模型: data.model, 调用方式: data.scriptId,
                    状态: states[data.status], 任务ID: data.id, 提交时间: date(data.createdAt),
                    结束时间: data.endedAt ? date(data.endedAt) : "尚未结束", 画布ID: data.projectId ?? "独立创作", 请求ID: data.requestId,
                }).map(([label, value]) => <div key={label} className="grid grid-cols-[5rem_1fr] gap-2">
                    <dt className="text-muted-foreground">{label}</dt><dd className="break-all">{value}</dd>
                </div>)}
            </dl>
            {data.problem && <p className="mb-5 text-destructive">{data.problem}</p>}
            <a className="mb-5 inline-block text-sm underline underline-offset-4" href={`/admin/audit?resourceId=${id}`}>查看操作审计记录</a>
            {(cancel || resume) && <form className="mb-6 flex flex-wrap items-center gap-3 border-b pb-5" onSubmit={control}>
                <p className="w-full text-sm text-muted-foreground">{cancel && "取消将停止本地处理，已提交的任务仍可能计费。"}{resume && "恢复只会查询原任务或补归档，不会重复生成。"}</p>
                <Input className="w-auto" name="password" type="password" placeholder="管理员密码" aria-label="管理员密码" required autoComplete="current-password" />
                {resume && <Button disabled={pending} name="action" value="resume">{data.status === "waiting" ? "继续查询" : "补归档"}</Button>}
                {cancel && <Button disabled={pending} variant="destructive" name="action" value="cancel">确认取消任务</Button>}
                {error && <p role="alert" className="text-destructive">{error}</p>}
            </form>}
            <TaskSubmission key={data.id} data={data} />
            <h2 className="text-lg font-semibold">生成结果 · {data.outputs.length}{data.requested && ` / ${Math.max(data.requested,data.received ?? 0,data.outputs.length)}`}</h2>
            {data.outputs.length > 0 && ["image","video","audio"].includes(data.kind) &&
                <a className="mt-2 inline-block text-sm underline underline-offset-4" href={`/admin/results?kind=${data.kind}&taskId=${data.id}`}>浏览本任务的生成结果与输入</a>}
            {data.status === "interrupted" && <p className="mt-2 text-sm text-muted-foreground">生成已中断，以下内容可能不完整。</p>}
            <Results data={data} />
        </>}
    </main>;
}

function Results({ data }: { data:GenerationDetail }) {
    const items = [];
    let cursor = 0;
    function gap(end:number) {
        if (cursor>=end) return;
        const state = data.status==="unknown" ? "上游结果待核实"
            : data.received!==null && cursor>=data.received ? "上游未返回此项"
            : ["archive_failed","partial"].includes(data.status) ? "归档未完成"
            : ["cancelled","failed","interrupted","completed"].includes(data.status) ? "无可预览结果" : states[data.status];
        items.push(<p key={`gap-${cursor}`} className="mt-4 border-t py-4 text-sm text-muted-foreground">
            结果 {cursor+1}{end>cursor+1 && ` 至 ${end}`} · {state}
        </p>);
        cursor = end;
    }
    // 只遍历真实结果，未返回的位置按连续区间展示。
    for (const output of data.outputs) {
        gap(output.ordinal);
        items.push(<Output key={output.id} taskId={data.id} output={output} />);
        cursor = output.ordinal+1;
    }
    if (data.received!==null) gap(data.received);
    gap(data.requested ?? 1);
    return items;
}

export function DutyPage({ duty }:{ duty:"ops"|"reviewer" }) {
    const [items,setItems] = useState<(AssignedOutput|FaultSummary)[]>([]);
    const [more,setMore] = useState(false);
    const [pending,setPending] = useState(false);
    const [error,setError] = useState("");
    async function load(offset:number) {
        setPending(true);
        setError("");
        try {
            const page = await canvasApi<{items:typeof items;more:boolean}>(`/admin/tasks/duty?count=20&offset=${offset}`);
            setItems(current => offset ? current.concat(page.items.filter(item => !current.some(row => row.id===item.id))) : page.items);
            setMore(page.more);
        } catch (reason) { setError(errorMessage(reason)); setItems([]); setMore(false); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(0); },[]);
    return <main className={layout}>
        <div className="flex items-center justify-between">
            <h1 className="text-2xl font-semibold">{duty==="ops" ? "故障记录" : "指派给我的结果"}</h1>
            <Button variant="outline" disabled={pending} onClick={() => void load(0)}>刷新</Button>
        </div>
        <p className="my-4 text-sm text-muted-foreground">{duty==="ops" ? "按任务创建时间排序。联系管理员时请提供请求 ID。" : "仅可查看当前指派的结果。预览会记录在操作审计中，处理结论由管理员提交。"}</p>
        {items.map(item => "taskId" in item
            ? <div key={item.id} className="mt-6">
                <p className="break-all text-sm text-muted-foreground">{date(item.at)} 指派 · 任务 {item.taskId}</p>
                <Output taskId={item.taskId} output={{ ...item,review:null }} readOnly />
            </div>
            : <section key={item.id} className="border-t py-4">
                <h2>{types[item.kind]} · {states[item.status]} · {date(item.createdAt)}</h2>
                <p className="mt-2 break-all text-sm leading-6 text-muted-foreground">任务 ID · {item.id}<br />请求 ID · {item.requestId}</p>
            </section>)}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!pending && !error && !items.length && <p className="mt-6">暂无记录</p>}
        {more && <Button variant="outline" disabled={pending} onClick={() => void load(items.length)}>加载更多</Button>}
    </main>;
}

function Output({ taskId, output,readOnly }: { taskId: string; output: GenerationOutput;readOnly?:boolean }) {
    const [state,setState] = useState(output.review?.state ?? "pending");
    const [content, setContent] = useState<{ text?: string; url?: string }>();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    async function review(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        if (!String(fields.get("reviewer") ?? "").trim()) fields.delete("reviewer");
        setPending(true);
        try {
            await canvasApi(`/admin/tasks/${taskId}/outputs/${output.id}/review`,{
                ...Object.fromEntries(fields),version:output.review?.version ?? 0,
            });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); setPending(false); }
    }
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
        {!readOnly && <details className="mt-3 text-sm">
            <summary className="cursor-pointer py-2">{output.review ? `${reviewStates[output.review.state]} · ${output.review.actor} · ${date(output.review.at)}` : "复核此项结果"}</summary>
            {output.review && <p className="break-words">{output.review.reason}</p>}
            {output.review?.reviewer && <p className="mt-2 break-words">当前审核员 · {output.review.reviewer}</p>}
            <p className="my-3 leading-6 text-muted-foreground">{output.mime
                ? "限制后用户无法新获取此原件的预览、导出或参考图授权。已有短期链接仍可使用至到期。选择已核实可解除限制。"
                : "复核只记录处理结论，已写入画布或对话的文本保留。"}</p>
            <form className="flex flex-wrap items-center gap-3" onSubmit={review}>
                <select name="state" className="h-10 rounded-md border bg-background px-3" value={state} onChange={event => setState(event.target.value as keyof typeof reviewStates)} aria-label="复核结论">
                    {output.review?.state!=="restricted" && <option value="pending">待复核</option>}
                    <option value="verified">已核实</option>
                    {output.mime && <option value="restricted">限制展示</option>}
                </select>
                {state==="pending" && <label className="grid w-full gap-2">指定内容审核员可只读预览此项，留空撤回授权
                    <Input name="reviewer" placeholder="审核员完整登录名（可选）" defaultValue={output.review?.reviewer ?? ""} />
                </label>}
                <Input className="min-w-40 flex-1" name="reason" required aria-label="复核原因" placeholder="复核原因，仅管理员可见" />
                <Input className="w-auto" name="password" type="password" autoComplete="current-password" required aria-label="管理员密码" placeholder="管理员密码" />
                <Button disabled={pending}>确认复核</Button>
            </form>
        </details>}
        {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
        {content?.text !== undefined && <pre className="mt-4 whitespace-pre-wrap break-words font-sans leading-7">{content.text}</pre>}
        {content?.url && <div className="mt-4">
            {output.mime?.startsWith("image/") ? <img className="max-h-[65vh] max-w-full" referrerPolicy="no-referrer" src={content.url} alt={`生成结果 ${output.ordinal + 1}`} />
                : output.mime?.startsWith("video/") ? <video className="max-h-[65vh] max-w-full" controls src={content.url} />
                : <audio controls src={content.url} />}
        </div>}
    </section>;
}
