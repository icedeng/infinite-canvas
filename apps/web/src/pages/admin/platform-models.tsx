import { useEffect, useRef, useState, type FormEvent } from "react";
import { ListRestart, Pencil, Plus, Server, Trash2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { cloudScriptLabels, cloudScripts, type PlatformChannel } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/platform-channels";
const field = "grid min-w-0 gap-1.5 text-sm";
type Model = PlatformChannel["models"][number];

function ChannelForm({ channel, onClose, onSaved }: {
    channel?: PlatformChannel; onClose: () => void; onSaved: (item: PlatformChannel) => void;
}) {
    const form = useRef<HTMLFormElement>(null);
    const [models, setModels] = useState<Model[]>(channel?.models ?? [{ name: "", scriptId: "openai-text" }]);
    const [choices, setChoices] = useState<string[]>();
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
        try { setChoices(await canvasApi<string[]>(`${path}/models`, input)); }
        catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get("name");
        if (!models.length || models.some(model => !model.name.trim())) return setError("请至少填写一个完整的模型 ID。");
        setError("");
        setBusy(true);
        try { onSaved(await canvasApi<PlatformChannel>(path, { ...access(), name, enabled, models })); }
        catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    function change(index: number, patch: Partial<Model>) {
        setModels(items => items.map((item, i) => i === index ? { ...item, ...patch } : item));
    }
    return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
                <DialogTitle>{channel ? "编辑平台渠道" : "添加平台渠道"}</DialogTitle>
                <DialogDescription>启用后，所有登录用户均可调用下列模型。费用由该渠道的密钥持有方承担。</DialogDescription>
            </DialogHeader>
            <form ref={form} onSubmit={save}>
                <fieldset disabled={busy} className="grid min-w-0 gap-4">
                    <label className={field}>渠道名称<Input name="name" required defaultValue={channel?.name} placeholder="用户可见的名称" /></label>
                    <label className={field}>服务地址<Input name="baseUrl" type="url" required defaultValue={channel?.baseUrl}
                        placeholder="https://api.example.com/v1" onChange={() => setChoices(undefined)} />
                        <span className="text-xs text-muted-foreground">支持服务器可访问的 HTTP 和 HTTPS 地址，可指定端口。HTTP 会明文传输密钥和请求内容，仅建议在可信网络使用。</span></label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className={field}>API Key<Input name="apiKey" type="password" required={!channel} autoComplete="new-password"
                            onChange={() => setChoices(undefined)} placeholder={channel ? "留空保留，换地址须重填" : "仅保存在服务端"} /></label>
                        <label className={field}>管理员密码<Input name="password" type="password" autoComplete="current-password" required placeholder="用于拉取列表和保存" /></label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                        <h3 className="text-sm font-medium">开放的模型与调用协议</h3>
                        <Button type="button" size="sm" variant="outline" onClick={pull}><ListRestart />拉取模型列表</Button>
                    </div>
                    {choices && <p role="status" className="text-xs text-muted-foreground">已读取 {choices.length} 个模型。在下方输入框选择或手动填写，只有保存的模型对用户开放。</p>}
                    <datalist id="platform-model-options">{choices?.map(item => <option key={item} value={item} />)}</datalist>
                    {models.map((model, index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                        <Input className="col-span-2 sm:col-span-1" aria-label={`模型 ID ${index + 1}`} value={model.name} required
                            list="platform-model-options" placeholder="输入或选择模型 ID" onChange={event => change(index, { name: event.target.value })} />
                        <select aria-label={`调用协议 ${index + 1}`} className="h-9 min-w-0 rounded-md border bg-background px-2 text-sm"
                            value={model.scriptId} onChange={event => change(index, { scriptId: event.target.value as Model["scriptId"] })}>
                            {cloudScripts.map(id => <option key={id} value={id}>{cloudScriptLabels[id]}</option>)}
                        </select>
                        <Button type="button" variant="ghost" size="icon" aria-label={`移除模型 ${index + 1}`} disabled={models.length === 1}
                            onClick={() => setModels(items => items.filter((_, i) => i !== index))}><Trash2 /></Button>
                    </div>)}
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
                    {item.models.map(model => <p key={model.name} className="break-words text-sm">{model.name} <span className="ml-1 text-muted-foreground">{cloudScriptLabels[model.scriptId]}</span></p>)}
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
