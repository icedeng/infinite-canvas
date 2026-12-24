import { useEffect, useState, type FormEvent } from "react";
import { Check, ChevronRight, Copy, RefreshCw, Search, ShieldCheck, UserPlus } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { duties, type AccountLink, type ManagedSession, type ManagedUser, type UserAction, type WayviaAccount } from "@infinite-canvas/shared/wayvia";
import { CanvasApiError, canvasApi, errorMessage } from "@/lib/canvas-api";
import { AccountBatchDialog } from "./users/account-batch";

const labels = { reviewing: "待审批", rejected: "已拒绝", pending: "待激活", active: "已启用", disabled: "已禁用" };
const actions: Record<UserAction, [string, string]> = {
    approve: ["通过申请", "请先核实申请人身份。通过后，申请人可使用注册时的密码登录普通账号。"],
    reject: ["拒绝申请", "申请人将无法登录。账号名保留，管理员之后可以重新邀请。"],
    invite: ["重新邀请", "旧邀请链接或申请时设置的密码将立即失效。请将新链接单独交给受邀人设置密码。"],
    reset: ["重置密码", "将生成一次性链接。用户设置新密码后，原有会话全部失效。"],
    revoke: ["撤销链接", "此次邀请或重置链接将立即失效。"],
    disable: ["禁用账号", "用户将立即退出所有设备。已有数据会保留。"],
    enable: ["恢复账号", "用户可以重新登录，原有会话不会恢复。"],
    logout: ["全端下线", "所有会话立即失效，用户需要重新登录。"],
    promote: ["授予管理员权限", "该用户将能管理全站账号，查看所有生成任务的本轮聊天输入、提示词、朗读文本、参考图和生成结果。原有会话和链接将失效。"],
    demote: ["撤销管理员权限", "该用户将恢复为普通用户，原有会话和链接立即失效。"],
    reviewer: ["设为内容审核员", "仅可查看管理员逐项指派的生成结果。原有职责、会话和重置链接立即失效。"],
    ops: ["设为运维", "仅可查看故障任务标识、请求标识、类型、状态和时间。原有职责、会话和重置链接立即失效。"],
    member: ["恢复普通用户", "撤销专职访问权限，已指派的结果不再授权。原有会话和重置链接立即失效。"],
};
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const endpoint = "/admin/users";

function available(user: ManagedUser): UserAction[] {
    const options: UserAction[] = [];
    if (user.status === "reviewing") return ["approve", "reject"];
    if (user.status === "rejected") return ["invite"];
    if (user.status === "disabled") return ["enable"];
    if (user.status === "pending") options.push("invite");
    else {
        options.push("reset", user.admin ? "demote" : "promote", "disable");
        if (!user.admin) for (const duty of ["member","ops","reviewer"] as const) {
            if (user.duty!==duty) options.push(duty);
        }
        if (user.sessions) options.push("logout");
    }
    if (user.linkExpires && Date.parse(user.linkExpires) > Date.now()) options.push("revoke");
    return options;
}

