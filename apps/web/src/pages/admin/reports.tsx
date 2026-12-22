import { useEffect, useState } from "react";
import { Download, Search } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { cloudScriptLabels, reportGroups, taskKinds, type GenerationReport, type ReportGroup, type ReportRow } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

const filters = new URLSearchParams(location.search);
const group = (filters.get("group") || "day") as ReportGroup;
const midnight = (day:string) => `${day}T00:00:00.000Z`;

function detailLink(report:GenerationReport,label:string) {
    const params = new URLSearchParams();
    if (report.group==="day") {
        const next = new Date(midnight(label));
        next.setUTCDate(next.getUTCDate()+1);
        params.set("from",midnight(label));
        params.set("to",next.toISOString());
    } else {
        params.set(report.group,label);
        if (report.from) params.set("from",report.from);
        if (report.to) params.set("to",report.to);
    }
    return `/admin/tasks?${params}`;
}

function labelFor(field:ReportGroup,value:string | null) {
    if (!value) return "未记录";
    if (field==="kind") return taskKinds[value as keyof typeof taskKinds] ?? value;
    if (field==="script") return cloudScriptLabels[value as keyof typeof cloudScriptLabels] ?? value;
    return value;
}

function rate(row:ReportRow) {
    const ended = row.completed+row.failed+row.interrupted;
    return ended ? `${(100*row.completed/ended).toFixed(1)}%` : "—";
}

export function ReportsPage() {
    const [data,setData] = useState<GenerationReport>();
    const [error,setError] = useState("");
    const [busy,setBusy] = useState(true);
    async function load(download=false) {
        setBusy(true);
        setError("");
        try {
            const from = filters.get("from"), to = filters.get("to");
            const report = await canvasApi<GenerationReport>("/admin/reports",{
                group,from:from ? midnight(from) : undefined,to:to ? midnight(to) : undefined,download,
            });
            setData(report);
            if (download) {
                const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
                const link = document.createElement("a");
                link.href = url;
                link.download = `wayvia-${report.group}-${report.at.slice(0,10)}.json`;
                link.click();
                requestAnimationFrame(() => URL.revokeObjectURL(url));
            }
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setBusy(false); }
    }
    useEffect(() => { void load(); },[]);
    const max = data?.items.reduce((peak,item) => Math.max(peak,item.total),0) ?? 0;
    const daily = group==="day";
    return <main className="mx-auto w-full max-w-7xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">趋势与汇总</h1>
            {(daily || group==="kind") && <Button variant="outline" disabled={busy || !data?.items.length} onClick={() => void load(true)}>
                <Download />导出脱敏汇总 · JSON
            </Button>}
        </div>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">按任务提交日期统计。点击分组可查看对应任务。仅日期和生成类型支持导出，导出会重新统计并记录审计。</p>
        <form action="/admin/reports" className="my-6 grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
            <label className="col-span-2 grid gap-1.5 text-sm md:col-span-1">分组
                <select name="group" defaultValue={group} className="h-11 rounded-md border bg-background px-2">
                    {Object.entries(reportGroups).map(([value,title]) => <option key={value} value={value}>{title}</option>)}
                </select>
            </label>
            {["from","to"].map(name => <label key={name} className="grid min-w-0 gap-1.5 text-sm">{name==="from" ? "起始日期（UTC）" : "截止日期（UTC，不含）"}
                <Input name={name} className="h-11 min-w-0" type="date" defaultValue={filters.get(name) ?? ""} />
            </label>)}
            <div className="col-span-2 flex gap-2 md:col-span-1">
                <Button className="h-11" disabled={busy}><Search />查询</Button>
                <Button className="h-11" asChild variant="ghost"><a href="/admin/reports">重置</a></Button>
            </div>
        </form>
        {error && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}
        <p role="status" className="mb-3 text-sm text-muted-foreground">{busy ? "正在汇总…" : data && (data.items.length
            ? `统计时间 ${new Date(data.at).toLocaleString("zh-CN")} · ${data.items.length} 组` : "所选范围暂无记录")}</p>
        {!!data?.items.length && <div className="overflow-x-auto">
            <table aria-label="生成任务汇总" className="w-full whitespace-nowrap text-right text-sm tabular-nums">
                <thead className="border-y bg-muted text-muted-foreground"><tr>
                    {[reportGroups[group],"任务","账号数","产物","成功率","成功","失败","中断","部分成功","归档失败","待核实","取消","进行中","平均秒数",...(daily ? ["文件字节"] : [])].map(title =>
                        <th key={title} className="px-3 py-3 font-medium first:text-left">{title}</th>)}
                </tr></thead>
                <tbody>{data.items.map(row => <tr className="border-b hover:bg-muted/30" key={JSON.stringify(row.label)}>
                    <th scope="row" className="sticky left-0 max-w-56 truncate bg-background px-3 py-4 text-left font-medium" title={row.label ?? ""}>
                        {row.label && row.total ? <a className="underline underline-offset-4" href={detailLink(data,row.label)}>{labelFor(group,row.label)}</a> : labelFor(group,row.label)}
                    </th>
                    <td className="min-w-24 px-3">{row.total.toLocaleString()}
                        {max>0 && <div className="mt-1 h-1 bg-muted" aria-hidden><div className="h-full bg-primary" style={{width:`${row.total/max*100}%`}} /></div>}
                    </td>
                    <td className="px-3">{row.accounts}</td><td className="px-3">{row.outputs}</td>
                    <td className="px-3 font-medium">{rate(row)}</td>
                    {[row.completed,row.failed,row.interrupted,row.partial,row.archive_failed,row.unknown,row.cancelled,row.active,row.seconds].map((value,index) =>
                        <td key={index} className="px-3">{value?.toLocaleString() ?? "—"}</td>)}
                    {daily && <td className="px-3">{BigInt(row.bytes ?? "0").toLocaleString()}</td>}
                </tr>)}</tbody>
            </table>
        </div>}
        <div className="mt-5 space-y-1 text-sm leading-6 text-muted-foreground">
            <p>成功率按成功数除以成功、失败和中断的总数计算。平均秒数包含成功任务从提交至完成的全部时间。无样本显示「—」。</p>
            <p>多项产物按输出序号分别统计。渠道未提供的用量和账单不做估算。</p>
            {daily && <p>文件按创建日统计当前已归档的字节数，含预览和附件。空白日期省略。此项不代表当天桶内总量。</p>}
        </div>
    </main>;
}
