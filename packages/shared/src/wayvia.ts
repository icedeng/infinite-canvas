import { z } from "zod";
import type { CanvasDocument } from "./canvas/schema/canvas.js";
import type { ModelChannel } from "./channels.js";
import type { InstalledPlugin } from "./plugins.js";

export type ReviewedPlugin = InstalledPlugin & { pluginApi: number; dependencies: string[]; affected: number };
export type PluginPolicy = {
    version: number; groupVersion: number; groups: { id: string; name: string }[];
    members: number; inherited: boolean; defaults: string[]; records: ReviewedPlugin[]; unavailable: number;
    history: { version: number; actor: string; reason: string; createdAt: string; previous: string[] | null }[];
};

export const cloudTextScripts = ["openai-text", "openai-chat-text"] as const;
export const cloudScripts = [...cloudTextScripts, "openai-image", "openai-video", "openai-audio"] as const;
export const cloudScriptLabels = {
    "openai-text": "Responses", "openai-chat-text": "Chat Completions",
    "openai-image": "Images 生图与编辑", "openai-video": "Videos 视频", "openai-audio": "Speech 语音",
};
export const scriptCapabilities = {
    "openai-text":"text", "openai-chat-text":"text", "openai-image":"image", "openai-video":"video", "openai-audio":"audio",
} as const;
// 个人渠道及分组只接受字母、数字、下划线和短横线，平台标识使用独立命名空间。
export const platformPrefix = "platform:";
export const platformModel = z.object({ name: z.string().trim().min(1), scriptId: z.enum(cloudScripts) }).strict();
export type PlatformOffer = {
    id: string; name: string; revision: number; models: z.infer<typeof platformModel>[];
};
export type PlatformChannel = PlatformOffer & { baseUrl: string; enabled: boolean };
const catalogFields = {
    id:z.string().uuid(), name:z.string().trim().min(1), enabled:z.boolean(),
    groups:z.array(z.string().uuid()), order:z.number().int().safe(),
};
const siteImage = z.string().trim().regex(/^(?:\/(?:sponsors|branding)\/[\w-]+\.(?:svg|png|webp|jpe?g))?$/i);
export const channelTemplate = z.object({
    ...catalogFields, description:z.string().trim(), baseUrl:z.string().trim().min(1),
    website:z.string().trim().min(1), logo:siteImage,
    listFormat:z.enum(["openai","gemini"]),
}).strict();
export const catalogModel = z.object({
    ...catalogFields, model:z.string().trim().min(1), scriptId:z.enum(cloudScripts), disabledNote:z.string().trim(),
}).strict();
export type ChannelTemplate = z.infer<typeof channelTemplate>;
export type CatalogModel = z.infer<typeof catalogModel>;
export type CatalogEntry = ChannelTemplate | CatalogModel;
export type CatalogSection = "channel-templates" | "models";
export type CatalogDraft = {
    version:number; entries:CatalogEntry[]; groups:{id:string;name:string}[];
    history:{version:number;actor:string;reason:string;at:string}[];
};
export type CatalogPreview = { added:number; changed:number; removed:number; audience:number; entries:CatalogEntry[] };
export type ChannelCatalog = {
    templates:Omit<ChannelTemplate,"groups"|"enabled"|"order">[];
    models:(Omit<CatalogModel,"groups"|"enabled"|"order"|"disabledNote"> & { disabled:string | null })[];
};
// 生成偏好与渠道凭据分开。仅持久化可在工作台编辑的非凭据字段。
const promptUrl = z.string().url().regex(/^https?:\/\//i);
export const cloudPreferences = z.object({
    appearance: z.object({
        mode: z.enum(["system", "light", "dark"]),
        theme: z.string().min(1).nullable(),
        layout: z.string().min(1).nullable(),
    }).strict().optional(),
    generation: z.object({
        audioVoice: z.string(), audioFormat: z.string(), audioSpeed: z.string(), audioInstructions: z.string(),
        videoSize: z.string(), videoSeconds: z.string(), vquality: z.string(), videoGenerateAudio: z.string(),
        videoWatermark: z.string(), videoMode: z.string(), systemPrompt: z.string(),
        reasoningEffort: z.enum(["auto", "low", "medium", "high", "xhigh"]),
        quality: z.string(), size: z.string(), background: z.string(), count: z.string(), canvasImageCount: z.string(),
        autoFocusOnSelect: z.boolean(), generateImageThumbnails: z.boolean(),
        generationOptions: z.record(z.array(z.object({ value: z.string(), label: z.string(), enabled: z.boolean() }))),
    }).partial().optional(),
    prompts: z.object({
        subscriptions: z.record(z.boolean()).optional(),
        sources: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean(), builtIn: z.boolean(),
            url: promptUrl, homepage: z.union([promptUrl, z.literal("")]) }).strict()),
        schedule: z.object({ intervalMinutes: z.number().nonnegative() }).strict(),
    }).strict().optional(),
});
export type CloudPreferences = z.infer<typeof cloudPreferences>;
export const channelDefaults = z.object({
    textModel: z.string(), imageModel: z.string(), videoModel: z.string(), audioModel: z.string(),
}).partial().strict();
export type ChannelDefaults = z.infer<typeof channelDefaults>;
export type CloudChannels = { channels: ModelChannel[]; revision: number; defaults: ChannelDefaults; platform: PlatformOffer[] };
export type ManagedChannel = {
    id: string; name: string; host: string; revision: number; version: number;
    paused: boolean; reason: string | null; groups: number; configured: number; models: number;
    protocols: (typeof cloudScripts)[number][]; lastAt: string | null; lastStatus: string | null;
    lastFailure: string | null; failureAt: string | null;
    queued: number; suspended: number; running: number;
};
export type MemberNotice = {
    id: string; topic: "review" | "channel"; message: string; createdAt: string; read: boolean; media: boolean;
};
export const stagingStates = {
    candidate:"可清理暂存副本",active:"上传授权或预占仍有效",protected:"保留，无法确认清理条件",
    absent:"暂存副本不存在",unavailable:"无法访问存储，已停止",changed:"对象已变化，需重新核对",
    removed:"已移除暂存副本",uncertain:"删除结果待核实，请重新巡检",
};
export type StagingCheck = {
    id:string; assetId:string; state:keyof typeof stagingStates; bytes:string|null; username:string;
    profile:string; actor:string; createdAt:string; checkedAt:string|null; reason:string|null;
};
export type QueueRule = { paused:boolean; accepting:boolean };
export type QueueEvent = {
    version:number; target:string; at:string; username:string; reason:string; previous:QueueRule; current:QueueRule;
};
export type QueuePolicy = QueueRule & {
    version:number; rules:Record<string,QueueRule>; queued:number; running:number;
};
export type QueueImpact = QueueRule & {
    target:string; version:number; queued:number; running:number; suspended:number; stopping:number; restarting:number;
};
export type ModelPolicy = {
    version: number;
    allowHosts: string[];
    denyHosts: string[];
    disabledModels: string[];
    disabledScripts: string[];
};