export function UsersPage({ account }: { account: WayviaAccount }) {
    const [users, setUsers] = useState<ManagedUser[]>([]);
    const [loading, setLoading] = useState(true);
    const [failure, setFailure] = useState("");
    const [search, setSearch] = useState("");
    const [status, setStatus] = useState<ManagedUser["status"] | "all">(() => new URLSearchParams(location.search).get("status") === "reviewing" ? "reviewing" : "all");
    const [selected, setSelected] = useState<ManagedUser | "create">();
    const [batch,setBatch] = useState(false);
    const [notice, setNotice] = useState("");
    const reviewing = users.filter(user => user.status === "reviewing").length;
    const visible = users.filter(user => (status === "all" || user.status === status) && user.username.toLowerCase().includes(search.trim().toLowerCase()));

    async function refresh() {
        setLoading(true);
        setFailure("");
        try { setUsers(await canvasApi<ManagedUser[]>(endpoint)); }
        catch (reason) {
            setUsers([]);
            if (reason instanceof CanvasApiError && [401, 403].includes(reason.status)) location.replace("/");
            else setFailure(errorMessage(reason));
        } finally { setLoading(false); }
    }
    useEffect(() => { void refresh(); }, []);

    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex flex-wrap items-center gap-2">
            <h1 className="mr-auto text-2xl font-semibold tracking-tight">用户与邀请</h1>
            <Button variant="ghost" className="h-11" asChild><a href="/admin/security#registration">注册设置</a></Button>
            <Button variant="outline" className="h-11" onClick={() => setBatch(true)}>批量操作</Button>
            <Button className="h-11" onClick={() => setSelected("create")}><UserPlus />邀请用户</Button>
        </div>
        <div className="mt-7 flex flex-wrap items-center gap-2">
            <div className="relative min-w-36 flex-1 sm:max-w-xs">
                <Search aria-hidden className="absolute left-3 top-3.5 size-4 text-muted-foreground" />
                <Input type="search" placeholder="搜索账号" aria-label="搜索账号" value={search} onChange={event => { setSearch(event.target.value); setNotice(""); }} className="h-11 pl-9" />
            </div>
            <select aria-label="账号状态" className="h-11 rounded-md border border-input bg-background px-2" value={status} onChange={event => { setStatus(event.target.value as typeof status); setNotice(""); }}>
                <option value="all">全部状态</option>
                {Object.entries(labels).map(([id, text]) => <option key={id} value={id}>{id === "reviewing" ? `待审批 (${reviewing})` : text}</option>)}
            </select>
            <Button variant="ghost" className="size-11 sm:ml-auto" aria-label="刷新用户列表" onClick={() => void refresh()} disabled={loading}><RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} /></Button>
        </div>
        <div role="status" className="my-4 text-sm text-muted-foreground">{loading ? "正在加载账号…" : failure || notice || `共 ${visible.length} 个账号`}</div>
        {!failure && <table className="w-full table-fixed border-collapse text-left text-sm tabular-nums" aria-label="用户账号" aria-busy={loading}>
            <thead className="border-y bg-muted/40 text-muted-foreground"><tr>
                <th className="py-3 pl-3 font-medium">账号</th><th className="w-20 font-medium sm:w-28">状态</th>
                <th className="hidden w-24 font-medium md:table-cell">有效会话</th><th className="hidden w-52 font-medium sm:table-cell">最近登录</th><th className="w-20 pr-3 text-right font-medium">操作</th>
            </tr></thead>
            <tbody>{visible.map(user => <tr key={user.id} className="border-b hover:bg-muted/30">
                <td className="py-4 pl-3 pr-2"><div className="truncate font-medium" title={user.username}>{user.username}</div>
                    <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">{user.admin && <ShieldCheck className="size-3.5" />}{user.admin ? "管理员" : duties[user.duty]}</div>
                </td>
                <td>{labels[user.status]}</td><td className="hidden md:table-cell">{user.sessions}</td>
                <td className="hidden sm:table-cell">{user.lastLogin ? date(user.lastLogin) : "尚未登录"}</td>
                <td className="text-right"><Button variant="ghost" className="h-11 gap-1" onClick={() => setSelected(user)}>
                    {user.id === account.id ? "本人" : user.status === "reviewing" ? "审批" : "管理"}<span className="sr-only"> {user.username}</span><ChevronRight />
                </Button></td>
            </tr>)}</tbody>
        </table>}
        {!failure && !loading && !visible.length && <p className="py-12 text-center text-muted-foreground">{status === "reviewing" && !reviewing ? "暂无待审批的注册申请。" : "没有匹配的账号，请修改搜索条件。"}</p>}
        {batch && <AccountBatchDialog close={() => setBatch(false)} changed={() => void refresh()} />}
        {selected && <UserDialog selected={selected} own={selected !== "create" && selected.id === account.id} close={() => setSelected(undefined)} changed={message => {
            setNotice(message);
            void refresh();
        }} />}
    </main>;
}

