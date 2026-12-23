import { useEffect, useState, type FormEvent } from "react";
import { ArrowUpRight, History, Pencil, Plus } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import {
    catalogModel, channelTemplate, cloudScriptLabels, cloudScripts, scriptCapabilities, taskKinds,
    type CatalogDraft, type CatalogEntry, type CatalogPreview, type CatalogSection,
} from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const field = "grid min-w-0 gap-1.5 text-sm";
const select = "h-10 min-w-0 rounded-md border bg-background px-2";
const labels = { "channel-templates":"推荐渠道", models:"模型目录" };

function newEntry(section:CatalogSection):CatalogEntry {
    const base = {id:crypto.randomUUID(),name:"",order:0,enabled:true,groups:[]};
    return section==="models" ? {...base,model:"",scriptId:"openai-text",disabledNote:""}
        : {...base,description:"",baseUrl:"",logo:"",website:"",listFormat:"openai"};
}

function EntryForm({entry,groups,save}:{entry:CatalogEntry;groups:CatalogDraft["groups"];save:(item:CatalogEntry)=>void}) {
    const [error,setError] = useState("");
    const template = "baseUrl" in entry;
    function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const parsed = (template ? channelTemplate : catalogModel).safeParse({
            ...Object.fromEntries(fields),id:entry.id,order:Number(fields.get("order")),enabled:fields.has("enabled"),
            groups:fields.getAll("groups"),
        });
        if (!parsed.success) return setError("请检查必填项、排序值及图标路径。");
        save(parsed.data);
    }
    return <form onSubmit={submit} className="grid gap-4">
        <div className="grid grid-cols-[1fr_6rem] gap-3">
            <label className={field}>展示名称<Input name="name" defaultValue={entry.name} required /></label>
            <label className={field}>排序<Input name="order" defaultValue={entry.order} type="number" step="1" required /></label>
        </div>
        {template ? <>
            <label className={field}>服务地址<Input name="baseUrl" type="url" placeholder="https://api.example.com" defaultValue={entry.baseUrl} required /></label>
            <label className={field}>官网<Input name="website" type="url" defaultValue={entry.website} required /></label>
            <label className={field}>列表格式
                <select name="listFormat" defaultValue={entry.listFormat} className={select}>
                    <option value="openai">OpenAI · /v1/models</option><option value="gemini">Gemini · /v1beta/models</option>
                </select>
            </label>
            <label className={field}>说明<Input name="description" defaultValue={entry.description} /></label>
            <label className={field}>本站图标路径（可选）
                <Input name="logo" defaultValue={entry.logo} placeholder="/branding/example.png" />
                <span className="text-xs text-muted-foreground">使用已部署在 /branding/ 或 /sponsors/ 的 PNG、WebP、JPEG 或 SVG 文件。</span>
            </label>
        </> : <>
            <label className={field}>上游模型 ID<Input name="model" defaultValue={entry.model} required /></label>
            <label className={field}>能力与调用协议
                <select name="scriptId" defaultValue={entry.scriptId} className={select}>
                    {cloudScripts.map(id => <option key={id} value={id}>{taskKinds[scriptCapabilities[id]]} · {cloudScriptLabels[id]}</option>)}
                </select>
            </label>
            <label className={field}>停用说明（可选）
                <Input name="disabledNote" defaultValue={entry.disabledNote} />
                <span className="text-xs text-muted-foreground">模型或协议被全站策略停用时向用户展示。</span>
            </label>
        </>}
        <fieldset className="space-y-2 text-sm">
            <legend>展示范围</legend>
            <p className="text-xs text-muted-foreground">不选用户组时向所有账号推荐。排序值越小越靠前。</p>
            <div className="flex flex-wrap gap-3">
                {groups.map(group => <label className="flex items-center gap-2" key={group.id}>
                    <input type="checkbox" name="groups" value={group.id} defaultChecked={entry.groups.includes(group.id)} />{group.name}
                </label>)}
            </div>
        </fieldset>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex items-center justify-between gap-3 border-t pt-4">
            <label className="flex items-center gap-2 text-sm"><input name="enabled" type="checkbox" defaultChecked={entry.enabled} />上架展示</label>
            <Button>保存至草稿</Button>
        </div>
    </form>;
}