export const accountName = z.string().trim().min(1).regex(/^[\p{L}\p{N}_.@-]+$/u);
export const registrationMode = z.enum(["closed", "code", "approval", "mixed"]);
export type RegistrationMode = z.infer<typeof registrationMode>;
export const acceptsRegistrationCode = (mode?: RegistrationMode) => mode === "code" || mode === "mixed";
export type RegistrationCode = {
    id: string; hint: string; createdAt: string; maxUses: number; used: number; revoked: boolean;
};
const seconds = z.number().int().positive().safe();
export const defaultRegistrationGuard = { lifetime: 300, window: 600, images: 20, attempts: 5 };
export type RegistrationCaptcha = { id: string; image: string };
export const securitySettings = z.object({
    registration:registrationMode.optional(),
    registrationGuard: z.object({ lifetime: seconds, window: seconds, images: seconds, attempts: seconds }).strict().optional(),
    invite:seconds.optional(),reset:seconds.optional(),session:seconds.optional(),
    protection:z.object({ attempts:seconds,window:seconds }).strict().optional(),
}).strict();
export type SecuritySettings = z.infer<typeof securitySettings>;
export type SecurityPolicy = {
    version:number; settings:SecuritySettings; defaults:{ invite:number;reset:number;session:number };
    sessions:number; invitations:number;
};
export const duties = { member:"普通用户",ops:"运维",reviewer:"内容审核员" };
export const userAction = z.enum(["approve", "reject", "invite", "reset", "revoke", "disable", "enable", "logout", "promote", "demote","ops","reviewer","member"]);
export type UserAction = z.infer<typeof userAction>;
export type WayviaAccount = { id: string; username: string; admin: boolean; duty:keyof typeof duties };
export const siteModes = {
    normal: "正常开放", paused: "暂停生成", prepare: "准备只读维护", readonly: "只读维护",
} as const;
export const siteLinks = { homeUrl:"Wayvia 主站",helpUrl:"使用帮助",feedbackUrl:"意见反馈" };
const siteLink = z.string().trim().refine(value => {
    if (!value) return true;
    try {
        const url = new URL(value);
        return url.protocol==="https:" && !url.username && !url.password && !url.search && !url.port &&
            /^https:\/\/[^/]+/i.test(value) && !/[\s\\]/.test(value);
    } catch { return false; }
});
export const defaultBrand = {title:"Wayvia",loginNote:"",logo:"",icon:"",homeUrl:"",helpUrl:"",feedbackUrl:""};
export const siteSettings = z.object({
    mode: z.enum(["normal","paused","prepare","readonly"]),
    title: z.string().trim().min(1),
    loginNote: z.string().trim(),
    logo:siteImage.default(""),icon:siteImage.default(""),
    homeUrl:siteLink.default(""),helpUrl:siteLink.default(""),feedbackUrl:siteLink.default(""),
    announcement: z.string().trim(),
    audience: z.enum(["all","members"]),
    starts: z.string().datetime().nullable(),
    ends: z.string().datetime().nullable(),
    maintenance: z.string().trim(),
    uploads: z.boolean(),
    disabled: z.array(z.enum(["text","chat","image","audio","video"])),
}).strict().refine(s => !s.starts || !s.ends || Date.parse(s.starts) < Date.parse(s.ends), "公告结束时间必须晚于生效时间");
export type SiteSettings = z.infer<typeof siteSettings>;
export type SiteVersion = { version: number; settings: SiteSettings; updatedAt: string; actor: string | null };
export type SiteStatus = Omit<SiteSettings, "starts" | "ends" | "audience"> & { unread?:number; registration: RegistrationMode };
export const backupComponents = { database: "PostgreSQL", objects: "S3 版本或副本", master: "加密主密钥" };
export const backupResults = { saved: "备份成功", failed: "备份失败", verified: "恢复演练通过", invalid: "恢复演练失败", requested: "申请恢复" };
export const incidentStates = { open: "待处理", acknowledged: "已确认", recovered: "已恢复", closed: "已关闭" };
export type BackupRecord = {
    component: keyof typeof backupComponents; result: keyof typeof backupResults; reference: string;
    happenedAt: string; actor: string; id: string;
};
export type Incident = {
    id: string; username: string; status: string; requestId: string; updatedAt: string;
    state: keyof typeof incidentStates; version: number; assigned: string | null; note: string | null; actor: string | null;
};
export type Operations = {
    at: string; database: string; schema: string; api: string; node: string;
    worker: { enabled: boolean; tick: string | null; lastSuccess: string | null; failures: number };
    queued: number; expired: number; streams: number; lastMedia: string | null;
    storage: { name: string; checked: string | null; failed: boolean } | null;
    backups: BackupRecord[]; admins: string[];
};
export const generationKinds = ["text", "chat", "image", "video", "audio"] as const;
export type GenerationKind = typeof generationKinds[number];
export const uploadKinds = ["image", "video", "audio", "attachment"] as const;
const limit = z.number().int().positive().safe().optional();
export const quotaRules = z.object({
    storage: limit, file: limit, concurrent: limit, queued: limit,
    uploads: z.array(z.enum(uploadKinds)).nonempty().optional(),
    period: z.enum(["day", "month"]).optional(),
    text: limit, chat: limit, image: limit, video: limit, audio: limit,
}).strict().refine(rules => rules.period || !generationKinds.some(kind => rules[kind] !== undefined), "设置生成额度时请选择统计周期");
export type QuotaRules = z.infer<typeof quotaRules>;
export type QuotaPolicy = { version: number; rules: QuotaRules };
export type QuotaGroup = { id:string; name:string; members:number; rules:QuotaRules };
export type QuotaSettings = QuotaPolicy & {
    groups:QuotaGroup[];
    member?:{ username:string; groupId:string|null; rules:QuotaRules };
};
export type QuotaSource = "个人" | "用户组" | "平台" | "部署上限";
export type QuotaUsage = QuotaPolicy & {
    username: string;
    fileLimit: number | null;
    group:string|null;
    sources:Partial<Record<keyof QuotaRules,QuotaSource>>;
    periods:Partial<Record<GenerationKind,QuotaRules["period"]>>;
    used: Record<GenerationKind | "storage" | "concurrent" | "queued", number>;
    reserved: Record<GenerationKind | "storage", number>;
};
export type ManagedUser = WayviaAccount & {
    status: "pending" | "reviewing" | "rejected" | "active" | "disabled";
    createdAt: string;
    lastLogin: string | null;
    sessions: number;
    linkExpires: string | null;
};
export type AccountLink = { url: string; expires: string };
export type AccountBatchRow = {
    username:string; skip:string | null; previous:string | null; link?:AccountLink;
};
export type AccountBatch = {
    action:"invite" | "group"; groupId:string|null; group:string|null; version:number;
    rows:AccountBatchRow[]; requestId?:string;
};

