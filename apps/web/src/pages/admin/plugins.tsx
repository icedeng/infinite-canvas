import { useEffect, useState, type FormEvent } from "react";
import { History } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { PluginPolicy } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/plugins";
export function PluginsPage() {
    const groupId = new URLSearchParams(location.search).get("groupId") || null;
    const [policy,setPolicy] = useState<PluginPolicy>();
    const [draft,setDraft] = useState<string[] | null>(null);
    const [error,setError] = useState("");
    const [busy,setBusy] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        void canvasApi<PluginPolicy>(groupId ? `${path}?groupId=${encodeURIComponent(groupId)}` : path,undefined,controller.signal).then(data => {
            setPolicy(data);
            setDraft(data.inherited ? null : data.records.filter(row => row.enabled).map(row => row.clientFiles!.generation));
        },reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
        return () => controller.abort();
    },[groupId]);
    const selected = draft ?? policy?.defaults ?? [];
    const scope = policy?.groups.find(group => group.id===groupId)?.name ?? "全站默认";
    const changed = policy?.records.filter(row => row.enabled!==selected.includes(row.clientFiles!.generation)) ?? [];
    const invalid = selected.some(key => {
        const entry = policy?.records.find(row => row.clientFiles!.generation===key);
        return !entry || entry.dependencies.some(dep => !selected.includes(dep));
    });
    const unchanged = policy && !changed.length && (draft===null)===policy.inherited && (!policy.unavailable || !draft);
    async function save(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!policy || busy) return;
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        try {
            await canvasApi(path,{ password:fields.get("password"),reason:fields.get("reason"),
                version:policy.version,groupVersion:policy.groupVersion,groupId,enabled:draft });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); setBusy(false); }
    }
    return <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight">已审核插件</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">仅允许选择本次部署清单内的版本，每个插件可启用一个版本。停用后保留画布节点、独立作品和附件。
            <a className="ml-2 underline underline-offset-4" href="/admin/policy">管理模型调用方式</a></p>
        {!policy && !error && <p role="status" className="mt-6">正在核对部署清单…</p>}
        {error && <p role="alert" className="mt-4 text-destructive">{error} <a className="underline" href={path}>返回默认清单</a></p>}
        {policy && <form className="mt-6 space-y-5" onSubmit={save}>
            <div className="flex flex-wrap items-end gap-4 border-b pb-5 text-sm">
                <label className="grid min-w-0 gap-1.5">发布范围
                    <select className="h-10 min-w-0 rounded-md border bg-background px-2" value={groupId ?? ""} disabled={busy}
                        onChange={event => location.assign(event.target.value ? `${path}?groupId=${event.target.value}` : path)}>
                        <option value="">全站默认</option>
                        {policy.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
                    </select>
                </label>
                {groupId && <label className="flex h-10 items-center gap-2">
                    <input type="checkbox" checked={draft===null} disabled={busy} onChange={event => setDraft(event.target.checked ? null : policy.defaults)} />
                    继承全站默认清单
                </label>}
                <p className="w-full text-muted-foreground">范围内有 {policy.members} 个账号。{groupId ? "取消继承并清空选择，可停用本组所有插件。" : "仅影响未分组及继承默认清单的账号。"}</p>
            </div>
            {policy.unavailable>0 && <p role="alert">原配置有 {policy.unavailable} 个版本或依赖已不可用，已停止加载。发布独立清单时将移除失效版本。</p>}
            {!policy.records.length && <p className="border-y py-6">当前未部署已审核插件。工作台只加载内置功能。</p>}
            <ul className="divide-y">{policy.records.map(record => {
                const { id,name } = record.package.infiniteCanvas;
                const generation = record.clientFiles!.generation;
                return <li className="py-5" key={generation}>
                    <label className="flex items-center gap-3 font-medium">
                        <input type="checkbox" disabled={busy || draft===null} checked={selected.includes(generation)} onChange={event => {
                            const others = selected.filter(key => !policy.records.some(item => item.clientFiles!.generation===key && item.package.infiniteCanvas.id===id));
                            setDraft(event.target.checked ? [...others,generation] : others);
                        }} />
                        {name} · {record.package.version} · {record.enabled ? "当前已启用" : "当前未启用"}
                    </label>
                    <p className="my-2 break-words text-sm">{id} · 插件 API v{record.pluginApi} · {record.affected} 部作品使用此插件</p>
                    <p className="break-all text-sm text-muted-foreground">版本摘要 {generation}</p>
                    {record.dependencies.map(dep => <p className="break-all text-sm" key={dep}>依赖 {policy.records.find(item => item.clientFiles!.generation===dep)?.package.infiniteCanvas.name ?? "未部署"} · {dep}</p>)}
                </li>;
            })}</ul>
            {!!policy.history.length && <details className="border-y py-3 text-sm">
                <summary className="cursor-pointer"><History className="mr-2 inline size-4" />本范围发布记录</summary>
                {policy.history.map(row => <div key={row.version} className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 flex-1 break-words">版本 {row.version} · {row.actor} · {new Date(row.createdAt).toLocaleString("zh-CN")} · {row.reason}</p>
                    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setDraft(row.previous)}>载入此次变更前的清单</Button>
                </div>)}
            </details>}
            {invalid && <p role="alert" className="text-destructive">所选版本或依赖未部署或未勾选，请核对清单。<Button type="button" variant="link" onClick={() => location.reload()}>重置选择</Button></p>}
            {!unchanged && !invalid && <>
                <div className="space-y-1 text-sm" aria-live="polite">
                    <p className="font-medium">{scope} · {draft===null ? "恢复继承" : `独立启用 ${draft.length} 个插件`}</p>
                    {changed.map(row => <p key={row.clientFiles!.generation}>{row.enabled ? "停用" : "启用"} {row.package.infiniteCanvas.name} {row.package.version} · 涉及 {row.affected} 部作品</p>)}
                    <p className="text-muted-foreground">启用的插件可访问当前用户工作区。发布后已打开的画布会刷新插件清单。</p>
                </div>
                <label className="grid max-w-sm gap-2 text-sm">变更原因<Input name="reason" required /></label>
                <label className="grid max-w-sm gap-2 text-sm">管理员密码<Input type="password" name="password" required autoComplete="current-password" /></label>
                <Button disabled={busy}>确认发布插件清单</Button>
            </>}
        </form>}
    </main>;
}
