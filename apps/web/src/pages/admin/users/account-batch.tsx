import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { AccountBatch, QuotaSettings } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

export function AccountBatchDialog({close,changed}:{close:()=>void;changed:()=>void}) {
    const [action,setAction] = useState<AccountBatch["action"]>("invite");
    const [groups,setGroups] = useState<QuotaSettings["groups"]>();
    const [groupId,setGroupId] = useState("");
    const [names,setNames] = useState("");
    const [plan,setPlan] = useState<AccountBatch>();
    const [result,setResult] = useState<AccountBatch>();
    const [copied,setCopied] = useState("");
    const [manual,setManual] = useState("");
    const [busy,setBusy] = useState(false);
    const [error,setError] = useState("");
    const invite = action==="invite";
    const eligible = plan?.rows.filter(row => !row.skip) ?? [];
    const links = invite && !!result;
    useEffect(() => {
        if (invite || groups) return;
        void canvasApi<QuotaSettings>("/admin/quotas").then(data => setGroups(data.groups),reason => setError(errorMessage(reason)));
    },[invite,groups]);
    useEffect(() => {
        if (!links) return;
        function protect(event:BeforeUnloadEvent) {
            event.preventDefault();
            event.returnValue = "";
        }
        window.addEventListener("beforeunload",protect);
        return () => window.removeEventListener("beforeunload",protect);
    },[links]);
    async function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy || result) return;
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setError("");
        try {
            if (!plan) {
                setPlan(await canvasApi<AccountBatch>("/admin/users/batch/preview",{
                    action,groupId:invite || groupId==="remove" ? null : groupId,names:names.split(/\r?\n/).map(name => name.trim()).filter(Boolean),
                }));
                return;
            }
            const data = await canvasApi<AccountBatch>("/admin/users/batch",{
                action:plan.action,groupId:plan.groupId,version:plan.version,names:eligible.map(row => row.username),
                reason:form.get("reason") ?? "",password:form.get("password"),
            });
            setResult(data);
            changed();
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" onPointerDownOutside={event => {if (links) event.preventDefault();}}>
            <DialogHeader>
                <DialogTitle>{result ? `已处理 ${result.rows.length} 个账号` : plan ? "确认处理范围" : "批量操作"}</DialogTitle>
                <DialogDescription>{invite ? links ? "链接只显示一次，请按账号分别复制并单独交给本人。关闭后需要重新邀请才能获取新链接。"
                    : "仅为新账号创建普通用户邀请。已有账号的邀请和密码保持不变。"
                    : "调整用户组会改变继承的配额和推荐目录。保留个人例外、职责、作品及密钥。"}</DialogDescription>
            </DialogHeader>
            <form onSubmit={submit} className="grid gap-4 text-sm">
                {!plan ? <fieldset className="grid gap-4" disabled={busy}>
                    <label className="grid gap-2">操作
                        <select className="h-11 rounded-md border bg-background px-3" value={action}
                            onChange={event => {setAction(event.target.value as AccountBatch["action"]);setError("");}}>
                            <option value="invite">批量邀请</option><option value="group">调整用户组</option>
                        </select>
                    </label>
                    {!invite && <label className="grid gap-2">目标用户组
                        <select required className="h-11 rounded-md border bg-background px-3" value={groupId} disabled={!groups}
                            onChange={event => setGroupId(event.target.value)}>
                            <option value="" disabled>选择用户组</option>
                            <option value="remove">移出当前用户组</option>
                            {groups?.map(group => <option value={group.id} key={group.id}>{group.name}</option>)}
                        </select>
                    </label>}
                    <label className="grid gap-2">登录名，每行一个
                        <textarea className="rounded-md border bg-background p-3 focus-visible:outline-ring" rows={6} required value={names}
                            onChange={event => setNames(event.target.value)} placeholder={"lin\nchen"} />
                    </label>
                    <Button className="justify-self-end" disabled={!names.trim() || (!invite && (!groupId || !groups))}>预览处理范围</Button>
                </fieldset> : <>
                    <p>{invite ? "生成邀请链接" : `目标组 · ${plan.group ?? "移出当前用户组"}`} · {eligible.length} 个可处理，跳过 {plan.rows.length-eligible.length} 个</p>
                    <ol className="max-h-[36dvh] divide-y overflow-y-auto border-y">
                        {(result?.rows ?? plan.rows).map((row,index) => <li key={index} className="flex flex-wrap items-center gap-2 py-3">
                            <span className="min-w-0 flex-1 break-all font-medium">{row.username}</span>
                            {row.link ? <>
                                <span className="text-xs text-muted-foreground">有效至 {new Date(row.link.expires).toLocaleString("zh-CN")}</span>
                                <Button variant="outline" type="button" aria-label={`复制 ${row.username} 的邀请链接`} onClick={async () => {
                                    setManual("");
                                    setCopied("");
                                    try { await navigator.clipboard.writeText(row.link!.url);setCopied(row.username);setError(""); }
                                    catch {setManual(row.username);setError("复制失败，请选中对应账号的链接手动复制。");}
                                }}>{copied===row.username ? <><Check />已复制</> : <><Copy />复制链接</>}</Button>
                                {manual===row.username && <Input readOnly aria-label={`${row.username} 的一次性链接`} value={row.link.url} onFocus={event => event.target.select()} />}
                            </> : <span className="text-muted-foreground">{row.skip ?? (invite ? "待邀请" : `${row.previous ?? "未分组"} → ${plan.group ?? "未分组"}`)}</span>}
                        </li>)}
                    </ol>
                    {result ? <>
                        <p className="break-all text-xs text-muted-foreground">审计请求 ID · {result.requestId}</p>
                        <Button type="button" className="justify-self-end" onClick={close}>{links ? "已保存链接，关闭" : "完成"}</Button>
                    </> : <>
                        {eligible.length>0 && <>
                            {!invite && <label className="grid gap-2">变更原因<Input name="reason" required /></label>}
                            <label className="grid gap-2">管理员密码<Input name="password" type="password" autoComplete="current-password" required /></label>
                        </>}
                        <div className="flex flex-wrap justify-end gap-2">
                            <Button type="button" variant="outline" disabled={busy} onClick={() => {
                                setPlan(undefined);setError("");setGroups(undefined);
                            }}>返回编辑</Button>
                            <Button disabled={busy || !eligible.length}>{busy ? "正在处理…" : `确认${invite ? "邀请" : "调整"} ${eligible.length} 个账号`}</Button>
                        </div>
                    </>}
                </>}
                {error && <p role="alert" className="text-destructive">{error}</p>}
            </form>
        </DialogContent>
    </Dialog>;
}
