import { useEffect, useRef, useState, type FormEvent } from "react";
import { BrowserRouter } from "react-router-dom";
import { ArrowLeft, Plus } from "lucide-react";
import type { PluginContext, PluginPage, PluginPageProps, PluginProjectData } from "@infinite-canvas/plugin-sdk";
import { pages, projectData } from "@infinite-canvas/plugin-sdk/builtin";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { WorkSyncRecord } from "@infinite-canvas/shared/storage-data";
import { AppProviders } from "@workbench/components/layout/app-providers";
import { PluginBoundary } from "@workbench/components/plugins/plugin-contributions";
import { usePluginViewScope } from "@workbench/hooks/use-plugin-view-scope";
import { pluginRegistry } from "@workbench/lib/plugins/registry";
import { getPluginContributions, getPluginPackageName } from "@workbench/lib/plugins/runtime";
import { hasUnsavedWork, isWorkCommitFailure, retryWorkSave } from "@workbench/lib/plugins/standalone-works";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const params = new URLSearchParams(location.search);
const id = params.get("id");
const pageId = params.get("editor");
const back = <a href={id ? "/works" : "/"} className="inline-flex items-center gap-2 text-sm hover:underline"><ArrowLeft className="size-4" />{id ? "独立作品" : "工作台"}</a>;

export function WorkEditor({ readOnly,error }:{readOnly:boolean;error:string}) {
    const [record,setRecord] = useState<WorkSyncRecord|null>();
    const [problem,setProblem] = useState("");
    const [pending,setPending] = useState(false);
    const edits = useRef({ writes:0, failed:new Set<string>() }).current;
    const binding = usePluginViewScope(`work:${id ?? "new"}`);
    usePluginStore(state => state.revision);
    const states = usePluginStore(state => state.states);
    const plugins = usePluginStore(state => state.plugins);
    const loading = plugins.some(plugin => {
        const state = states[plugin.package.infiniteCanvas.id];
        return !plugin.startupSkipped && (!state || state.status==="starting");
    });
    useEffect(() => {
        if (!id) return;
        void canvasApi<WorkSyncRecord|null>(`/works?id=${encodeURIComponent(id)}`).then(setRecord,reason => setProblem(errorMessage(reason)));
        function protect(event:BeforeUnloadEvent) {
            if (id && (edits.writes || edits.failed.size || hasUnsavedWork(id))) { event.preventDefault(); event.returnValue = ""; }
        }
        window.addEventListener("beforeunload",protect);
        return () => window.removeEventListener("beforeunload",protect);
    },[edits]);
    const domains = binding ? pluginRegistry.query(projectData,binding) : [];
    const editors = binding ? getPluginContributions(pages,binding).filter(({ ctx,item }) =>
        item.workEditor && domains.some(domain => domain.pluginId===ctx.id) &&
        (!id || (record?.work.owner===ctx.id && record.work.packageName===getPluginPackageName(ctx.id)))) : [];
    const selected = pageId ? editors.find(item => item.entry.id===pageId) : editors.length===1 ? editors[0] : undefined;
    async function create(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const page = editors.find(item => item.entry.id===fields.get("editor"));
        const title = String(fields.get("title") ?? "").trim();
        if (!title || !page) return setProblem("请填写作品名称并选择编辑器");
        setPending(true);
        setProblem("");
        try {
            const work = await page.ctx.works.create(crypto.randomUUID(),title);
            location.replace(`/works?${new URLSearchParams({ id:work.workId,editor:page.entry.id })}`);
        } catch (reason) { setProblem(errorMessage(reason)); setPending(false); }
    }
    if (id && record && selected) return <AppProviders><BrowserRouter>
        <BoundEditor key={selected.entry.id} record={record} ctx={selected.ctx} page={selected.item} readOnly={readOnly} error={error} edits={edits} />
    </BrowserRouter></AppProviders>;
    return <main className="mx-auto w-full max-w-2xl space-y-5 px-5 py-8 sm:px-10 sm:py-12">
        {back}
        <h1 className="break-words text-2xl font-semibold">{id ? record?.work.title ?? "打开独立作品" : "新建独立作品"}</h1>
        {error && <p role="alert">{error}</p>}
        {id && (edits.failed.size > 0 || hasUnsavedWork(id)) && <p role="alert">此页还有未保存的修改，请保留页面，联系管理员恢复原编辑器版本。</p>}
        {problem && <p role="alert" className="text-destructive">{problem}</p>}
        {id && record===null ? <p>作品不存在或当前账号无权访问。</p>
            : !binding || loading || (id && !record) ? !problem && <p role="status">正在读取作品和编辑器…</p>
            : !editors.length ? <p className="leading-7 text-muted-foreground">{record
                ? `未找到匹配的编辑器「${record.work.owner}」。作品与附件保留，可返回“独立作品”导出。`
                : "目前没有开放独立作品编辑器。请联系管理员启用支持独立作品的已审核插件。"}</p>
            : id ? <ul className="divide-y border-y">{editors.map(({item,entry}) => <li key={entry.id}>
                <a className="block py-4 hover:underline" href={`/works?${new URLSearchParams({ id,editor:entry.id })}`}>使用{item.title}打开</a>
            </li>)}</ul> : <form onSubmit={create} className="grid gap-5 text-sm">
                <label className="grid gap-2">编辑器
                    <select name="editor" className="h-11 rounded-md border bg-background px-3" required>
                        {editors.map(({item,entry,ctx}) => <option key={entry.id} value={entry.id}>{item.title} · {ctx.id}</option>)}
                    </select>
                </label>
                <label className="grid gap-2">作品名称<Input name="title" required className="h-11" /></label>
                <Button disabled={readOnly || pending} className="h-11 justify-self-start"><Plus />{readOnly ? "只读维护中" : pending ? "正在创建…" : "创建并打开"}</Button>
            </form>}
    </main>;
}

