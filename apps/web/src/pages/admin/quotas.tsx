import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { generationKinds, quotaRules, uploadKinds, type QuotaSettings, type QuotaUsage } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const names = {
    storage: "存储空间（字节）", file: "单文件（字节）", concurrent: "并发任务", queued: "媒体排队",
    image: "图片", video: "视频", audio: "音频", attachment: "插件附件", text: "文本", chat: "画布聊天",
};
const meters = ["storage", "concurrent", "queued", ...generationKinds] as const;
const path = "/admin/quotas";

export function UsagePage({ username }: { username?: string }) {
    const [usage, setUsage] = useState<QuotaUsage>();
    const [error, setError] = useState("");
    useEffect(() => {
        const url = username ? `/admin/usage?username=${encodeURIComponent(username)}` : "/me/usage";
        void canvasApi<QuotaUsage>(url).then(setUsage, reason => setError(errorMessage(reason)));
    }, [username]);
    return <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        <a className="text-sm underline underline-offset-4" href={username ? "/admin/users" : "/canvas"}>{username ? "返回用户管理" : "返回我的画布"}</a>
        <h1 className="mt-5 break-all text-2xl font-semibold">{username ? `${username} 的用量` : "我的用量"}</h1>
        {error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
        {!error && !usage && <p role="status">正在读取用量…</p>}
        {usage && <>
            <p className="mt-3 break-words text-sm text-muted-foreground">用户组 · {usage.group ?? "未分组"}。生成次数按受理时间统计，日、月额度按 UTC 零点重置。排队和结果待核实的任务计入预占。</p>
            {username && <a className="mt-3 inline-block text-sm underline" href={`/admin/quotas?username=${encodeURIComponent(username)}`}>调整用户组与个人配额</a>}
            <div className="my-6 overflow-x-auto">
                <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
                    <thead className="border-y text-muted-foreground"><tr>{["项目", "已用", "预占", "上限", "剩余","来源"].map(title =>
                        <th className="px-2 py-3 font-medium first:text-left" key={title}>{title}</th>)}</tr></thead>
                    <tbody>{meters.map(key => {
                        const limit = usage.rules[key];
                        const held = key === "concurrent" || key === "queued" ? undefined : usage.reserved[key];
                        const rest = limit === undefined ? undefined : limit - usage.used[key] - (held ?? 0);
                        return <tr key={key} className="border-b">
                            <th scope="row" className="px-2 py-4 text-left font-medium">{names[key]}
                                {key!=="concurrent" && key!=="queued" && key!=="storage" &&
                                    <span className="ml-2 text-muted-foreground">{usage.periods[key]==="day" ? "本日" : usage.periods[key]==="month" ? "本月" : "累计"}</span>}
                            </th>
                            <td className="px-2">{usage.used[key].toLocaleString()}</td>
                            <td className="px-2">{held?.toLocaleString() ?? "—"}</td>
                            <td className="px-2">{limit?.toLocaleString() ?? "未设置"}</td>
                            <td className={`px-2 ${rest !== undefined && rest <= 0 ? "text-destructive" : ""}`}>
                                {rest === undefined ? "—" : rest < 0 ? `已超出 ${(-rest).toLocaleString()}` : rest === 0 ? "已满" : rest.toLocaleString()}
                            </td>
                            <td className="px-2 text-muted-foreground">{usage.sources[key] ?? "—"}</td>
                        </tr>;
                    })}</tbody>
                </table>
            </div>
            <p className="text-sm leading-7">单文件上限 {usage.fileLimit ? `${usage.fileLimit.toLocaleString()} 字节（${usage.sources.file}）` : "未设置"}，允许上传{(usage.rules.uploads ?? uploadKinds).map(kind => names[kind]).join("、")}{usage.sources.uploads && `（${usage.sources.uploads}）`}。</p>
            <p className="text-sm leading-7 text-muted-foreground">存储已满时暂停新增上传和媒体生成。已生成的结果会继续归档，已有作品仍可读取和导出。</p>
        </>}
    </main>;
}

export function QuotasPage() {
    const params = new URLSearchParams(location.search);
    const username = params.get("username")?.trim();
    const groupId = username ? null : params.get("group");
    const [policy, setPolicy] = useState<QuotaSettings>();
    const group = policy?.groups.find(item => item.id===groupId);
    const member = policy?.member;
    const platform = !username && !groupId;
    const rules = platform ? policy?.rules : member?.rules ?? group?.rules;
    const title = username ? `${username} 的个人配额` : groupId==="new" ? "新建用户组" : groupId ? `用户组 · ${group?.name ?? ""}` : "平台默认配额";
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        void canvasApi<QuotaSettings>(username ? `${path}?username=${encodeURIComponent(username)}` : path).then(data => {
            if (groupId && groupId!=="new" && !data.groups.some(item => item.id===groupId)) setError("找不到该用户组");
            else setPolicy(data);
        }, reason => setError(errorMessage(reason)));
    },[groupId,username]);

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!policy || saving) return;
        const data = new FormData(event.currentTarget);
        const uploads = data.getAll("uploads");
        setMessage("");
        setError("");
        if (platform && !uploads.length) return setError("请选择至少一种允许上传的类型");
        const parsed = quotaRules.safeParse({
            ...Object.fromEntries([...meters,"file"].filter(key => data.get(key)).map(key => [key, Number(data.get(key))])),
            uploads: !uploads.length || (platform && uploads.length === uploadKinds.length) ? undefined : uploads,
            period: data.get("period") || undefined,
        });
        if (!parsed.success) return setError("上限须为正整数。设置生成额度时请选择统计周期。");
        setSaving(true);
        try {
            const target = member ? { type:"member",username:member.username,groupId:data.get("groupId") || null }
                : groupId ? { type:"group",id:group?.id,name:data.get("name") } : { type:"platform" };
            const updated = await canvasApi<QuotaSettings>(path, {
                version:policy.version,password:data.get("password"),reason:data.get("reason"),rules:parsed.data,target,
            });
            if (groupId==="new") {
                const created = updated.groups.find(item => item.name===String(data.get("name")).trim());
                if (created) return location.replace(`/admin/quotas?group=${created.id}`);
            }
            setPolicy(updated);
            setMessage("配额已更新。已受理的任务保留原预占。");
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setSaving(false); }
    }
    const field = (key: typeof meters[number] | "file") => <label className="grid gap-2" key={key}>{names[key]}
        <Input name={key} type="number" min={1} step={1} placeholder={platform ? "未设置" : "继承"} defaultValue={rules?.[key]} />
    </label>;
    return <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="break-all text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">每个账号独立计量。每项依次采用个人、用户组、平台的设置。留空继承上一级，平台留空时取消对应配额。部署的单文件上限始终有效。</p>
        <nav className="mt-4 flex flex-wrap gap-3 text-sm underline underline-offset-4">
            <a href="/admin/quotas">平台默认</a><a href="/admin/quotas?group=new">新建用户组</a>
            <a href="/admin/users">选择账号</a>
            {username && <a href={`/admin/usage?username=${encodeURIComponent(username)}`}>查看实际用量</a>}
        </nav>
        {policy && platform && <section className="mt-6 border-y py-4">
            <h2 className="font-medium">用户组 · {policy.groups.length}</h2>
            <ul className="mt-2 flex flex-wrap gap-3">{policy.groups.map(item =>
                <li key={item.id}><a className="inline-block break-all py-2 text-sm underline underline-offset-4" href={`/admin/quotas?group=${item.id}`}>{item.name} · {item.members} 人</a></li>)}</ul>
        </section>}
        {policy && <form key={policy.version} className="mt-8 space-y-7 text-sm" onSubmit={save}>
            {member && <label className="grid gap-2">所属用户组
                <select name="groupId" className="h-10 rounded-md border bg-background px-3" defaultValue={member.groupId ?? ""}>
                    <option value="">未分组，继承平台默认</option>
                    {policy.groups.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                </select>
            </label>}
            {groupId && <label className="grid gap-2">用户组名称<Input name="name" required defaultValue={group?.name} /></label>}
            <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-4 text-lg font-semibold">上传与存储</legend>
                {field("storage")}{field("file")}
                <div className="flex flex-wrap gap-x-5 sm:col-span-2">{uploadKinds.map(kind =>
                    <label key={kind} className="flex min-h-10 items-center gap-2"><input type="checkbox" value={kind} name="uploads"
                        defaultChecked={rules?.uploads?.includes(kind) ?? platform} />{names[kind]}</label>)}</div>
                {!platform && <p className="text-muted-foreground sm:col-span-2">全部不勾选时继承上传类型。勾选后只允许所选类型。</p>}
            </fieldset>
            <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-4 text-lg font-semibold">任务调度</legend>
                {field("concurrent")}{field("queued")}
                <p className="text-muted-foreground sm:col-span-2">并发已满时，媒体任务继续排队，文本与聊天提示稍后再试。等待上游返回的视频占用并发。</p>
            </fieldset>
            <fieldset className="grid gap-4 sm:grid-cols-3">
                <legend className="mb-4 text-lg font-semibold">按类型限制生成次数</legend>
                <label className="grid gap-2">统计周期<select name="period" className="h-9 rounded-md border bg-background px-3" defaultValue={rules?.period ?? ""}>
                    <option value="">未设置</option><option value="day">每天（UTC）</option><option value="month">每月（UTC）</option>
                </select></label>
                {generationKinds.map(field)}
                <p className="text-muted-foreground sm:col-span-3">每次请求计一次，多图和补归档不额外计次。继承的次数沿用原策略的统计周期。</p>
            </fieldset>
            <div className="grid gap-4 border-t pt-6">
                <p>{platform ? "变更影响所有继承平台默认值的账号。" : member ? "仅修改此账号的分组和个人配额。" : `组内现有 ${group?.members ?? 0} 个账号，个人设置优先。`}下调上限会限制新增请求，保留已有作品和已下发任务。</p>
                <label className="grid gap-2">变更原因<Input name="reason" required /></label>
                <label className="grid max-w-sm gap-2">管理员密码<Input name="password" type="password" autoComplete="current-password" required /></label>
                <Button className="w-fit" disabled={saving}>{saving ? "正在保存…" : groupId==="new" ? "创建用户组" : "保存配额"}</Button>
            </div>
        </form>}
        {error && <p className="mt-4 text-destructive" role="alert">{error}</p>}
        {message && <p className="mt-4" role="status">{message}</p>}
    </main>;
}
