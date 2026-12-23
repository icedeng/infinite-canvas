import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { cloudScripts, cloudScriptLabels, type ModelPolicy } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/model-policies";
const fields = [
    ["allowHosts", "允许的主机", "留空时平台渠道不限制 IP 范围，可使用 HTTP 或 HTTPS。个人渠道仍需使用公网 HTTPS 域名。"],
    ["denyHosts", "禁止的主机", "禁止规则优先。两份名单均填写域名或 IP，不含协议、端口、路径或通配符。"],
    ["disabledModels", "停用的模型", "填写上游模型 ID，精确匹配所有渠道中的同名模型。"],
] as const;

export function PolicyPage() {
    const [policy, setPolicy] = useState<ModelPolicy>();
    const [pending, setPending] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    async function load() {
        setError("");
        try { setPolicy(await canvasApi<ModelPolicy>(path)); }
        catch (reason) { setError(errorMessage(reason)); }
    }
    useEffect(() => { void load(); }, []);
    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!policy || pending) return;
        setPending(true);
        setMessage("");
        setError("");
        const data = new FormData(event.currentTarget);
        const lines = (field: string) => [...new Set(String(data.get(field)).split("\n").map(item => item.trim()).filter(Boolean))];
        try {
            await canvasApi(path, {
                password: data.get("password"), version: policy.version, allowHosts: lines("allowHosts"), denyHosts: lines("denyHosts"),
                disabledModels: lines("disabledModels"), disabledScripts: data.getAll("disabledScripts"),
            });
            await load();
            setMessage("策略已保存，后续调用按新规则检查。");
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight">模型访问策略</h1>
        <p className="mt-3 text-muted-foreground">规则适用于全站新请求，每行填写一项。已有渠道和生成结果将保留。</p>
        {!policy && !error && <p role="status" className="mt-5">正在读取策略…</p>}
        {policy && <form key={policy.version} onSubmit={save} className="mt-6 divide-y border-t">
            {fields.map(([id, label, help]) => <label key={id} className="grid gap-3 py-5 sm:grid-cols-2">
                <span className="font-medium">{label}<span className="mt-1 block text-sm font-normal text-muted-foreground">{help}</span></span>
                <textarea rows={3} className="w-full rounded-md border bg-background p-3 text-sm focus-visible:outline-ring" name={id} defaultValue={policy[id].join("\n")} spellCheck={false} />
            </label>)}
            <fieldset className="flex flex-wrap gap-5 py-5">
                <legend className="pt-4 font-medium">停用的调用方式</legend>
                {cloudScripts.map(id => <label className="flex items-center gap-2" key={id}>
                    <input type="checkbox" name="disabledScripts" value={id} defaultChecked={policy.disabledScripts.includes(id)} />
                    {cloudScriptLabels[id]}
                </label>)}
            </fieldset>
            <label className="grid gap-3 py-5 text-sm sm:grid-cols-2">
                <span>验证管理员密码<span className="mt-1 block text-muted-foreground">保存后立即影响所有账号的新请求。</span></span>
                <Input type="password" autoComplete="current-password" name="password" required />
            </label>
            <div className="flex items-center justify-between gap-3 py-5">
                <p role="status" className="text-sm text-muted-foreground">{message || `当前版本 ${policy.version}`}</p>
                <Button className="h-11" disabled={pending}>{pending ? "正在保存…" : "保存全站策略"}</Button>
            </div>
        </form>}
        {error && <p role="alert" className="mt-4 text-destructive">{error} <Button variant="outline" onClick={() => location.reload()}>重新加载</Button></p>}
    </main>;
}
