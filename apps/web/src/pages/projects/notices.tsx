import { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { MemberNotice } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

export function NoticesPage() {
    const [rows,setRows] = useState<MemberNotice[]>([]);
    const [next,setNext] = useState<string | null>(null);
    const [pending,setPending] = useState(false);
    const [error,setError] = useState("");
    async function load(before?:string) {
        setError("");
        setPending(true);
        try {
            const data = await canvasApi<{ items:MemberNotice[]; next:string|null }>(`/me/notices?count=24${before ? `&before=${before}` : ""}`);
            setRows(current => before ? current.concat(data.items) : data.items);
            setNext(data.next);
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    useEffect(() => { void load(); },[]);
    async function read(id:string) {
        setPending(true);
        setError("");
        try {
            await canvasApi(`/me/notices/${id}/read`,{});
            setRows(current => current.map(row => row.id===id ? { ...row,read:true } : row));
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }
    return <main className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-10 sm:py-12">
        <a href="/canvas" className="inline-flex items-center gap-2 text-sm hover:underline"><ArrowLeft className="size-4" />我的画布</a>
        <div className="my-5 flex items-center justify-between">
            <h1 className="text-2xl font-semibold">站内通知</h1>
            <Button variant="ghost" disabled={pending} onClick={() => void load()}><RefreshCw />刷新</Button>
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!pending && !error && !rows.length && <p className="py-8 text-center text-muted-foreground">暂无通知</p>}
        <ul className="divide-y border-y">{rows.map(row => <li key={row.id} className="space-y-2 py-5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
                <h2 className="font-medium">{row.topic==="review" ? "结果复核" : "渠道变更"} · {row.read ? "已读" : "未读"}</h2>
                <time className="text-muted-foreground">{new Date(row.createdAt).toLocaleString("zh-CN")}</time>
                {!row.read && <Button variant="outline" className="ml-auto" disabled={pending} onClick={() => void read(row.id)}>标为已读</Button>}
            </div>
            <p className="break-words leading-7">{row.message}</p>
            {(row.media || row.topic==="channel") && <a href="/history" className="inline-block text-sm underline underline-offset-4">媒体生成记录</a>}
            {row.topic==="channel" && <a href="/channels" className="ml-4 text-sm underline underline-offset-4">个人渠道</a>}
        </li>)}</ul>
        {next && <Button variant="outline" className="mt-5" disabled={pending} onClick={() => void load(next)}>加载更多</Button>}
    </main>;
}
