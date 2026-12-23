import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Copy, UserRound } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { cloudScriptLabels, duties, reviewStates, taskStates } from "@infinite-canvas/shared/wayvia";
import { mediaKinds, type ResultDetail, type ResultItem } from "@infinite-canvas/shared/wayvia-results";
import { canvasApi, errorMessage } from "@/lib/canvas-api";
import { Media, method, Thumbnail } from "./media";

const date = (value: string) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const statuses = { active: "已启用", disabled: "已禁用", pending: "待激活", reviewing: "待审批", rejected: "已拒绝" };

function CopyValue({ value }: { value: string }) {
    const [status, setStatus] = useState("");
    return <Button variant="ghost" size="sm" onClick={async () => {
        try { await navigator.clipboard.writeText(value); setStatus("已复制"); }
        catch { setStatus("请手动复制"); }
    }}>{status === "已复制" ? <Check /> : <Copy />}{status || "复制"}</Button>;
}

function Fields({ title, values }: { title: string; values: Record<string, React.ReactNode> }) {
    return <section className="space-y-3 border-t pt-5">
        <h3 className="font-semibold">{title}</h3>
        <dl className="space-y-2.5">{Object.entries(values).map(([name, value]) => value != null && value !== "" &&
            <div key={name} className="grid grid-cols-[5.5rem_1fr] gap-2">
                <dt className="text-muted-foreground">{name}</dt><dd className="min-w-0 break-all">{value}</dd>
            </div>)}</dl>
    </section>;
}

function Content({ data, select, filter }: { data: ResultDetail; select: (id: string) => void; filter: () => void }) {
    const [reference, setReference] = useState<string>();
    const viewer = useRef<HTMLDivElement>(null);
    const [info, setInfo] = useState("");
    const { options, user, outputs } = data;
    const label = data.kind === "audio" ? "朗读文本" : "提示词";
    return <div className="min-h-0 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:overflow-hidden">
        <div ref={viewer} className="flex min-h-0 min-w-0 flex-col bg-muted/50">
            <div className="relative grid h-[42dvh] min-h-0 place-items-center lg:h-auto lg:flex-1">
                <div className="absolute inset-3 flex min-h-0 items-center justify-center">
                    <Media key={reference ?? data.id} item={data} reference={reference} onInfo={setInfo} />
                </div>
            </div>
            {reference && <Button className="mb-3 self-center" variant="outline" onClick={() => setReference(undefined)}>返回生成结果</Button>}
            {outputs.length > 1 && <div className="flex shrink-0 gap-2 overflow-x-auto p-4" aria-label="同一任务的其他结果">
                {outputs.map(output => <button key={output.id} type="button" onClick={() => { setReference(undefined); select(output.id); }}
                    className="relative size-16 shrink-0 overflow-hidden rounded-md border aria-pressed:ring-2 aria-pressed:ring-ring"
                    aria-pressed={!reference && output.id === data.id} aria-label={`结果 ${output.ordinal + 1}`}>
                    <Thumbnail id={output.id} video={data.kind === "video"} />
                    <span className="absolute right-0 bottom-0 bg-background/90 px-1 text-xs">{output.ordinal + 1}</span>
                </button>)}
            </div>}
        </div>
        <aside className="min-w-0 space-y-5 p-5 text-sm lg:overflow-y-auto lg:border-l">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="flex min-w-0 items-center gap-2 break-all"><UserRound className="size-4 shrink-0" />{data.username}</strong>
                <Button size="sm" variant="link" className="px-0" onClick={filter}>查看该用户全部结果</Button>
            </div>
            {[{ title: label, text: data.prompt }, { title: "语音指令", text: options.instructions }].map(({ title, text }) =>
                (text || title === label) && <section key={title}>
                    <div className="mb-1 flex items-center justify-between"><h3 className="font-semibold">{title}</h3>{text && <CopyValue value={text} />}</div>
                    <p className="whitespace-pre-wrap break-words leading-relaxed">{text || "未记录文本"}</p>
                </section>)}
            {data.references.length > 0 && <section>
                <h3 className="mb-2 font-semibold">参考图片 · {data.references.length}</h3>
                <div className="flex flex-wrap gap-2">{data.references.map(({ id, ordinal }) => id ?
                    <button key={ordinal} aria-label={`查看参考图 ${ordinal}`} aria-pressed={id === reference}
                        className="size-16 overflow-hidden rounded-md border aria-pressed:ring-2 aria-pressed:ring-ring"
                        onClick={() => { setReference(id); viewer.current?.scrollIntoView({ block: "nearest" }); }}>
                        <Thumbnail id={data.id} reference={id} />
                    </button> : <span key={ordinal}>参考图 {ordinal} 不可用</span>)}</div>
            </section>}
            <Fields title="生成参数" values={{
                生成方式: method(data), 使用模型: data.model, 模型来源: data.platform ? "平台模型" : "个人渠道",
                生成入口: data.projectId ? "画布" : "独立创作", 当前渠道: data.channel, 当前地址: data.baseUrl, 任务主机: data.host,
                调用协议: cloudScriptLabels[data.scriptId as keyof typeof cloudScriptLabels] ?? data.scriptId,
                请求尺寸: options.size, 图片质量: options.quality, 背景: options.background, 生成数量: options.count,
                请求时长: options.seconds && `${options.seconds} 秒`, 音色: options.voice, 语速: options.speed, 输出格式: options.format,
            }} />
            <Fields title="文件信息" values={{ 文件格式: data.mime, 文件大小: `${Number(data.bytes).toLocaleString()} 字节`,
                实际规格: info, 归档时间: date(data.archivedAt), 复核状态: data.review ? reviewStates[data.review] : "未复核" }} />
            <Fields title="用户信息" values={{ 账号: data.username, 用户ID: data.userId, 角色: user.admin ? "管理员" : duties[user.duty],
                账号状态: statuses[user.status], 分组: user.group || "未分组", 注册时间: date(user.createdAt) }} />
            <Fields title="任务信息" values={{ 状态: taskStates[data.status], 异常说明: data.problem, 归档结果: `${outputs.length} 项 · 当前第 ${data.ordinal + 1} 项`,
                提交时间: date(data.createdAt), 结束时间: data.endedAt && date(data.endedAt),
                任务耗时: data.endedAt && `${((Date.parse(data.endedAt) - Date.parse(data.createdAt)) / 1000).toFixed(1)} 秒`,
                任务ID: <>{data.taskId} <CopyValue value={data.taskId} /></>, 请求ID: data.requestId, 上游任务ID: data.remoteId,
                画布名称: data.project, 画布ID: data.projectId, 节点ID: data.nodeId, 创作记录ID: data.recordId, 结果ID: data.id,
            }} />
            <Button variant="outline" className="w-full" asChild><a href={`/admin/tasks/${data.taskId}`} target="_blank" rel="noopener noreferrer">查看完整任务详情<ArrowUpRight /></a></Button>
        </aside>
    </div>;
}