function UserDialog({ selected, own, close, changed }: { selected: ManagedUser | "create"; own: boolean; close: () => void; changed: (message: string) => void }) {
    const user = selected === "create" ? undefined : selected;
    const [action, setAction] = useState<UserAction>();
    const [pending, setPending] = useState(false);
    const [link, setLink] = useState<AccountLink>();
    const [error, setError] = useState("");
    const [copied, setCopied] = useState(false);
    const [sessions, setSessions] = useState<ManagedSession[]>([]);
    const [session, setSession] = useState<ManagedSession>();
    const title = session ? "下线指定会话" : action ? actions[action][0] : user ? "管理账号" : "邀请用户";
    useEffect(() => {
        if (!user?.sessions) return;
        void canvasApi<ManagedSession[]>(`${endpoint}/${user.id}/sessions`).then(setSessions).catch(reason => setError(errorMessage(reason)));
    }, [user]);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
        const form = new FormData(event.currentTarget);
        setPending(true);
        setError("");
        try {
            const result = user ? await canvasApi<AccountLink | undefined>(`${endpoint}/${user.id}/actions`, { action, session: session?.id, password: form.get("password") })
                : await canvasApi<AccountLink>(endpoint, { username: form.get("username") });
            if (result) setLink(result);
            else close();
            changed(`${user?.username ?? form.get("username")} · ${title}已完成`);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }

    return <Dialog open onOpenChange={open => { if (!open && !pending) close(); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto" onPointerDownOutside={event => { if (link) event.preventDefault(); }}>
            <DialogHeader>
                <DialogTitle>{link ? "一次性链接已生成" : title}</DialogTitle>
                <DialogDescription className="break-all">{link ? `请在 ${date(link.expires)} 前单独交给本人。关闭后无法再次查看。` : user ? user.username : "填写受邀人的登录名，将生成一次性激活链接。"}</DialogDescription>
            </DialogHeader>
            {link ? <>
                <Input readOnly aria-label="一次性链接" value={link.url} onFocus={event => event.target.select()} />
                <Button className="h-11" onClick={async () => {
                    try { await navigator.clipboard.writeText(link.url); setCopied(true); setError(""); }
                    catch { setError("复制失败，请选中链接手动复制"); }
                }}>{copied ? <Check /> : <Copy />}{copied ? "已复制" : "复制链接"}</Button>
            </> : user && !action ? <>
                {user.status === "reviewing" || user.status === "rejected" ? <p className="text-sm text-muted-foreground">{labels[user.status]} · 申请时间 {date(user.createdAt)}</p> : <>
                    <p className="text-sm text-muted-foreground">{labels[user.status]} · 有效会话 {user.sessions}{user.linkExpires && ` · 链接${Date.parse(user.linkExpires) <= Date.now() ? "已过期" : `有效至 ${date(user.linkExpires)}`}`}</p>
                    <nav className="flex flex-wrap gap-4 text-sm underline underline-offset-4">
                        <a href={`/admin/results?userId=${user.id}`}>查看生成结果</a>
                        {Object.entries({ usage: "实际用量",quotas:"分组与配额",channels:"个人渠道",tasks: "任务与结果",inventory: "作品索引",audit: "审计记录" }).map(([path,label]) =>
                            <a key={path} href={`/admin/${path}?username=${encodeURIComponent(user.username)}`}>{label}</a>)}
                    </nav>
                </>}
                {sessions.length > 0 && <ul className="divide-y border-y">{sessions.map(item => <li key={item.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <div>{date(item.createdAt)} 登录<p className="text-xs text-muted-foreground">{date(item.expiresAt)} 到期 · {item.id.slice(0, 8)}</p></div>
                    {item.current ? <span className="text-muted-foreground">当前会话</span> : <Button variant="ghost" className="h-11" onClick={() => { setSession(item); setAction("logout"); }}>下线</Button>}
                </li>)}</ul>}
                {!own && <div className="divide-y">{available(user).map(id => <Button key={id} variant="ghost" className="h-12 w-full justify-between rounded-none" onClick={() => setAction(id)}>{actions[id][0]}<ChevronRight /></Button>)}</div>}
            </> : <form className="grid gap-4" onSubmit={submit}>
                {action ? <><p>{session ? `只撤销 ${date(session.createdAt)} 登录的会话 ${session.id.slice(0, 8)}，其他设备保持登录。` : actions[action][1]}</p><label className="grid gap-2">验证管理员密码<Input name="password" type="password" autoComplete="current-password" className="h-11" required /></label></>
                    : <label className="grid gap-2">登录名<Input name="username" autoComplete="off" placeholder="可使用中文、字母、数字及 _.@-" className="h-11" required /></label>}
                <Button className="h-11" type="submit" disabled={pending}>{pending ? "正在处理…" : action ? `确认${title}` : "生成邀请链接"}</Button>
            </form>}
            {error && <p role="alert" className="text-destructive">{error}</p>}
        </DialogContent>
    </Dialog>;
}