export type StorageProfile = {
    id: string;
    name: string;
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    pathStyle: boolean;
    keyHint: string | null;
    status: "active" | "history" | "draft";
    checkedAt: string | null;
    problem: string | null;
    references: number;
};
export type StorageProbe = { id: string; put: string; get: string; content: string };

export type ProjectSummary = Pick<CanvasDocument, "id" | "title" | "createdAt" | "updatedAt"> & {
    revision: number;
    nodeCount: number;
    connectionCount: number;
};
export type CloudProject = { document: CanvasDocument; revision: number };
export type ProjectList = { items: ProjectSummary[]; next: string | null };

export type ManagedSession = { id: string; createdAt: string; expiresAt: string; current: boolean };
export type AccountUsage = {
    username: string;
    projects: number;
    originals: number;
    previews: number;
    pending: number;
    bytes: string;
};
export type AdminOverview = {
    tasks: Record<string,number>;
    at: string;
    active: number;
    pending: number;
    reviewing: number;
    rejected: number;
    disabled: number;
    sessions: number;
    storage: string | null;
    storageConfigured: boolean;
    usage: AccountUsage[];
};
export const reportGroups = {
    day:"日期（UTC）", kind:"生成类型", model:"模型", host:"供应商域名", script:"调用协议", username:"账号",
};
export type ReportGroup = keyof typeof reportGroups;
export type ReportRow = {
    label:string | null; total:number; accounts:number; outputs:number; completed:number; failed:number;
    interrupted:number; archive_failed:number; cancelled:number; partial:number; unknown:number; active:number;
    seconds:number | null; bytes:string | null;
};
export type GenerationReport = { at:string; group:ReportGroup; from:string | null; to:string | null; items:ReportRow[] };
export type AuditEvent = {
    id: string;
    actor: string | null;
    subject: string | null;
    action: string;
    resourceId: string | null;
    outputId: string | null;
    requestId: string;
    createdAt: string;
};

