import { useState, type FormEvent } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import type { WayviaAccount } from "@infinite-canvas/shared/wayvia";
import { canvasApi, errorMessage } from "@/lib/canvas-api";

export function AccountForm({ activation, token }: { activation: boolean; token: string }) {
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    const [activated, setActivated] = useState("");
    const setup = activation && !activated;

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending) return;
        const form = event.currentTarget;
        const input = new FormData(form);
        const password = String(input.get("password"));
        if (!password.trim()) return setError("请输入密码");
        if (setup && password !== input.get("confirm")) return setError("两次密码不同，请重新确认");
        setError("");
        setPending(true);
        try {
            if (setup) {
                const user = await canvasApi<{ username: string }>("/auth/activate", { token, password });
                form.reset();
                setActivated(user.username);
            } else {
                const account = await canvasApi<WayviaAccount>("/auth/login", { username: input.get("username"), password });
                const { pathname } = location;
                const allowed = /^\/(?:canvas(?:\/[a-zA-Z0-9_-]+)?|create(?:\/history)?|assets|prompts|extensions\/[^/]+|channels|notices|history|usage|works)?\/?$/.test(pathname);
                const management = (account.admin && (pathname === "/admin" || pathname.startsWith("/admin/"))) || (account.duty !== "member" && pathname === "/admin/duty");
                if (allowed || management) location.reload();
                else location.replace("/");
            }
        } catch (reason) { setError(errorMessage(reason)); }
        finally { setPending(false); }
    }

    return <main className="m-auto w-full max-w-sm px-6 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">{setup ? "设置新密码" : "登录无限画布"}</h1>
        {setup && !token ? <p role="alert" className="mt-4">链接不完整，请重新打开原始链接或联系管理员重发。</p> : <>
            <p role="status" className="mt-3 leading-6 text-muted-foreground">{setup ? "设置后，链接将失效。管理员可查看生成任务及其输出。" : activated ? "密码已设置，请使用新密码登录。" : "仅限受邀用户。首次使用请打开管理员发来的邀请链接。"}</p>
            <form key={setup ? "setup" : "login"} onSubmit={submit} className="mt-8 space-y-5">
                {!setup && <label className="grid gap-2 font-medium">账号<Input className="h-11" name="username" required autoComplete="username" defaultValue={activated} /></label>}
                <label className="grid gap-2 font-medium">{setup ? "新密码" : "密码"}<Input className="h-11" name="password" type="password" required autoComplete={setup ? "new-password" : "current-password"} /></label>
                {setup && <label className="grid gap-2 font-medium">确认密码<Input className="h-11" name="confirm" type="password" required autoComplete="new-password" /></label>}
                {error && <p role="alert" className="text-destructive">{error}</p>}
                <Button className="h-11 w-full" type="submit" disabled={pending}>{setup ? "保存密码" : "登录"}{pending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <ArrowRight />}</Button>
            </form>
        </>}
        {setup && <a className="mt-6 inline-block underline underline-offset-4" href="/">返回登录</a>}
    </main>;
}