export function CatalogPage({section}:{section:CatalogSection}) {
    const path = `/admin/${section}`;
    const [data,setData] = useState<CatalogDraft>();
    const [draft,setDraft] = useState<CatalogEntry[]>();
    const [edit,setEdit] = useState<CatalogEntry>();
    const [preview,setPreview] = useState<CatalogPreview>();
    const [busy,setBusy] = useState(false);
    const [error,setError] = useState("");
    const [message,setMessage] = useState("");
    async function load(version?:number) {
        setBusy(true);
        setError("");
        try {
            const result = await canvasApi<CatalogDraft>(version ? `${path}?version=${version}` : path);
            if (version) {
                if (result.version!==data?.version) return setError("当前版本已变化，请刷新后重试。");
                setDraft(result.entries);
                setMessage(`已载入版本 ${version} 的草稿，发布后生效。`);
            } else setData(result);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    useEffect(() => { void load(); },[]);
    const entries = draft ?? data?.entries ?? [];
    function change(next:CatalogEntry[]) {
        setMessage("");
        setError("");
        setDraft(next);
        setPreview(undefined);
        setEdit(undefined);
    }
    async function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!data || !draft || busy) return;
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        setMessage("");
        try {
            if (!preview) {
                const result = await canvasApi<CatalogPreview>(`${path}/preview`,{version:data.version,entries:draft});
                setDraft(result.entries);
                setPreview(result);
                return;
            }
            await canvasApi(path,{version:data.version,entries:preview.entries,reason:fields.get("reason"),password:fields.get("password")});
            setPreview(undefined);
            setDraft(undefined);
            setData(undefined);
            setMessage(`版本 ${data.version+1} 已发布。用户重新打开渠道设置即可查看。`);
            await load();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">{labels[section]}</h1>
            <Button disabled={!data || busy} onClick={() => setEdit(newEntry(section))}><Plus />{section==="models" ? "添加模型" : "添加渠道"}</Button>
        </div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">这里提供个人配置建议，用户需要自己的密钥。要为所有用户提供可直接使用的模型，请前往
            <a href="/admin/platform-models" className="underline underline-offset-4">平台模型</a>。调整推荐不会修改已有配置。要禁止新调用，请前往
            <a href="/admin/policy" className="inline-flex items-center underline underline-offset-4">模型访问策略<ArrowUpRight className="size-4" /></a>。
        </p>
        {data && <>
            <div className="mt-7 flex flex-wrap items-center justify-between gap-3 text-sm">
                <p>当前版本 {data.version} · {entries.length} 项{draft && " · 草稿尚未发布"}</p>
                {draft && <Button variant="ghost" disabled={busy} onClick={() => {
                    setDraft(undefined);setPreview(undefined);setMessage("");setError("");
                }}>放弃草稿</Button>}
            </div>
            <ul className="my-4 divide-y border-y">
                {[...entries].sort((a,b) => a.order-b.order).map(item => <li key={item.id} className="flex items-center gap-4 py-4">
                    {"baseUrl" in item && item.logo && <img className="size-10 object-contain" alt="" src={item.logo} />}
                    <div className="min-w-0 flex-1 space-y-1 break-words text-sm">
                        <h2 className="font-medium">{item.name} <span className="ml-2 text-xs text-muted-foreground">{item.enabled ? "已选择上架" : "已选择下架"} · 排序 {item.order}</span></h2>
                        {"baseUrl" in item ? <>
                            <p>{item.baseUrl} · {item.listFormat==="openai" ? "/v1/models" : "/v1beta/models"}</p>
                            <p className="text-muted-foreground">官网 {item.website} {item.description}</p>
                        </> : <p>{item.model} · {taskKinds[scriptCapabilities[item.scriptId]]} · {cloudScriptLabels[item.scriptId]} {item.disabledNote && ` · 停用说明 ${item.disabledNote}`}</p>}
                        <p className="text-xs text-muted-foreground">{item.groups.length ? item.groups.map(id => data.groups.find(group => group.id===id)?.name ?? "未知用户组").join("、") : "全部账号"}</p>
                    </div>
                    <div className="flex flex-col gap-1 sm:flex-row">
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEdit(item)}><Pencil />编辑</Button>
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => change(entries.filter(entry => entry.id!==item.id))}>移除</Button>
                    </div>
                </li>)}
            </ul>
            {!entries.length && <p className="py-5 text-center text-sm text-muted-foreground">暂无推荐项。用户仍可手动配置渠道与模型。</p>}
            {draft && <form onSubmit={submit} className="space-y-4 py-3">
                {preview && <>
                    <p className="text-sm leading-6">新增 {preview.added} 项，修改 {preview.changed} 项，移除 {preview.removed} 项。发布后预计覆盖 {preview.audience} 个已启用账号，实际展示还受模型访问策略影响。</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className={field}>发布原因<Input required name="reason" /></label>
                        <label className={field}>管理员密码<Input required name="password" type="password" autoComplete="current-password" /></label>
                    </div>
                </>}
                <Button disabled={busy}>{preview ? "确认发布" : "校验并预览"}</Button>
            </form>}
            {data.history.length>0 && <details className="mt-8 border-t pt-4 text-sm">
                <summary className="cursor-pointer"><History className="mr-2 inline size-4" />发布记录</summary>
                <ol className="mt-3 divide-y">{data.history.map(row => <li className="flex flex-wrap items-center gap-3 py-3" key={row.version}>
                    <p className="min-w-0 flex-1 break-words">版本 {row.version} · {row.actor} · {new Date(row.at).toLocaleString("zh-CN")} · {row.reason}</p>
                    {row.version!==data.version && <Button size="sm" variant="outline" disabled={busy || !!draft} onClick={() => void load(row.version)}>载入为草稿</Button>}
                </li>)}</ol>
            </details>}
        </>}
        {edit && data && <Dialog open onOpenChange={open => {if (!open) setEdit(undefined);}}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader><DialogTitle>{labels[section]}</DialogTitle>
                    <DialogDescription>{"baseUrl" in edit ? "请使用不含凭据、查询参数或片段的公网 HTTPS 地址。" : "仅使用服务端支持的内置协议。请确认目标渠道实际支持此模型。"}</DialogDescription>
                </DialogHeader>
                <EntryForm entry={edit} groups={data.groups} save={entry => change(entries.some(item => item.id===entry.id)
                    ? entries.map(item => item.id===entry.id ? entry : item) : [...entries,entry])} />
            </DialogContent>
        </Dialog>}
        <p role="status" className="mt-4 text-sm text-muted-foreground">{busy ? "正在处理…" : message}</p>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
    </main>;
}