export type GenerationSummary = {
    id: string; username: string; projectId: string | null; kind: "chat" | "text" | "image" | "video" | "audio";
    model: string; platform: boolean; scriptId: string; status: string; problem: string | null;
    createdAt: string; endedAt: string | null; requestId: string;
};
export const reviewStates = { pending:"待复核", verified:"已核实", restricted:"已限制展示" };
export const taskKinds = { text: "文本", chat: "画布聊天", image: "图片", video: "视频", audio: "音频" };
export type GenerationOutput = {
    id: string; ordinal: number; mime: string | null; bytes: string | null;
    review: { state:keyof typeof reviewStates; version:number; reason:string; actor:string; at:string; reviewer:string|null } | null;
};
export type AssignedOutput = Pick<GenerationOutput,"id"|"ordinal"|"mime"|"bytes"> & { taskId:string; at:string };
export type FaultSummary = Pick<GenerationSummary,"id"|"requestId"|"kind"|"status"|"createdAt">;
export type GenerationSubmission = {
    prompt: string; references: (string | null)[]; options: Record<string, string | number | null>;
};
export type GenerationDetail = GenerationSummary & {
    submission: GenerationSubmission | null;
    outputs: GenerationOutput[]; suspended: boolean; requested:number|null; received:number|null;
};
export const recoveryActions = {waiting:"继续查询视频", archiving:"补归档"};
export type RecoveryItem = {
    id:string; action:keyof typeof recoveryActions | null; stamp:string|null; skip:string|null;
};
export type RecoveryList = {items:RecoveryItem[]; requestId:string};
export type PersonalTask = Pick<GenerationDetail,"id" | "kind" | "model" | "platform" | "status" | "problem" | "projectId" | "createdAt" | "suspended"> & {
    taskId: string | null; projectTitle:string | null; projectDeleted:boolean;
    outputs: { id: string; ordinal: number; mime: string | null; previewId: string | null; review:keyof typeof reviewStates|null }[];
};
export const taskStates: Record<string, string> = {
    queued: "排队中", running: "执行中", waiting: "等待上游", archiving: "归档中", completed: "已完成",
    interrupted: "已中断", failed: "失败", cancelled: "已取消", partial: "部分成功", unknown: "待核实", archive_failed: "归档失败",
};