export function ResultDialog({ item, previous, next, close, filter, trigger, locate }: {
    item: ResultItem; previous?: () => void; next?: () => void; close: () => void; filter: () => void;
    trigger: HTMLElement | null; locate: (id: string) => void;
}) {
    const [id, select] = useState(item.id);
    const [data, setData] = useState<ResultDetail>();
    const [error, setError] = useState("");
    useEffect(() => { select(item.id); }, [item.id]);
    useEffect(() => {
        const controller = new AbortController();
        setError("");
        void canvasApi<ResultDetail>(`/admin/results/${id}`, undefined, controller.signal)
            .then(detail => { if (!controller.signal.aborted) setData(detail); })
            .catch(reason => { if (!controller.signal.aborted) setError(errorMessage(reason)); });
        return () => controller.abort();
    }, [id]);
    return <Dialog open onOpenChange={open => { if (!open) close(); }}>
        <DialogContent className="h-dvh max-w-full grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-none p-0 sm:h-[90dvh] sm:max-w-[min(94vw,84rem)] sm:rounded-xl"
            onCloseAutoFocus={event => { event.preventDefault(); trigger?.focus({ preventScroll: true }); }}
            onKeyDown={event => {
                if (event.target instanceof HTMLMediaElement || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (event.key === "ArrowLeft") previous?.();
                if (event.key === "ArrowRight") next?.();
            }}>
            <div className="flex items-center gap-1 border-b py-2 pr-14 pl-5">
                <DialogTitle className="mr-auto text-base">{mediaKinds[item.kind]}详情</DialogTitle>
                <DialogDescription className="sr-only">预览生成结果，查看输入、用户及任务信息</DialogDescription>
                <Button variant="ghost" aria-label="上一个" disabled={!previous} onClick={previous}><ChevronLeft /><span className="hidden sm:inline">上一个</span></Button>
                <Button variant="ghost" aria-label="下一个" disabled={!next} onClick={next}><span className="hidden sm:inline">下一个</span><ChevronRight /></Button>
            </div>
            {data?.id === id ? <Content key={id} data={data} select={value => { select(value); locate(value); }} filter={filter} /> :
                <p className="m-auto text-sm text-muted-foreground" role="status">{error || "正在读取详情…"}</p>}
        </DialogContent>
    </Dialog>;
}
