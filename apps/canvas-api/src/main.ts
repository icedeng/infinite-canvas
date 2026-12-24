import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { auth } from "./auth.js";
import { config } from "./config.js";
import { db } from "./db.js";
import { ApiError } from "./session.js";
import { users } from "./users.js";
import { preferences } from "./preferences.js";
import { creation } from "./creation.js";
import { projects } from "./projects.js";
import { library } from "./library.js";
import { overview } from "./overview.js";
import { chats } from "./chats.js";
import { personalHistory, tasks } from "./tasks.js";
import { results } from "./results.js";
import { works } from "./works.js";
import { inventory } from "./inventory.js";
import { quotas } from "./quotas.js";
import { site, startSite } from "./site.js";
import { operations } from "./operations.js";
import { pluginRoutes } from "./plugins.js";
import { startPromptSync } from "./prompts/sync.js";
import { promptRoutes } from "./prompts/routes.js";
import { security } from "./security.js";

const app = express();
let startWorkers: (() => () => Promise<void>) | undefined;
app.disable("x-powered-by");
app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set({ "Cache-Control": "private, no-store", "X-Request-Id": res.locals.requestId });
    if (!["HEAD", "GET"].includes(req.method) && (req.get("origin") !== config.CANVAS_ORIGIN || !req.is("application/json"))) {
        throw new ApiError(403, "请求来源或格式无效");
    }
    next();
});
app.use("/api/canvas/preferences", express.json({ limit: config.CANVAS_PROJECT_BYTES }), preferences);
app.use("/api/canvas/creation", express.json({ limit: config.CANVAS_PROJECT_BYTES }), creation);
app.use("/api/canvas/projects", express.json({ limit: config.CANVAS_PROJECT_BYTES }), projects);
app.use("/api/canvas/works", express.json({ limit: config.CANVAS_PROJECT_BYTES }), works);
app.use("/api/canvas/library", express.json({ limit: config.CANVAS_PROJECT_BYTES }), library);
app.use("/api/canvas/chats", express.json({ limit: config.CANVAS_PROJECT_BYTES }), chats);
app.use("/api/canvas", personalHistory);
if (process.env.CANVAS_MASTER_KEY_FILE) {
    const { models } = await import("./models.js");
    app.use("/api/canvas/models", express.json({ limit: config.CANVAS_MODEL_BYTES }), models);
}
if (process.env.CANVAS_MEDIA_WORKERS) {
    const { preparePendingMedia } = await import("./pending-media.js");
    await preparePendingMedia();
    await db.query(`SELECT q.version,canvas.queue_restricted(q.rules,'','','',true)
        FROM canvas.media_jobs,canvas.media_inputs,canvas.queue_control q,canvas.queue_events LIMIT 0`);
    const { media,queue } = await import("./media.js");
    startWorkers = (await import("./media-worker.js")).startWorkers;
    app.use("/api/canvas/tasks", express.json({ limit: config.CANVAS_MODEL_BYTES }), media);
    app.use("/api/canvas/admin", express.json(), queue);
} else {
    app.use(["/api/canvas/tasks","/api/canvas/admin/queues"], () => {
        throw new ApiError(503,"管理员尚未启用后台媒体任务");
    });
}
app.use(express.json());
app.use("/api/canvas/auth", auth);
app.use("/api/canvas", quotas);
app.use("/api/canvas", site);
app.use("/api/canvas", pluginRoutes);
app.use("/api/canvas", promptRoutes);
app.use("/api/canvas/admin/users", users);
app.use("/api/canvas/admin/operations", operations);
app.use("/api/canvas/admin/security",security);
app.use("/api/canvas/admin", overview);
app.use("/api/canvas/admin",inventory);
app.use("/api/canvas/admin/tasks", tasks);
app.use("/api/canvas/admin/results", results);
if (process.env.CANVAS_MASTER_KEY_FILE) {
    await db.query("SELECT 1 FROM canvas.channel_settings, canvas.channel_keys, canvas.platform_channels, canvas.model_policy, canvas.catalog_versions LIMIT 0");
    const { platformChannels } = await import("./platform-channels.js");
    app.use("/api/canvas/admin/platform-channels", platformChannels);
    const { catalog } = await import("./catalog.js");
    app.use("/api/canvas",catalog);
    const { channels, policies } = await import("./channels.js");
    app.use("/api/canvas/channels", channels);
    app.use("/api/canvas/admin/model-policies", policies);
}
if (process.env.CANVAS_MASTER_KEY_FILE && process.env.CANVAS_S3_ORIGINS) {
    await db.query("SELECT a.upload_expires_at FROM canvas.storage_profiles,canvas.assets a,canvas.staging_checks LIMIT 0");
    const { profiles } = await import("./profiles.js");
    const { assets } = await import("./assets.js");
    const { staging } = await import("./staging.js");
    app.use("/api/canvas/admin/staging",staging);
    app.use("/api/canvas/admin/storage-profiles", profiles);
    app.use("/api/canvas/assets", assets);
}
app.use((_req, res) => res.status(404).json({ error: "接口不存在" }));
const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) {
        console.error("画布流式请求未完成", res.locals.requestId, error.code ?? error.name);
        res.destroy();
        return;
    }
    if (error instanceof ApiError) res.status(error.status).json({ error: error.message });
    else if (error instanceof ZodError || error.type === "entity.parse.failed") res.status(400).json({ error: "请检查提交内容和格式" });
    else if (error.type === "entity.too.large") res.status(413).json({ error: "请求内容超过服务允许的大小" });
    else {
        console.error("画布服务请求失败", res.locals.requestId, error.code ?? error.name);
        res.status(500).json({ error: "服务暂不可用，请稍后重试", requestId: res.locals.requestId });
    }
};
app.use(handleError);