function BoundEditor({record,ctx,page,readOnly,error,edits}:{
    record:WorkSyncRecord;ctx:PluginContext;page:PluginPage;readOnly:boolean;error:string;
    edits:{writes:number;failed:Set<string>};
}) {
    const [opened,setOpened] = useState<{ctx:PluginContext;work:NonNullable<PluginPageProps["work"]>}>();
    const [problem,setProblem] = useState("");
    const [saving,setSaving] = useState(false);
    const [saved,setSaved] = useState(false);
    const { workId,title,owner,packageName } = record.work;
    useEffect(() => {
        const selection = new AbortController();
        const active = () => !selection.signal.aborted && !ctx.signal.aborted;
        setOpened(undefined);
        setSaving(false);
        setProblem("");
        setSaved(false);
        void ctx.works.open(workId,selection.signal).then(data => {
            if (!active()) return;
            if (hasUnsavedWork(workId)) setProblem("上次提交尚未完成，请重试保存。");
            const save:PluginProjectData["save"] = async (...args) => {
                selection.signal.throwIfAborted();
                edits.writes++;
                setSaving(true);
                try {
                    await data.save(...args);
                    edits.failed.delete(args[0]);
                    if (active()) { setProblem(""); setSaved(true); }
                } catch (reason) {
                    if (isWorkCommitFailure(reason)) edits.failed.delete(args[0]);
                    else edits.failed.add(args[0]);
                    if (active()) setProblem("作品尚未保存。请保留页面，检查连接、账号和插件状态后重试。");
                    throw reason;
                } finally {
                    edits.writes--;
                    if (active() && !edits.writes) setSaving(false);
                }
            };
            setOpened({ctx,work:{workId,title,data:{read:data.read,save}}});
        }).catch(() => { if (active()) setProblem(hasUnsavedWork(workId)
            ? "本页有未保存的修改，请保留页面并联系管理员恢复原编辑器版本。"
            : "无法打开作品，请核对插件和作品版本后重新打开。"); });
        return () => selection.abort();
    },[ctx,workId,title,edits]);
    async function retry() {
        if (!packageName) return;
        setSaving(true);
        try {
            await retryWorkSave(workId,owner,packageName,ctx.signal);
            setProblem("");
            setSaved(true);
        } catch (reason) { setProblem(`尚未保存 · ${errorMessage(reason)}`); }
        finally { setSaving(false); }
    }
    const Content = page.Content;
    const warning = edits.failed.size ? "部分内容还未提交，请在编辑器中重新保存这些修改。" : problem;
    return <main className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-4 border-b px-5 py-3 text-sm">
            {back}<h1 className="min-w-0 flex-1 truncate font-medium">{title}</h1>
            <span role="status" className="text-muted-foreground">{saving ? "正在保存…" : warning ? "未保存" : saved ? "已保存到云端" : page.title}</span>
        </div>
        {(warning || error) && <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3 text-sm" role="alert">
            {warning || error}
            {problem && !edits.failed.size && opened?.ctx===ctx && hasUnsavedWork(workId) && <Button disabled={saving || readOnly} variant="outline" onClick={() => void retry()}>重试保存</Button>}
        </div>}
        {opened?.ctx===ctx && <div className="min-h-0 flex-1 overflow-y-auto">
            <PluginBoundary resetKey={ctx} remountOnReset pluginId={owner} contributionId={page.id} callbackName="Content">
                <Content ctx={ctx} work={opened.work} navigation={[]} />
            </PluginBoundary>
        </div>}
    </main>;
}
