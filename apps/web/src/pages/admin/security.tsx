import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { acceptsRegistrationCode, defaultRegistrationGuard, securitySettings,type RegistrationMode,type SecurityPolicy } from "@infinite-canvas/shared/wayvia";
import { canvasApi,errorMessage } from "@/lib/canvas-api";
import { RegistrationCodes } from "./security/registration-codes";

const path = "/admin/security";
const fields = { session:"登录会话",invite:"邀请链接",reset:"重置链接" };
const guardFields = { lifetime: "验证码有效期（秒）", window: "统计窗口（秒）", images: "每个 IP 最多取图次数", attempts: "每个 IP 最多提交次数" };
const modes: Record<RegistrationMode, [string, string]> = {
    closed: ["不开放注册", "隐藏自助注册入口。"],
    code: ["邀请码注册", "凭有效邀请码注册后即可登录。"],
    approval: ["审批注册", "用户提交申请，管理员通过后才能登录。"],
    mixed: ["混合注册", "有邀请码直接注册，未填邀请码则提交审批。"],
};
export function SecurityPage() {
    const [policy,setPolicy] = useState<SecurityPolicy>();
    const [busy,setBusy] = useState(false);
    const [error,setError] = useState("");
    useEffect(() => {
        void canvasApi<SecurityPolicy>(path).then(setPolicy,reason => setError(errorMessage(reason)));
    },[]);
    async function save(event:FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!policy || busy) return;
        const data = new FormData(event.currentTarget);
        const number = (key:string) => data.get(key) ? Number(data.get(key)) : undefined;
        const settings = securitySettings.safeParse({
            registration:data.get("registration"),
            registrationGuard: {
                lifetime:number("guard.lifetime"), window:number("guard.window"),
                images:number("guard.images"), attempts:number("guard.attempts"),
            },
            invite:number("invite"),reset:number("reset"),session:number("session"),
            protection:data.has("enabled") ? { attempts:number("attempts"),window:number("window") } : undefined,
        });
        if (!settings.success) return setError("请检查注册防护、有效期和登录保护，各项时长与次数须为正整数。");
        setBusy(true);
        try {
            await canvasApi(path,{ version:policy.version,settings:settings.data,password:data.get("password") });
            location.reload();
        } catch (reason) { setError(errorMessage(reason));setBusy(false); }
    }
    return <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        <h1 className="text-2xl font-semibold">账号安全</h1>
        {policy && <form className="mt-6 space-y-6 text-sm" onSubmit={save}>
            <fieldset id="registration" className="grid gap-4 border-t pt-5 sm:grid-cols-2">
                <legend className="pr-3 text-lg font-semibold">自助注册</legend>
                {Object.entries(modes).map(([key, [label, detail]]) => <label key={key} className="flex cursor-pointer items-start gap-2">
                    <input className="mt-1 accent-primary" type="radio" name="registration" value={key} defaultChecked={(policy.settings.registration ?? "closed") === key} />
                    <span className="grid gap-1 font-medium">{label}<span className="font-normal leading-5 text-muted-foreground">{detail}</span></span>
                </label>)}
                <p className="leading-6 sm:col-span-2">确认更新后生效。切换方式保留已有账号、待审批申请和邀请码。管理员仍可单独发送激活链接。<br />
                    <a className="underline underline-offset-4" href="#codes">管理邀请码</a>
                    <a className="ml-4 underline underline-offset-4" href="/admin/users?status=reviewing">查看待审批申请</a>
                </p>
            </fieldset>
            <fieldset className="grid gap-4 border-t pt-5 sm:grid-cols-2">
                <legend className="pr-3 text-lg font-semibold">注册防护</legend>
                <p className="leading-6 text-muted-foreground sm:col-span-2">所有自助注册均须输入一次性图形验证码。按来源 IP 分别统计取图和提交，成功与失败均计数。超限后需等待对应窗口结束。已有验证码和统计窗口沿用原到期时间。</p>
                {(Object.keys(guardFields) as (keyof typeof guardFields)[]).map(key => <label key={key} className="grid gap-2">{guardFields[key]}
                    <Input required type="number" min={1} step={1} name={`guard.${key}`}
                        defaultValue={(policy.settings.registrationGuard ?? defaultRegistrationGuard)[key]} />
                </label>)}
            </fieldset>
            <fieldset className="grid gap-4 border-t pt-5 sm:grid-cols-3">
                <legend className="pr-3 text-lg font-semibold">有效期（秒）</legend>
                {(Object.keys(fields) as (keyof typeof fields)[]).map(key => <label className="grid gap-2" key={key}>
                    {fields[key]}<Input type="number" name={key} min={1} step={1} defaultValue={policy.settings[key]} placeholder={`部署值 ${policy.defaults[key]}`} />
                    <span className="text-muted-foreground">当前生效 {policy.settings[key] ?? policy.defaults[key]} 秒</span>
                </label>)}
            </fieldset>
            <p>留空沿用部署值。仅影响新签发的会话和链接，现有 {policy.sessions} 个会话和 {policy.invitations} 条有效链接按原时间到期。</p>
            <fieldset className="grid gap-4 border-t pt-5 sm:grid-cols-2">
                <legend className="pr-3 text-lg font-semibold">登录保护</legend>
                <label className="flex items-center gap-2 sm:col-span-2"><input name="enabled" type="checkbox" defaultChecked={!!policy.settings.protection} />限制同一账号的连续登录尝试</label>
                <label className="grid gap-2">允许尝试次数<Input type="number" min={1} step={1} name="attempts" placeholder="未设置" defaultValue={policy.settings.protection?.attempts} /></label>
                <label className="grid gap-2">统计窗口（秒）<Input type="number" min={1} step={1} name="window" placeholder="未设置" defaultValue={policy.settings.protection?.window} /></label>
                <p className="leading-6 text-muted-foreground sm:col-span-2">从首次尝试开始计时。达到上限后，该账号须等窗口结束才能重试，管理员同样受限。登录成功或重置密码后清零。保存策略会清空登录计数，保留注册计数。</p>
            </fieldset>
            <label className="grid max-w-sm gap-2">管理员密码<Input required name="password" type="password" autoComplete="current-password" /></label>
            <div className="flex flex-wrap items-center gap-4">
                <Button disabled={busy}>确认更新安全策略</Button>
                <a className="underline underline-offset-4" href="/admin/audit?action=login.limited">查看受限事件</a>
            </div>
        </form>}
        {error && <p role="alert" className="mt-5 text-destructive">{error}</p>}
        {policy && <RegistrationCodes enabled={acceptsRegistrationCode(policy.settings.registration)} />}
    </main>;
}
