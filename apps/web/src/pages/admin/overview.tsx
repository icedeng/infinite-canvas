import { useEffect, useState, type FormEvent } from "react";
import { RefreshCw, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { taskStates, type AdminOverview, type AuditEvent } from "@infinite-canvas/shared/wayvia";
import { canvasApi, CanvasApiError, errorMessage } from "@/lib/canvas-api";

const page = "mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12";
const date = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const actions: Record<string, string> = {
    "report.export":"导出脱敏汇总",
    "catalog.publish":"发布渠道或模型目录",
    "quota.members":"批量调整用户组",
    "staging.preview":"预演暂存清理", "staging.removed":"移除暂存副本", "staging.stopped":"停止暂存清理",
    ops:"设为运维", reviewer:"设为内容审核员", member:"恢复普通用户",
    "channel.pause": "暂停个人渠道", "channel.resume": "恢复个人渠道",
    "platform.create": "新增平台渠道", "platform.update": "更新平台渠道",
    "platform.enable": "启用平台渠道", "platform.disable": "停用平台渠道",
    "review.pending": "标记待复核", "review.verified": "核实结果并解除限制", "review.restricted": "限制结果展示",
    "security.update": "更新账号安全策略", "login.limited": "登录尝试受限", "admin.recover": "服务端恢复管理员",
    "code.create": "生成邀请码", "code.revoke": "撤销邀请码", "register.code": "邀请码注册",
    "register.apply": "提交注册申请", approve: "通过注册申请", reject: "拒绝注册申请",
    "plugins.publish": "发布已审核插件",
    "quota.update": "更新平台配额", "site.normal": "发布正常模式", "site.paused": "暂停生成",
    "site.prepare": "发布维护预告", "site.readonly": "进入只读维护",
    "incident.acknowledged": "确认告警", "incident.recovered": "确认恢复", "incident.closed": "关闭告警",
    "backup.saved": "登记备份成功", "backup.failed": "登记备份失败", "backup.verified": "登记恢复演练通过",
    "backup.invalid": "登记恢复演练失败", "backup.requested": "登记恢复申请",
    "login.denied": "登录失败","admin.denied": "拒绝管理访问","recheck.denied": "管理员密码验证失败",
    "asset.check.ready": "原件信息匹配","asset.check.missing": "未找到原件","asset.check.mismatch": "原件信息不匹配",
    "project.delete": "移入画布回收站","project.restore": "恢复画布",
    "policy.save": "更新模型访问策略",
    "queue.accept.pause": "接收任务并暂停领取", "queue.closed.pause": "暂停接收和领取任务",
    "queue.accept.resume": "接收并调度任务", "queue.closed.resume": "停止接收并调度已有任务",
    "task.cancel.cancelled": "取消排队", "task.cancel.unknown": "停止处理，待核实上游",
    "task.resume.queued": "恢复排队", "task.resume.waiting": "恢复视频查询", "task.resume.archiving": "补归档",
    "task.resume.skipped":"复核时跳过恢复",
    "task.preview": "授权查看生成结果", "task.detail": "查看任务详情",
    "task.reference": "授权查看任务参考图", "task.reference.denied": "拒绝查看任务参考图",
    "results.search": "浏览生成结果", "results.detail": "查看生成参数与输入",
    "results.thumbnail": "授权查看结果缩略图", "results.reference": "授权查看参考素材",
    "task.preview.denied": "拒绝查看生成结果", "task.detail.denied": "拒绝查看任务详情",
    bootstrap: "初始化管理员", login: "登录", activate: "激活账号", "password-reset": "完成密码重置",
    create: "创建邀请", invite: "重新邀请", reset: "签发重置链接", revoke: "撤销链接",
    disable: "禁用账号", enable: "恢复账号", logout: "全端下线", "session.revoke": "下线指定会话",
    promote: "授予管理权限", demote: "撤销管理权限", "storage.create": "保存存储草稿",
    "storage.test": "开始存储验证", "storage.test.passed": "存储验证通过",
    "storage.test.failed": "存储验证失败", "storage.enable": "启用存储配置",
};

function failure(reason: unknown) {
    if (reason instanceof CanvasApiError && [401, 403].includes(reason.status)) location.replace("/");
    return errorMessage(reason);
}

export function OverviewPage() {
    const [data, setData] = useState<AdminOverview>();
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    async function refresh() {
        setLoading(true);
        setError("");
        try { setData(await canvasApi<AdminOverview>("/admin/overview")); }
        catch (reason) { setData(undefined); setError(failure(reason)); }
        finally { setLoading(false); }
    }
    useEffect(() => { void refresh(); }, []);
    return <main className={page}>
        <div className="flex items-center justify-between">
            <h1 className="text-2xl font-semibold tracking-tight">概览与用量</h1>
            <Button variant="ghost" className="h-11" disabled={loading} onClick={() => void refresh()}><RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} />刷新</Button>
        </div>
        <p role="status" className="mt-2 text-sm text-muted-foreground">{error || (data ? `统计时间 ${date(data.at)}` : "正在读取统计…")}</p>
        {data && <>
            <dl className="my-7 grid grid-cols-2 gap-6 border-y py-6 sm:grid-cols-3 lg:grid-cols-6">
                {Object.entries({ 已启用: data.active, 待审批: data.reviewing, 已拒绝: data.rejected, 待激活: data.pending, 已禁用: data.disabled, 有效会话: data.sessions }).map(([label, value]) =>
                    <div key={label}><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-1 text-3xl font-medium tabular-nums">{value}</dd></div>)}
            </dl>
            <div className="mb-9 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <p>{!data.storageConfigured ? "存储模块未配置" : data.storage ? `当前写入目标 · ${data.storage}` : "尚未启用写入目标"}</p>
                <a className="underline underline-offset-4" href="/admin/storage">{data.storage ? "管理存储" : "配置存储并验证读写"}</a>
                <a className="underline underline-offset-4" href="/admin/operations">运行状态、告警与备份</a>
                <a className="underline underline-offset-4" href="/admin/users">用户与邀请</a>
                {data.reviewing > 0 && <a className="font-medium underline underline-offset-4" href="/admin/users?status=reviewing">处理 {data.reviewing} 条注册申请</a>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">全站生成任务</h2>
                <div className="flex flex-wrap items-center gap-4 text-sm">
                    <a href="/admin/reports" className="underline underline-offset-4">趋势与汇总</a>
                    <Button variant="outline" asChild><a href="/admin/tasks">全部任务与结果</a></Button>
                </div>
            </div>
            <div className="mb-8 mt-3 flex flex-wrap gap-2">
                {Object.entries(taskStates).map(([status,label]) => <Button asChild variant="outline" key={status}>
                    <a href={`/admin/tasks?status=${status}`}>{label} <span className="tabular-nums">{data.tasks[status] ?? 0}</span></a>
                </Button>)}
            </div>
            <h2 className="text-lg font-semibold">账号用量</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">按已归档文件统计，重复引用只计一次。待确认仅统计有效预占。选择账号查看配额明细。</p>
            <div className="overflow-x-auto">
                <table className="w-full whitespace-nowrap text-right text-sm tabular-nums" aria-label="账号用量">
                    <thead className="border-y bg-muted/40 text-muted-foreground"><tr>{["账号", "画布", "原件", "预览", "待确认", "归档字节"].map(label =>
                        <th key={label} className="px-3 py-3 font-medium first:text-left">{label}</th>)}</tr></thead>
                    <tbody>{data.usage.map(item => <tr className="border-b hover:bg-muted/30" key={item.username}>
                        <td className="max-w-48 truncate px-3 py-4 text-left"><a href={`/admin/usage?username=${encodeURIComponent(item.username)}`} className="underline underline-offset-4" title={`查看 ${item.username} 的用量`}>{item.username}</a></td>
                        {[item.projects, item.originals, item.previews, item.pending, Number(item.bytes)].map((value, index) => <td className="px-3" key={index}>{value.toLocaleString()}</td>)}
                    </tr>)}</tbody>
                </table>
            </div>
        </>}
    </main>;
}

export function AuditPage() {
    const filters = new URLSearchParams(location.search);
    const [events, setEvents] = useState<AuditEvent[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    async function load(before?: string) {
        setLoading(true);
        setError("");
        const params = new URLSearchParams(location.search);
        params.set("count", "30");
        if (before) params.set("before", before);
        try {
            const data = await canvasApi<{ items: AuditEvent[]; next: string | null }>(`/admin/audit-logs?${params}`);
            setEvents(previous => before ? previous.concat(data.items) : data.items);
            setNext(data.next);
        } catch (reason) { setError(failure(reason)); }
        finally { setLoading(false); }
    }
    useEffect(() => { void load(); }, []);
    function search(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const params = new URLSearchParams({ username: String(fields.get("username")).trim(), action: String(fields.get("action")) });
        for (const key of ["requestId","resourceId"]) {
            const value = String(fields.get(key)).trim();
            if (value) params.set(key,value);
        }
        history.replaceState(null, "", `?${params}`);
        setEvents([]);
        setNext(null);
        void load();
    }
    return <main className={page}>
        <h1 className="text-2xl font-semibold tracking-tight">操作审计</h1>
        <form onSubmit={search} className="my-6 flex flex-wrap gap-2">
            <Input name="username" type="search" aria-label="操作人或目标账号" className="h-11 min-w-40 flex-1 sm:max-w-xs" defaultValue={filters.get("username") ?? ""} placeholder="操作人或目标账号全名" />
            <Input name="requestId" type="search" aria-label="请求 ID" className="h-11 min-w-40 flex-1" defaultValue={filters.get("requestId") ?? ""} placeholder="请求 ID" />
            <Input name="resourceId" type="search" aria-label="资源或输出 ID" className="h-11 min-w-40 flex-1" defaultValue={filters.get("resourceId") ?? ""} placeholder="资源或输出 ID" />
            <select name="action" defaultValue={filters.get("action") ?? ""} aria-label="操作类型" className="h-11 rounded-md border bg-background px-2">
                <option value="">全部操作</option>
                {Object.entries(actions).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
            <Button disabled={loading} className="h-11"><Search />查询</Button>
        </form>
        <ol className="divide-y border-t">
            {events.map(event => <li key={event.id} className="grid gap-2 py-4 text-sm sm:grid-cols-[11rem_1fr]">
                <time className="tabular-nums text-muted-foreground" dateTime={event.createdAt}>{date(event.createdAt)}</time>
                <div className="min-w-0 break-all">
                    <strong className="font-medium">{actions[event.action] ?? event.action}</strong>
                    <span className="ml-3">{event.actor ?? "系统"}{event.subject && event.subject !== event.actor ? ` → ${event.subject}` : ""}</span>
                    <details className="mt-1 text-xs text-muted-foreground"><summary className="w-fit cursor-pointer py-1">请求详情</summary>
                        <p>请求 ID {event.requestId}</p>{event.resourceId && <p>资源 ID {event.resourceId}</p>}
                        {event.outputId && <p>输出 ID {event.outputId}</p>}
                    </details>
                </div>
            </li>)}
        </ol>
        <p role="status" className="my-5 text-center text-muted-foreground">{loading ? "正在加载…" : error || (!events.length ? "没有匹配的审计记录" : "")}</p>
        {next && <Button disabled={loading} className="mx-auto flex" variant="outline" onClick={() => void load(next)}>加载更多</Button>}
    </main>;
}