await db.query("SELECT p.content_key FROM canvas.prompts p, canvas.prompt_sync_logs, canvas.prompt_sources, canvas.prompt_reviews LIMIT 0");
await db.query("SELECT 1 FROM canvas.preferences, canvas.creation_records, canvas.creation_assets, canvas.users, canvas.sessions, canvas.invitations, canvas.projects, canvas.project_assets, canvas.libraries, canvas.library_assets LIMIT 0");
await db.query("SELECT a.resource_key FROM canvas.audit_logs a,canvas.asset_links LIMIT 0");
await db.query("SELECT 1 FROM canvas.schema_version,canvas.incident_events,canvas.backup_records LIMIT 0");
await db.query("SELECT p.overrides FROM canvas.plugin_data,canvas.plugin_policy p,canvas.plugin_events,canvas.plugin_assets LIMIT 0");
await db.query("SELECT 1 FROM canvas.security_policy,canvas.login_attempts,canvas.registration_codes LIMIT 0");
await db.query("SELECT 1 FROM canvas.registration_attempts,canvas.registration_captchas LIMIT 0");
await db.query("SELECT a.original_mime FROM canvas.visible_assets a,canvas.output_reviews LIMIT 0");
await db.query("SELECT 1 FROM canvas.assigned_outputs LIMIT 0");
await db.query("SELECT t.channel_id,t.provider_host,t.text_input FROM canvas.generation_tasks t,canvas.channel_events,canvas.notices LIMIT 0");
await db.query("SELECT q.rules FROM canvas.user_quota q,canvas.quota_events LIMIT 0");
await db.query("SELECT a.sha256,a.original_mime,a.reserved_until FROM canvas.assets a,canvas.works,canvas.work_assets,canvas.quota_policy LIMIT 0");
await db.query("SELECT 1 FROM canvas.chat_threads, canvas.chat_assets, canvas.generation_tasks, canvas.task_outputs, canvas.media_jobs LIMIT 0");
// 首版仅运行一个执行进程。重启后不重放已经发出的流式请求。
await db.query(`UPDATE canvas.generation_tasks SET status='interrupted', ended_at=now(), problem='服务重启，回复未完成'
    WHERE kind IN ('text','chat') AND status='running'`);
let stopWorkers: (() => Promise<void>) | undefined;
const stopSite = await startSite();
const stopPromptSync = startPromptSync();
const server = app.listen(config.CANVAS_PORT, "127.0.0.1", () => {
    stopWorkers = startWorkers?.();
    console.log(`Canvas API 启动于 127.0.0.1:${config.CANVAS_PORT}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    stopSite();
    stopPromptSync();
    const drained = stopWorkers?.();
    server.close(() => void Promise.resolve(drained).then(() => db.end()));
});
