import { useEffect, useState, type FormEvent } from "react";
import { History, Pencil, Plus, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { platformSource, promptFormats, promptIntervals, promptKinds, type SourceDirectory, type SourceEntry, type SyncRecord } from "@infinite-canvas/shared/prompt-sources";
import type { RawPrompt } from "@infinite-canvas/shared/prompt-data";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/prompt-sources";
const field = "grid min-w-0 gap-1.5 text-sm";
const select = "h-10 min-w-0 rounded-md border bg-background px-2";
const empty: SourceEntry = { version: 0, source: { id: "", name: "", url: "", homepage: "", order: 0, enabled: false,
    subscribed: false, interval: 0, groups: [], license: "", format: "standard", kind: "IMAGE" } };

function SourceForm({ entry, groups, onSave }: { entry: SourceEntry; groups: SourceDirectory["groups"]; onSave: () => void }) {
    const { source, version } = entry;
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [format, setFormat] = useState(source.format);
    const [preview, setPreview] = useState<{ count: number; sample: RawPrompt }>();
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const test = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "preview";
        const form = new FormData(event.currentTarget);
        const { password, ...fields } = Object.fromEntries(form);
        const parsed = platformSource.safeParse({ ...fields, groups: form.getAll("groups"), enabled: form.has("enabled"),
            subscribed: form.has("subscribed"), interval: Number(fields.interval), order: Number(fields.order) });
        if (!parsed.success) return setError("请核对标识、名称、HTTPS 地址和授权说明。");
        setBusy(true);
        setError("");
        setPreview(undefined);
        try {
            if (test) return setPreview(await canvasApi<{ count: number; sample: RawPrompt }>(`${path}/preview`, parsed.data));
            await canvasApi(path, { source: parsed.data, version, password });
            onSave();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    return <form onSubmit={submit} onChange={() => setPreview(undefined)} className="grid gap-4 text-sm">
        <div className="grid grid-cols-2 gap-3">
            <label className={field}>展示名称<Input required name="name" defaultValue={source.name} /></label>
            <label className={field}>来源标识<Input required name="id" readOnly={!!version} defaultValue={source.id} placeholder="小写英文、数字、下划线或短横线" /></label>
        </div>
        <label className={field}>来源主页<Input required name="homepage" type="url" defaultValue={source.homepage} /></label>
        <label className={field}>公开数据地址<Input required name="url" type="url" defaultValue={source.url} placeholder="公网 HTTPS 地址，不含凭据和查询参数" /></label>
        <div className="grid grid-cols-2 gap-3">
            <label className={field}>解析方式<select className={select} name="format" value={format} onChange={event => setFormat(event.target.value as typeof format)}>
                {Object.entries(promptFormats).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label className={field}>内容类型<select className={select} name="kind" defaultValue={source.kind}>
                {Object.entries(promptKinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <label className={field}>同步方式<select className={select} name="interval" defaultValue={source.interval}>
                {promptIntervals.map(value => <option key={value} value={value}>{value ? `每 ${value} 分钟` : "手动同步"}</option>)}
            </select></label>
            <label className={field}>排序<Input name="order" required type="number" defaultValue={source.order} /></label>
        </div>
        {format === "chat" && <p className="text-muted-foreground">预览读取第一页。同步时按所选类型读取全部公开分页，不同类型可分别建来源。</p>}
        {format === "videoHub" && <p className="text-muted-foreground">填写 GitHub 的公开分片目录 API 地址。预览读取首个含正文的分片，同步读取全部分片。</p>}
        {format === "evolink" && <p className="text-muted-foreground">填写以 / 结尾的 cases/ 原始文件目录，读取七类中文案例。</p>}
        <label className={field}>授权协议与使用说明<Input required name="license" defaultValue={source.license} /></label>
        <fieldset className="flex flex-wrap gap-3"><legend className="mb-2">可见用户组（不选则全部可见）</legend>
            {groups.map(group => <label key={group.id}><input type="checkbox" name="groups" value={group.id} defaultChecked={source.groups.includes(group.id)} /> {group.name}</label>)}
        </fieldset>
        <div className="flex gap-5"><label><input type="checkbox" name="enabled" defaultChecked={source.enabled} /> 平台启用</label>
            <label><input type="checkbox" name="subscribed" defaultChecked={source.subscribed} /> 默认订阅</label></div>
        <label className={field}>管理员密码<Input type="password" autoComplete="current-password" required name="password" /></label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {preview && <div className="rounded-md bg-muted p-3">
            <strong>解析成功，{format === "chat" ? "首页" : format === "videoHub" ? "样例分片" : "共"} {preview.count} 条</strong><p className="mt-2 font-medium">{preview.sample.title}</p>
            <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words">{preview.sample.prompt}</p>
        </div>}
        <div className="flex justify-end gap-2"><Button disabled={busy} variant="outline" type="submit" formNoValidate value="preview">测试连接并预览</Button>
            <Button type="submit" disabled={busy}>保存来源</Button></div>
    </form>;
}

export function PromptSourcesPage() {
    const [data, setData] = useState<SourceDirectory>();
    const [editing, setEditing] = useState<SourceEntry>();
    const [error, setError] = useState("");
    const [syncing, setSyncing] = useState("");
    const [logs, setLogs] = useState<{ name: string; rows: SyncRecord[] }>();
    const [message, setMessage] = useState("");
    async function synchronize({ source, version }: SourceEntry) {
        setSyncing(source.id);
        setMessage("");
        try {
            const result = await canvasApi<SyncRecord>(`${path}/${source.id}/sync`, { version });
            reload();
            if (result.error) setError(`${source.name} 同步失败，已保留上次成功的数据。${result.error}`);
            else setMessage(`${source.name} 同步完成，共 ${result.count} 条，新增 ${result.added} 条，更新 ${result.changed} 条。`);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setSyncing(""); }
    }
    function reload() {
        setError("");
        void canvasApi<SourceDirectory>(path).then(setData, reason => setError(errorMessage(reason)));
    }
    useEffect(reload, []);
    return <main className="mx-auto max-w-7xl space-y-6 p-5 sm:p-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
            <div><h1 className="text-2xl font-semibold">提示词来源</h1>
                <p className="mt-2 text-sm text-muted-foreground">同步会更新平台提示词库。停用来源仅管理员可见，启用后成员可在工作台设置中调整订阅。</p></div>
            <Button onClick={() => setEditing(empty)} disabled={!data}><Plus />新增来源</Button>
        </header>
        {error && <p role="alert" className="text-destructive">{error} <Button variant="outline" onClick={reload}>重新加载</Button></p>}
        {message && <p role="status" className="text-sm">{message}</p>}
        {data && <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="text-muted-foreground"><tr className="border-b"><th className="py-3">来源</th><th>格式与类型</th><th>同步结果</th><th>可见范围</th><th>发布状态</th><th className="text-right">操作</th></tr></thead>
            <tbody>{data.entries.map(entry => {
                const { source } = entry;
                return <tr key={source.id} className="border-b hover:bg-muted/40">
                    <td className="py-4 pr-5"><a className="font-medium hover:underline" href={source.homepage} target="_blank" rel="noreferrer">{source.name}</a>
                        <div className="mt-1 text-xs text-muted-foreground">{source.id}</div></td>
                    <td className="pr-4">{promptFormats[source.format]} · {promptKinds[source.kind]}</td>
                    <td className="pr-4 tabular-nums">{entry.status?.count ?? 0} 条
                        <div className="mt-1 text-xs text-muted-foreground">{entry.status?.lastError ? <span className="text-destructive" title={entry.status.lastError}>同步失败</span>
                            : entry.status?.lastSuccessAt ? new Date(entry.status.lastSuccessAt).toLocaleString() : "未同步"}</div></td>
                    <td className="pr-4">{!source.enabled ? "仅管理员" : source.groups.length ? `${source.groups.length} 个组` : "全体成员"}</td>
                    <td className="pr-4">{!source.enabled ? "已停用" : source.subscribed ? "默认订阅" : "可选订阅"}
                        <div className="mt-1 max-w-48 whitespace-normal text-xs text-muted-foreground">{!source.enabled
                            ? source.license.startsWith("待核对") ? source.license : "保留已同步内容，仅管理员可见"
                            : source.interval ? `每 ${source.interval} 分钟同步` : "手动同步"}</div></td>
                    <td className="text-right">
                        <Button asChild variant="ghost" size="sm"><a href={`/admin/prompts?source=${source.id}`}>查看内容</a></Button>
                        <Button variant="ghost" size="sm" disabled={!!syncing} onClick={() => void synchronize(entry)}>
                            <RefreshCw className={syncing === source.id ? "animate-spin" : ""} />同步</Button>
                        <Button variant="ghost" size="sm" onClick={() => void canvasApi<SyncRecord[]>(`${path}/${source.id}/logs`)
                            .then(rows => setLogs({ name: source.name, rows }), reason => setError(errorMessage(reason)))}><History />记录</Button>
                        <Button variant="ghost" size="sm" onClick={() => setEditing(entry)}><Pencil />编辑</Button></td>
                </tr>;
            })}</tbody>
        </table></div>}
        <Dialog open={!!logs} onOpenChange={open => { if (!open) setLogs(undefined); }}>
            <DialogContent className="max-h-[85dvh] overflow-auto">
                <DialogHeader><DialogTitle>{logs?.name} · 同步记录</DialogTitle>
                    <DialogDescription>失败时保留上次成功同步的内容。</DialogDescription></DialogHeader>
                {logs?.rows.length ? logs.rows.map(row => <div key={row.at} className="border-t pt-3 text-sm">
                    <time className="text-xs text-muted-foreground">{new Date(row.at).toLocaleString()}</time>
                    <p>{row.error || `共 ${row.count} 条，新增 ${row.added} 条，更新 ${row.changed} 条`}</p>
                </div>) : <p>尚无同步记录</p>}
            </DialogContent>
        </Dialog>
        <Dialog open={!!editing} onOpenChange={open => { if (!open) setEditing(undefined); }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader><DialogTitle>{editing?.version ? "编辑提示词来源" : "新增提示词来源"}</DialogTitle>
                    <DialogDescription>发布前请确认有权分发提示词及示例图。停用后成员无法再查询此来源。</DialogDescription></DialogHeader>
                {editing && data && <SourceForm entry={editing} groups={data.groups} onSave={() => { setEditing(undefined); reload(); }} />}
            </DialogContent>
        </Dialog>
    </main>;
}
