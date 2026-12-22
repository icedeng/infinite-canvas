import { useEffect, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { cloudScriptLabels, taskStates, type ManagedChannel } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const path = "/admin/model-policies/channels";
const username = new URLSearchParams(location.search).get("username")?.trim();

export function ManagedChannelsPage() {
    const [items,setItems] = useState<ManagedChannel[]>();
    const [channel,setChannel] = useState<ManagedChannel>();
    const [error,setError] = useState("");
    const [pending,setPending] = useState(false);
    useEffect(() => {
        if (username) void canvasApi<ManagedChannel[]>(`${path}?username=${encodeURIComponent(username)}`)
            .then(setItems).catch(reason => setError(errorMessage(reason)));
    },[]);
    async function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!channel) return;
        const { id,version,revision,paused } = channel;
        const fields = new FormData(event.currentTarget);
        setPending(true);
        setError("");
        try {
            await canvasApi(path,{ username,id,version,revision,paused:!paused,reason:fields.get("reason"),password:fields.get("password") });
            location.reload();
        } catch (reason) { setError(errorMessage(reason)); setPending(false); }
    }
    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold tracking-tight">个人渠道管理</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">输入完整登录名，或从<a className="underline underline-offset-4" href="/admin/users">用户详情</a>进入。这里仅展示服务域名和配置概况。</p>
        <form className="my-6 flex max-w-md gap-2">
            <Input aria-label="登录名" name="username" defaultValue={username ?? ""} required placeholder="完整登录名" />
            <Button><Search />查询</Button>
        </form>
        {username && <h2 className="break-all font-medium">{username}{items && ` · ${items.length} 个渠道`}</h2>}
        {!channel && error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
        {username && !items && !error && <p role="status" className="mt-4">正在查询渠道…</p>}
        {items?.length===0 && <p className="mt-4 text-muted-foreground">没有找到该账号的渠道配置。</p>}
        <ul className="mt-3 divide-y border-t">
            {items?.map(item => <li key={item.id} className="grid items-start gap-4 py-5 sm:grid-cols-[1fr_auto]">
                <div className="min-w-0 space-y-2 break-words text-sm text-muted-foreground">
                    <h3 className="text-base font-medium text-foreground">{item.name || "未命名渠道"} · {item.paused ? "已暂停" : "未限制"}</h3>
                    <p>{item.host || "尚未设置地址"} · {item.configured}/{item.groups} 个分组有密钥 · {item.models} 个模型</p>
                    <p>{item.protocols.map(id => cloudScriptLabels[id]).join("、") || "未配置支持的调用方式"}</p>
                    <p>{item.lastAt && item.lastStatus ? `最近任务 ${new Date(item.lastAt).toLocaleString("zh-CN")} · ${taskStates[item.lastStatus]}` : "暂无任务"}
                        {` · 排队 ${item.queued} · 待确认 ${item.suspended} · 处理中 ${item.running}`}</p>
                    {item.failureAt && item.lastFailure && <p>最近异常 {new Date(item.failureAt).toLocaleString("zh-CN")} · {taskStates[item.lastFailure]}</p>}
                    {item.reason && <p>上次处理原因 · {item.reason}</p>}
                </div>
                <Button variant="outline" onClick={() => { setError(""); setChannel(item); }}>{item.paused ? "恢复渠道" : "暂停渠道"}</Button>
            </li>)}
        </ul>
        {channel && <Dialog open onOpenChange={open => { if (!open && !pending) { setChannel(undefined); setError(""); } }}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="break-all">{channel.paused ? "恢复" : "暂停"}「{channel.name || "未命名渠道"}」</DialogTitle>
                    <DialogDescription className="break-all">{username} · {channel.host || "尚未设置地址"}</DialogDescription>
                </DialogHeader>
                <p className="text-sm leading-6">{channel.paused
                    ? `恢复拉取模型和提交新任务。${channel.suspended} 项已暂停的任务仍需用户本人确认。`
                    : `暂停拉取模型和新生成。当前 ${channel.queued} 项排队任务将暂停，${channel.running} 项处理中任务继续执行。实际数量以提交时为准。`}</p>
                <form onSubmit={submit} className="grid gap-4 text-sm">
                    <label className="grid gap-2">处理原因，将通过站内通知发给用户<Input name="reason" required /></label>
                    <label className="grid gap-2">管理员密码<Input name="password" type="password" required autoComplete="current-password" /></label>
                    {error && <p role="alert" className="text-destructive">{error}</p>}
                    <Button disabled={pending} variant={channel.paused ? "default" : "destructive"}>{channel.paused ? "确认恢复" : "确认暂停"}</Button>
                </form>
            </DialogContent>
        </Dialog>}
    </main>;
}
