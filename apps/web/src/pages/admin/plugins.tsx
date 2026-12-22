import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { PluginPolicy } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/plugins";
export function PluginsPage() {
    const [policy,setPolicy] = useState<PluginPolicy>();
    const [error,setError] = useState("");
    const [busy,setBusy] = useState(false);
    useEffect(() => {
        void canvasApi<PluginPolicy>(path).then(setPolicy,reason => setError(errorMessage(reason)));
    },[]);
    async function save(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!policy || busy) return;
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        try {
            await canvasApi(path,{ password:fields.get("password"), version:policy.version, enabled:fields.getAll("enabled") });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); setBusy(false); }
    }
    return <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight">已审核插件</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">仅允许选择本次部署清单内的版本，每个插件可启用一个版本。停用后保留画布节点、独立作品和附件。
            <a className="ml-2 underline underline-offset-4" href="/admin/policy">管理模型调用方式</a></p>
        {!policy && !error && <p role="status" className="mt-6">正在核对部署清单…</p>}
        {policy && <form className="mt-6 space-y-6" onSubmit={save}>
            {policy.unavailable>0 && <p role="alert">原配置有 {policy.unavailable} 个版本或依赖已不可用，已停止加载。发布时将移除这些启用记录。</p>}
            {!policy.records.length && <p className="border-y py-6">当前未部署已审核插件。工作台只加载内置功能。</p>}
            <ul className="divide-y">{policy.records.map(record => {
                const { id,name } = record.package.infiniteCanvas;
                const generation = record.clientFiles!.generation;
                return <li className="py-5" key={generation}>
                    <label className="flex items-center gap-3 font-medium">
                        <input type="checkbox" name="enabled" defaultChecked={record.enabled} value={generation} />
                        {name} · {record.package.version} · {record.enabled ? "已启用" : "未启用"}
                    </label>
                    <p className="my-2 break-words text-sm">{id} · 插件 API v{record.pluginApi} · {record.affected} 部作品使用此插件</p>
                    <p className="break-all text-sm text-muted-foreground">版本摘要 {generation}</p>
                    {record.dependencies.map(dep => <p className="break-all text-sm" key={dep}>依赖 {policy.records.find(item => item.clientFiles!.generation===dep)?.package.infiniteCanvas.name ?? "未部署"} · {dep}</p>)}
                </li>;
            })}</ul>
            {!!(policy.records.length || policy.unavailable) && <>
                <p className="text-sm">发布将更新全站画布的插件。仅启用经过审核、可访问当前用户工作区的可信代码。</p>
                <label className="grid max-w-sm gap-2 text-sm">管理员密码<Input type="password" name="password" required autoComplete="current-password" /></label>
                <Button disabled={busy}>确认发布插件清单</Button>
            </>}
        </form>}
        {error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
    </main>;
}
