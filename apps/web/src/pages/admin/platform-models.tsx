import { useEffect, useRef, useState, type FormEvent } from "react";
import { ListChecks, ListRestart, Pencil, Plus, Server, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { cloudScriptLabels, cloudScripts, type PlatformChannel } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";
import { ModelPicker } from "./platform-models/components/model-picker";
import { ModelType } from "./platform-models/components/model-type";
import { addModels, protocolMismatch, renameModel, suggestedScript, type DraftModel } from "./platform-models/model-protocol";

const path = "/admin/platform-channels";
const field = "grid min-w-0 gap-1.5 text-sm";

function ChannelForm({ channel, onClose, onSaved }: {
    channel?: PlatformChannel; onClose: () => void; onSaved: (item: PlatformChannel) => void;
}) {
    const form = useRef<HTMLFormElement>(null);
    const [name, setName] = useState(channel?.name ?? "");
    const [models, setModels] = useState<DraftModel[]>(channel?.models ?? []);
    const [choices, setChoices] = useState<string[]>();
    const [picking, setPicking] = useState(false);
    const mismatches = models.filter(protocolMismatch).length;
    const [enabled, setEnabled] = useState(channel?.enabled ?? false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    function access() {
        const fields = new FormData(form.current!);
        return { id: channel?.id, revision: channel?.revision ?? 0, baseUrl: fields.get("baseUrl"),
            apiKey: fields.get("apiKey"), password: fields.get("password") };
    }
    async function pull() {
        const input = access();
        if (!input.baseUrl || !input.password || (!channel && !input.apiKey)) {
            setError("请先填写服务地址、API Key 和管理员密码。");
            return;
        }
        setError("");
        setBusy(true);
        try {
            const names = await canvasApi<string[]>(`${path}/models`, input);
            setChoices([...new Set(names.map(name => name.trim()).filter(Boolean))]);
            setPicking(true);
        }
        catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const entries = models.map(({ name, scriptId }) => ({ name: name.trim(), scriptId }));
        if (!entries.length || entries.some(model => !model.name)) return setError("请至少填写一个完整的模型 ID。");
        if (new Set(entries.map(model => model.name)).size !== entries.length) return setError("同一渠道的模型 ID 不能重复。");
        setError("");
        setBusy(true);
        try { onSaved(await canvasApi<PlatformChannel>(path, { ...access(), name, enabled, models: entries })); }
        catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    function change(index: number, next: DraftModel) {
        setModels(items => items.map((item, i) => i === index ? next : item));
    }
    return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
                <DialogTitle>{channel ? "编辑平台渠道" : "添加平台渠道"}</DialogTitle>
                <DialogDescription>启用后，所有登录用户均可调用下列模型。费用由该渠道的密钥持有方承担。</DialogDescription>
            </DialogHeader>
            <form ref={form} onSubmit={save}>
                <fieldset disabled={busy} className="grid min-w-0 gap-4">
                    <label className={field}>渠道名称<Input name="name" required autoComplete="off" value={name} onChange={event => setName(event.target.value)} placeholder="用户可见的名称" /></label>
                    <label className={field}>服务地址<Input name="baseUrl" type="url" required defaultValue={channel?.baseUrl}
                        placeholder="https://api.example.com/v1" onChange={() => setChoices(undefined)} />
                        <span className="text-xs text-muted-foreground">支持服务器可访问的 HTTP 和 HTTPS 地址，可指定端口。HTTP 会明文传输密钥和请求内容，仅建议在可信网络使用。</span></label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className={field}>API Key<Input name="apiKey" type="password" required={!channel} autoComplete="new-password"
                            onChange={() => setChoices(undefined)} placeholder={channel ? "留空保留，换地址须重填" : "仅保存在服务端"} /></label>
                        <label className={field}>管理员密码<Input name="password" type="password" autoComplete="current-password" required placeholder="用于拉取列表和保存" /></label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                        <h3 className="mr-auto text-sm font-medium">开放的模型与调用协议</h3>
                        {choices && <Dialog open={picking} onOpenChange={setPicking}>
                            <DialogTrigger asChild>
                                <Button type="button" size="sm" variant="outline"><ListChecks />批量选择</Button>
                            </DialogTrigger>
                            {picking && <ModelPicker choices={choices} models={models} onAdd={names => {
                                setModels(items => addModels(items, names));
                                setPicking(false);
                                setError("");
                            }} />}
                        </Dialog>}
                        <Button type="button" size="sm" variant="outline" onClick={pull}><ListRestart />{choices ? "重新拉取" : "拉取模型列表"}</Button>
                    </div>
                    {mismatches > 0 && <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
                        <TriangleAlert aria-hidden className="size-4 text-destructive" />
                        <span role="status" className="mr-auto">{mismatches} 个模型的协议与名称不符，特殊映射可保留。</span>
                        <Button type="button" size="sm" variant="outline" onClick={() => setModels(items => items.map(item =>
                            protocolMismatch(item) ? { name: item.name, scriptId: suggestedScript(item.name) } : item))}>全部采用建议</Button>
                    </div>}
                    <datalist id="platform-model-options">{choices?.map(item => <option key={item} value={item} />)}</datalist>
                    {!models.length && <p className="text-sm text-muted-foreground">请拉取并勾选模型，或点击「添加模型」手动填写模型 ID。</p>}
                    <div className="grid min-w-0 gap-3">
                        {models.map((model, index) => {
                            const warning = protocolMismatch(model);
                            const suggested = suggestedScript(model.name);
                            return <div key={index} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
                                <Input className="col-span-full sm:col-span-1" aria-label={`模型 ID ${index + 1}`} value={model.name} required autoComplete="off"
                                    list="platform-model-options" placeholder="输入或选择模型 ID" onChange={event => change(index, renameModel(model, event.target.value))} />
                                <ModelType scriptId={model.scriptId} />
                                <select aria-label={`调用协议 ${index + 1}`} aria-describedby={warning ? `protocol-warning-${index}` : undefined}
                                    className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm sm:w-44"
                                    value={model.scriptId} onChange={event => change(index, { ...model, scriptId: event.target.value as DraftModel["scriptId"], manual: true })}>
                                    {cloudScripts.map(id => <option key={id} value={id}>{cloudScriptLabels[id]}</option>)}
                                </select>
                                <Button type="button" variant="ghost" size="icon" aria-label={`移除模型 ${index + 1}`}
                                    onClick={() => setModels(items => items.filter((_, i) => i !== index))}><Trash2 /></Button>
                                {model.name.trim() && model.name.trim().toLowerCase() === name.trim().toLowerCase() &&
                                    <p className="col-span-full text-xs text-muted-foreground">模型 ID 与渠道名称相同，请核对上游是否提供该模型。若为误填，请移除此项。</p>}
                                {warning && <div id={`protocol-warning-${index}`} className="col-span-full flex flex-wrap items-center gap-2 text-xs">
                                    <TriangleAlert aria-hidden className="size-3.5 text-destructive" />
                                    建议使用 {cloudScriptLabels[suggested]}
                                    <Button type="button" size="sm" variant="link" className="h-auto p-0 text-xs"
                                        onClick={() => change(index, { name: model.name, scriptId: suggested })}>采用建议</Button>
                                </div>}
                            </div>;
                        })}
                    </div>
                    <Button type="button" variant="ghost" className="justify-self-start" size="sm"
                        onClick={() => setModels([...models, { name: "", scriptId: "openai-text" }])}><Plus />添加模型</Button>
                    <label className="flex items-center gap-2 border-t pt-4 text-sm font-medium">
                        <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />向所有登录用户开放
                    </label>
                    {channel?.enabled && !enabled && <p className="text-sm text-muted-foreground">保存后停止接收新调用，排队任务暂停，已发给上游的任务仍可能计费。</p>}
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose}>取消</Button>
                        <Button type="submit">{enabled ? "保存并开放" : channel?.enabled ? "保存并停用" : "保存为停用"}</Button>
                    </div>
                </fieldset>
            </form>
        </DialogContent>
    </Dialog>;
}

export function PlatformModelsPage() {
    const [items, setItems] = useState<PlatformChannel[]>();
    const [editing, setEditing] = useState<PlatformChannel | "new">();
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    useEffect(() => {
        void canvasApi<PlatformChannel[]>(path).then(setItems).catch(reason => setError(errorMessage(reason)));
    }, []);
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">平台模型</h1>
            <Button disabled={!items} onClick={() => setEditing("new")}><Plus />添加平台渠道</Button>
        </div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">用户可直接选用已开放的模型，也可使用自己的渠道。两种来源共用账号配额，均受
            <a href="/admin/policy" className="underline underline-offset-4">模型访问策略</a>限制。</p>
        <a href="/admin/tasks?source=platform" className="mt-2 inline-block text-sm underline underline-offset-4">查看平台任务与结果</a>
        {error && <p role="alert" className="mt-5 text-destructive">{error}</p>}
        {message && <p role="status" className="mt-5 text-sm">{message}</p>}
        {!items && !error && <p role="status" className="mt-6 text-muted-foreground">正在读取平台渠道…</p>}
        {items?.length === 0 && <div className="mt-8 grid justify-items-center gap-2 border-t py-14 text-center">
            <Server className="mb-2 size-7 text-muted-foreground" />
            <h2 className="font-medium">还没有平台渠道</h2>
            <p className="text-sm text-muted-foreground">添加兼容 OpenAI 协议的服务地址与密钥，再选择向用户开放的模型。</p>
        </div>}
        <ul className="mt-6 divide-y border-t">
            {items?.map(item => <li key={item.id} className="grid min-w-0 grid-cols-[1fr_auto] items-start gap-4 py-5">
                <div className="min-w-0 space-y-2">
                    <h2 className="break-words font-medium">{item.name} <span className="ml-2 text-sm font-normal text-muted-foreground">{item.enabled ? "已开放" : "已停用"}</span></h2>
                    <p className="break-all text-sm text-muted-foreground">{item.baseUrl} · 密钥已配置</p>
                    {item.models.map(model => <div key={model.name} className="flex flex-wrap items-center gap-2 text-sm">
                        <ModelType scriptId={model.scriptId} />
                        <span className="break-all">{model.name}</span>
                        <span className="text-muted-foreground">{cloudScriptLabels[model.scriptId]}</span>
                        {protocolMismatch(model) && <span className="inline-flex items-center gap-1 text-xs text-destructive">
                            <TriangleAlert aria-hidden className="size-3.5" />建议使用 {cloudScriptLabels[suggestedScript(model.name)]}
                        </span>}
                    </div>)}
                </div>
                <Button variant="outline" size="sm" onClick={() => setEditing(item)}><Pencil />编辑</Button>
            </li>)}
        </ul>
        {editing && <ChannelForm channel={editing === "new" ? undefined : editing} onClose={() => setEditing(undefined)}
            onSaved={saved => {
                setItems(current => [saved, ...(current ?? []).filter(item => item.id !== saved.id)]);
                setEditing(undefined);
                setMessage("已保存。用户刷新工作台或在配置中刷新渠道后即可看到变化。");
            }} />}
    </main>;
}
