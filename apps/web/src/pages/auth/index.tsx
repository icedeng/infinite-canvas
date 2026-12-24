import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { acceptsRegistrationCode, accountName, type RegistrationCaptcha, type RegistrationMode, type WayviaAccount } from "@infinite-canvas/shared/wayvia";
import { CanvasApiError, canvasApi, errorMessage } from "@/lib/canvas-api";

export function AccountForm({ activation, token, registration }: { activation: boolean; token: string; registration?: RegistrationMode }) {
    const [error, setError] = useState("");
    const [pending, setPending] = useState(false);
    const [result, setResult] = useState<{ username: string; message: string }>();
    const [signup, setSignup] = useState<Exclude<RegistrationMode, "closed">>();
    const [code, setCode] = useState("");
    const [challenge, setChallenge] = useState<RegistrationCaptcha>();
    const [imageError, setImageError] = useState("");
    const [revision, setRevision] = useState(0);
    const setup = activation && !result;
    const newPassword = setup || !!signup;
    const openMode = registration === "closed" ? undefined : registration;
    const applying = signup === "approval" || (signup === "mixed" && !code.trim());
    const changed = !!signup && signup !== openMode;
    const title = setup ? "设置新密码" : signup === "approval" ? "申请注册" : signup === "mixed" ? "注册账号" : signup ? "邀请码注册" : "登录无限画布";
    const hint = setup ? "设置后，链接将失效。"
        : signup === "approval" ? "管理员审批通过后，即可使用此账号和密码登录。"
        : signup === "mixed" ? "填写有效邀请码即可直接注册。没有邀请码，请留空并提交申请，审批通过后即可登录。"
        : signup ? "输入管理员提供的邀请码，注册成功后即可登录。"
        : result?.message ?? (registration === "closed" ? "暂不开放自助注册。已收到邀请的用户请打开激活链接。" : "使用已有账号和密码登录。");

    useEffect(() => {
        setChallenge(undefined);
        setImageError("");
        if (!signup || changed) return;
        const controller = new AbortController();
        void canvasApi<RegistrationCaptcha>("/auth/registration-captcha", {}, controller.signal).then(data => {
            if (!controller.signal.aborted) setChallenge(data);
        }, reason => {
            if (!controller.signal.aborted) setImageError(errorMessage(reason));
        });
        return () => controller.abort();
    }, [signup, changed, revision]);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending || changed) return;
        const form = event.currentTarget;
        const input = new FormData(form);
        const password = String(input.get("password"));
        if (!password.trim()) return setError("请输入密码");
        if (signup && !accountName.safeParse(input.get("username")).success) return setError("账号可使用中文、字母、数字及 _.@-");
        if (signup === "code" && !code.trim()) return setError("请输入邀请码");
        if (signup && (!challenge || !String(input.get("captcha") ?? "").trim())) return setError("请输入图形验证码");
        if (newPassword && password !== input.get("confirm")) return setError("两次密码不同，请重新确认");
        setError("");
        setPending(true);
        try {
            if (setup) {
                const user = await canvasApi<{ username: string }>("/auth/activate", { token, password });
                setResult({ username: user.username, message: "密码已设置，请使用新密码登录。" });
            } else if (signup && challenge) {
                const user = await canvasApi<{ username: string; status: "active" | "reviewing" }>("/auth/register", {
                    mode: signup, username: input.get("username"), password, code: code.trim() || undefined,
                    captchaId: challenge.id, captcha: input.get("captcha"),
                });
                setCode("");
                setSignup(undefined);
                setResult({ username: user.username, message: user.status === "active" ? "注册成功，请登录。" : "申请已提交，请在管理员审批通过后登录。" });
            } else {
                const account = await canvasApi<WayviaAccount>("/auth/login", { username: input.get("username"), password });
                const { pathname } = location;
                const allowed = /^\/(?:canvas(?:\/[a-zA-Z0-9_-]+)?|create(?:\/history)?|assets|prompts|extensions\/[^/]+|channels|notices|history|usage|works)?\/?$/.test(pathname);
                const management = (account.admin && (pathname === "/admin" || pathname.startsWith("/admin/"))) || (account.duty !== "member" && pathname === "/admin/duty");
                if (allowed || management) location.reload();
                else location.replace("/");
            }
        } catch (reason) {
            setError(errorMessage(reason));
            if (signup && reason instanceof CanvasApiError && reason.status === 429) {
                setChallenge(undefined);
                setImageError("请在等待结束后点击「换一张」获取新验证码。");
            } else if (signup) setRevision(value => value + 1);
        }
        finally { setPending(false); }
    }

    return <main className="m-auto w-full max-w-sm px-6 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        {setup && !token ? <p role="alert" className="mt-4">链接不完整，请重新打开原始链接或联系管理员重发。</p> : <>
            <p role="status" className="mt-3 leading-6 text-muted-foreground">{hint}</p>
            <p className="mt-2 text-sm text-muted-foreground">管理员可查看各任务的本轮聊天输入、提示词、朗读文本、参考图和生成结果。</p>
            <form key={title} onSubmit={submit} className="mt-8 space-y-5">
                {!setup && <label className="grid gap-2 font-medium">账号<Input className="h-11" name="username" required autoComplete="username" defaultValue={result?.username} /></label>}
                {acceptsRegistrationCode(signup) && <label className="grid gap-2 font-medium">邀请码{signup === "mixed" && "（选填）"}
                    <Input className="h-11" name="code" value={code} onChange={event => setCode(event.target.value)} required={signup === "code"} autoComplete="off" spellCheck={false} autoCapitalize="none" placeholder="粘贴邀请码" />
                </label>}
                <label className="grid gap-2 font-medium">{setup ? "新密码" : "密码"}<Input className="h-11" name="password" type="password" required autoComplete={newPassword ? "new-password" : "current-password"} /></label>
                {newPassword && <label className="grid gap-2 font-medium">确认密码<Input className="h-11" name="confirm" type="password" required autoComplete="new-password" /></label>}
                {signup && !changed && <div className="grid gap-2">
                    <div className="flex items-center justify-between">
                        <label className="font-medium" htmlFor="registration-captcha">图形验证码</label>
                        <Button type="button" variant="ghost" size="sm" disabled={pending || (!challenge && !imageError)} onClick={() => {
                            setError("");
                            setRevision(value => value + 1);
                        }}><RefreshCw />换一张</Button>
                    </div>
                    {imageError ? <p role="alert" className="text-sm text-destructive">{imageError}</p> : <div className="flex items-center gap-3">
                        <Input key={challenge?.id} id="registration-captcha" className="h-11 min-w-0" name="captcha" required autoComplete="off" spellCheck={false} placeholder="不区分大小写" disabled={!challenge} />
                        {challenge ? <img className="w-36 shrink-0 rounded-md border" src={challenge.image} alt="注册验证码，无法辨认时请换一张" />
                            : <span role="status" className="w-36 shrink-0 text-center text-sm text-muted-foreground">正在获取…</span>}
                    </div>}
                </div>}
                {(changed || error) && <p role="alert" className="text-destructive">{changed ? "注册方式已变更，请返回登录页。" : error}</p>}
                <Button className="h-11 w-full" type="submit" disabled={pending || changed || (!!signup && !challenge)}>{setup ? "保存密码" : applying ? "提交申请" : signup ? "直接注册" : "登录"}{pending ? <LoaderCircle className="animate-spin motion-reduce:animate-none" /> : <ArrowRight />}</Button>
            </form>
            {!activation && (signup || openMode) && <Button variant="link" className="mt-3 w-full" disabled={pending} onClick={() => {
                setError("");
                setResult(undefined);
                setCode("");
                setSignup(signup ? undefined : openMode);
            }}>{signup ? "返回登录" : registration === "code" ? "使用邀请码注册" : registration === "mixed" ? "注册账号" : "申请注册账号"}</Button>}
        </>}
        {setup && <a className="mt-6 inline-block underline underline-offset-4" href="/">返回登录</a>}
    </main>;
}
