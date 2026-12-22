import { useEffect, useState, type FormEvent } from "react";
import { Database, Plus } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { StorageProfile, StorageProbe } from "@infinite-canvas/shared/wayvia";
import { canvasApi, CanvasApiError, errorMessage } from "@/lib/canvas-api";

const endpoint = "/admin/storage-profiles";
const statusLabel = { active: "当前写入", history: "历史读取", draft: "草稿" };
const titles = { create: "新增存储配置", test: "测试读写", enable: "启用配置" };
type Operation = { action: "create"; profile?: StorageProfile } | { action: "test" | "enable"; profile: StorageProfile };

async function testProfile(id: string, password: string) {
    const path = `${endpoint}/${id}`;
    const probe = await canvasApi<StorageProbe>(`${path}/test`, { password });
    let content = "";
    try {
        const options = { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" } as const;
        const put = await fetch(probe.put, { ...options, method: "PUT", headers: { "Content-Type": "text/plain" }, body: probe.content });
        if (put.ok) {
            const read = await fetch(probe.get, options);
            if (read.ok) content = await read.text();
        }
    } catch {
        // 即使浏览器跨域失败也让服务器清理本次探测对象。
    }
    await canvasApi(`${path}/confirm`, { id: probe.id, content });
}

export function StoragePage() {
    const [profiles, setProfiles] = useState<StorageProfile[]>([]);
    const [operation, setOperation] = useState<Operation>();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("正在读取配置…");
    const [ready, setReady] = useState(false);
    const current = profiles.find(profile => profile.status === "active");

    async function load(notice = "") {
        try {
            setProfiles(await canvasApi<StorageProfile[]>(endpoint));
            setMessage(notice);
            setReady(true);
        } catch (reason) {
            if (reason instanceof CanvasApiError && [401, 403].includes(reason.status)) location.replace("/");
            setMessage(reason instanceof CanvasApiError && reason.status === 404 ? "存储模块未配置，请先在 API 服务中挂载加密主密钥并配置存储参数。" : errorMessage(reason));
            setProfiles([]);
            setReady(false);
        }
    }
    useEffect(() => { void load(); }, []);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!operation || pending) return;
        const data = new FormData(event.currentTarget);
        const password = String(data.get("password"));
        setPending(true);
        setError("");
        try {
            if (operation.action === "create") {
                await canvasApi(endpoint, { ...Object.fromEntries(data), pathStyle: data.has("pathStyle"), sourceId: operation.profile?.id });
            } else if (operation.action === "test") {
                await testProfile(operation.profile.id, password);
            } else {
                await canvasApi(`${endpoint}/${operation.profile.id}/enable`, { password, current: current?.id ?? null });
            }
            setOperation(undefined);
            await load({ create: "草稿已保存，请测试读写。", test: "服务端和浏览器读写均已通过。", enable: "新写入目标已生效。" }[operation.action]);
        } catch (reason) {
            setError(errorMessage(reason));
            await load();
        } finally { setPending(false); }
    }

    return <main className="mx-auto w-full max-w-5xl px-5 py-8 sm:px-10 sm:py-12">
        <div className="flex items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">对象存储</h1>
            <Button className="h-11" disabled={!ready} onClick={() => setOperation({ action: "create" })}><Plus />新增配置</Button>
        </div>
        <p className="mt-3 text-muted-foreground" role="status">{message || (current ? `新素材写入 ${current.name}，历史素材沿用原存储位置。` : "尚未启用存储。请保存 S3 配置，测试读写后再启用。")}</p>
        {!ready && <Button className="mt-4" variant="outline" onClick={() => void load()}>刷新</Button>}
        <ul className="mt-7 divide-y border-t">
            {profiles.map(profile => <li key={profile.id} className="flex flex-wrap items-start justify-between gap-4 py-6">
                <div className="min-w-0 space-y-1">
                    <h2 className="flex items-center gap-2 font-semibold"><Database aria-hidden className="size-4 shrink-0" /><span className="truncate">{profile.name}</span><span className="shrink-0 text-xs font-normal text-muted-foreground">{statusLabel[profile.status]}</span></h2>
                    <p className="break-all">{profile.bucket}/{profile.prefix} · {profile.region}</p>
                    <p className="break-all text-xs text-muted-foreground">{profile.endpoint} · {profile.pathStyle ? "路径式" : "虚拟主机式"} · 凭据 {profile.keyHint ?? "已配置"} · {profile.references} 项引用</p>
                    <p className={profile.problem ? "text-destructive" : "text-muted-foreground"}>{profile.problem ?? (profile.checkedAt ? `验证通过 · ${new Date(profile.checkedAt).toLocaleString("zh-CN")}` : "尚未验证")}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button className="h-11" variant="ghost" onClick={() => setOperation({ action: "create", profile })}>复制为新版本</Button>
                    <Button className="h-11" variant="outline" onClick={() => setOperation({ action: "test", profile })}>测试读写</Button>
                    {profile.status !== "active" && <Button className="h-11" disabled={!profile.checkedAt} onClick={() => setOperation({ action: "enable", profile })}>启用</Button>}
                </div>
            </li>)}
        </ul>
        {operation && <Dialog open onOpenChange={open => { if (!open && !pending) { setOperation(undefined); setError(""); } }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{titles[operation.action]}</DialogTitle>
                    <DialogDescription>{operation.action === "create" ? "凭据仅用于服务端签名。保存草稿不会改变当前写入目标。" : operation.action === "test" ? `将在 ${operation.profile.name} 写入、读取并清除临时文件，同时验证浏览器跨域访问。` : `新上传将写入 ${operation.profile.name}。同一目标的历史配置将同步使用新凭据，其他桶保持不变。`}</DialogDescription>
                </DialogHeader>
                <form onSubmit={submit} className="grid gap-4">
                    {operation.action === "create" && <ProfileFields source={operation.profile} />}
                    <label className="grid gap-1.5">验证管理员密码<Input name="password" required type="password" autoComplete="current-password" /></label>
                    {error && <p role="alert" className="text-destructive">{error}</p>}
                    <Button className="h-11" disabled={pending}>{pending ? "正在处理…" : operation.action === "create" ? "保存草稿" : titles[operation.action]}</Button>
                </form>
            </DialogContent>
        </Dialog>}
    </main>;
}

function ProfileFields({ source }: { source?: StorageProfile }) {
    return <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="grid gap-1.5">配置名称<Input name="name" required defaultValue={source?.name} /></label>
        <label className="grid gap-1.5">签名区域<Input name="region" required defaultValue={source?.region} placeholder="us-east-1" /></label>
        <label className="grid gap-1.5 sm:col-span-2">S3 服务地址<Input name="endpoint" type="url" required defaultValue={source?.endpoint} placeholder="https://s3.example.com" /></label>
        <label className="grid gap-1.5">私有存储桶<Input name="bucket" required defaultValue={source?.bucket} /></label>
        <label className="grid gap-1.5">专用前缀<Input name="prefix" required defaultValue={source?.prefix} placeholder="wayvia/canvas" /></label>
        <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" name="pathStyle" defaultChecked={source?.pathStyle} />使用路径式寻址</label>
        <label className="grid gap-1.5">Access Key ID<Input name="accessKeyId" autoComplete="off" required={!source} /></label>
        <label className="grid gap-1.5">Secret Access Key<Input name="secretAccessKey" type="password" autoComplete="new-password" required={!source} /></label>
        {source && <p className="text-muted-foreground sm:col-span-2">目标不变时，两项留空可沿用凭据。更换目标时请重新填写。</p>}
    </div>;
}
