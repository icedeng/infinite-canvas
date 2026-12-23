import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Plus, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { RegistrationCode } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/security/codes";

export function RegistrationCodes({ enabled }: { enabled: boolean }) {
    const [items, setItems] = useState<RegistrationCode[]>([]);
    const [loading, setLoading] = useState(true);
    const [failure, setFailure] = useState("");
    const [target, setTarget] = useState<RegistrationCode | "create">();

    async function refresh() {
        setLoading(true);
        setFailure("");
        try { setItems(await canvasApi<RegistrationCode[]>(path)); }
        catch (reason) { setFailure(errorMessage(reason)); }
        finally { setLoading(false); }
    }
    useEffect(() => { void refresh(); }, []);

    return <section id="codes" className="mt-10 space-y-4 border-t pt-6 text-sm">
        <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-lg font-semibold">邀请码</h2>
            <Button variant="ghost" aria-label="刷新邀请码" disabled={loading} onClick={() => void refresh()}><RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} /></Button>
            <Button variant="outline" disabled={!enabled || loading} onClick={() => setTarget("create")}><Plus />生成邀请码</Button>
        </div>
        <p className="leading-6 text-muted-foreground">{enabled ? "每成功注册一个账号扣一次，次数用完或撤销后失效。点击尾号查看使用记录。" : "请先选择「邀请码注册」或「混合注册」并确认更新安全策略。重新启用后，未撤销且有剩余次数的码可继续使用。"}</p>
        {failure ? <p role="alert" className="text-destructive">{failure}</p> : <ul className="divide-y border-y">
            {items.map(item => {
                const remaining = item.maxUses - item.used;
                return <li key={item.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3 tabular-nums">
                    <div className="mr-auto">
                        <a className="font-mono font-medium underline underline-offset-4" href={`/admin/audit?resourceId=${item.id}`}>…{item.hint}</a>
                        <p className="mt-1 text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false })}</p>
                    </div>
                    <span>已用 {item.used} / {item.maxUses}</span>
                    <span className="min-w-16">{item.revoked ? "已撤销" : !remaining ? "已用完" : enabled ? `剩余 ${remaining}` : "已暂停"}</span>
                    <Button variant="ghost" disabled={loading || item.revoked || !remaining} onClick={() => setTarget(item)}>撤销</Button>
                </li>;
            })}
            {!items.length && <li className="py-5 text-center text-muted-foreground">{loading ? "正在读取…" : "尚未生成邀请码"}</li>}
        </ul>}
        {target && <CodeDialog target={target} close={() => setTarget(undefined)} refresh={refresh} />}
    </section>;
}

function CodeDialog({ target, close, refresh }: { target: RegistrationCode | "create"; close: () => void; refresh: () => void }) {
    const [code, setCode] = useState("");
    const [copied, setCopied] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const create = target === "create";

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        const action = create ? { maxUses: Number(data.get("maxUses")) } : { revoke: target.id };
        setBusy(true);
        setError("");
        try {
            const result = await canvasApi<{ code?: string }>(path, { ...action, password: data.get("password") });
            if (result.code) setCode(result.code);
            else close();
            refresh();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }

    return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
        <DialogContent onPointerDownOutside={event => { if (code) event.preventDefault(); }}>
            <DialogHeader>
                <DialogTitle>{code ? "邀请码已生成" : create ? "生成邀请码" : "撤销邀请码"}</DialogTitle>
                <DialogDescription>{code ? "完整邀请码只显示一次，请复制后单独发给受邀人。" : create ? "填写此码可注册的账号总数。" : `尾号 ${target.hint} 的邀请码将永久失效，已注册账号不受影响。`}</DialogDescription>
            </DialogHeader>
            {code ? <>
                <Input readOnly aria-label="完整邀请码" className="font-mono" value={code} onFocus={event => event.target.select()} />
                <Button onClick={async () => {
                    try { await navigator.clipboard.writeText(code); setCopied(true); setError(""); }
                    catch { setError("请选中邀请码手动复制"); }
                }}>{copied ? <Check /> : <Copy />}{copied ? "已复制" : "复制邀请码"}</Button>
            </> : <form onSubmit={submit} className="grid gap-4 text-sm">
                {create && <label className="grid gap-2">可使用次数<Input name="maxUses" type="number" min={1} step={1} required /></label>}
                <label className="grid gap-2">验证管理员密码<Input name="password" type="password" autoComplete="current-password" required /></label>
                <Button disabled={busy} variant={create ? "default" : "destructive"}>{create ? "确认生成" : "确认撤销"}</Button>
            </form>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </DialogContent>
    </Dialog>;
}
