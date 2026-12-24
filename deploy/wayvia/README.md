# Wayvia 上线准备

仅用于 `icedeng/infinite-canvas` 的 Wayvia 入口。新站使用共享 Caddy，API 和 PostgreSQL 均在 Linux 宿主机回环网络。模板不会创建数据库、初始化账号、挂载静态目录或更改共享 Caddy。

## 交付物与权限

1. 记录待发布 Git 提交和上一版本。使用同一提交的 Web 与 API。在干净检出中按仓库锁文件安装依赖，执行 `pnpm --filter @infinite-canvas/web build:wayvia`。仅将 `apps/web/dist/wayvia/` 发布至 `/opt/infinite-canvas/web/releases/<提交>/`，排除开发插件目录、源映射及测试配置。确认 `config.js` 无凭据。使用同目录内的相对软链接 `current` 指向已检查的发布目录。将 `/opt/infinite-canvas/web` 只读挂载到共享 Caddy 的同名路径。
2. 为独立空库准备两个身份。初始化角色负责 schema 与授权，运行角色仅使用 `canvas` 业务表、视图和序列。审计表、站点历史、备份和告警事件表仅授予查询和写入新记录的权限。不要让应用使用数据库管理员。按 [API 说明](../../apps/canvas-api/README.md) 在受控环境完成 `init-db`、权限授予与 `init-admin`。初始化失败停止发布。
3. 在仓库外创建受限的 API 环境文件，按 API 说明填写连接串、回环端口、会话与邀请时间等经确认的值。端口须提前确认空闲。保持 `CANVAS_MEDIA_WORKERS` 未设置，直到完成凭据、S3、权限和在途任务核对。单独保管主密钥，确认容器内 `node` 用户有只读权限。不要把初始化密码或建表身份留给运行容器。
4. 运行 Compose 前通过部署环境指定 `CANVAS_RELEASE`、`CANVAS_ENV_FILE`、`CANVAS_MASTER_FILE`。后两者使用绝对路径。仓库根目录执行 `docker compose -f deploy/wayvia/compose.yaml config --quiet`，避免将展开后的秘密写入日志。`build api` 和 `up -d api` 仅在批准的发布窗口执行。按需将审核插件目录只读挂载到 API，未配置时不加载插件。

Compose 将 `pending-media` 独立命名卷挂到 `/var/lib/wayvia/pending-media`，仅供 API 用户读写加密暂存原件。重建容器时复用该卷，不要执行 `down -v`。监测磁盘空间，备份和恢复时保留与任务库匹配的暂存卷、对象和独立主密钥。回滚至不支持暂存的版本前先关闭执行器，保留卷并核对未完成归档。

## 工作台插件

在已安装冻结锁文件依赖的干净快照中执行 `pnpm exec node deploy/wayvia/build-plugins.mjs /绝对路径/新目录`。脚本按指定清单构建导演台、全景、多格式渲染、调用统计、主题和模板。调用统计的云端构建不保存请求和回复正文。按 [云端插件说明](../../apps/canvas-api/README.md#云端插件) 核对源码、依赖与清单摘要，保留仍在使用的版本。

将产物独立放到服务器 Web 目录以外，在 Compose 发布环境中用 `CANVAS_PLUGIN_ROOT` 指定该目录的绝对路径。未指定时挂载空清单。API 只读加载，切换前检查在途任务，保留旧目录和发布环境以便回退。后续发布沿用原路径即可。管理员在 `/admin/plugins` 选择部署版本并复核密码后生效。仅更新目录不会自动启用插件。

## 共享 Caddy 与 Cloudflare

- 更新 Compose 前先应用本目录 Caddyfile 的 `header_up X-Canvas-Client-IP` 配置。只允许经核对的 Cloudflare 网段回源，由 Caddy 使用 `CF-Connecting-IP` 覆盖客户端自带的同名内部头。禁止其他入口直达 API 或透传用户提供的 `X-Canvas-Client-IP`。Compose 启用 `CANVAS_REGISTRATION_PROXY=caddy` 后，缺失或无效的来源地址会让取图和注册返回 503。发布时用不同出口检查限额独立，并确认超限响应带 `Retry-After`。
- 确认现有 Caddy 能访问宿主机回环地址。仅在共享实例配置中导入本目录的站点块。先备份已有配置和挂载信息，首次增加挂载需要维护窗口重建共享容器。不得替换其他站点或同时启动第二个监听公网端口的代理。
- 向 Caddy 单独提供 `CANVAS_PORT`、`CANVAS_CERT_FILE`、`CANVAS_KEY_FILE` 和 `CANVAS_CF_RANGES`。证书与私钥路径均指向 Caddy 容器内只读文件，须覆盖 `canvas.wayvia.dev`。来源范围使用经核对的 Cloudflare 官方 IPv4 和 IPv6 网段，以空格分隔。仅依据直接连接地址限制来源。执行配置校验，缺少来源范围、证书或端口时停止发布。
- 域名保持代理，使用严格校验的 HTTPS 回源。为该域名的 `/api/*`、HTML、`/config.js` 和所有应用路由设置绕过缓存，检查其他规则与 Worker 不覆盖。仅对带内容摘要的静态资源另行配置缓存。保留 Cookie、Origin 与 SSE 连续响应。不要给站点配置固定 `/v1` 上游或 API 自动重试。
- 验证 `/api/canvas/auth/me` 未登录为 401、未知 API 与缺失构建资源为 404。直接访问 `/create`、`/create/history`、`/assets`、`/prompts`、`/extensions/…`、`/works?id=…`、`/notices`、`/history`、`/admin/tasks`、`/admin/channel-templates` 和 `/admin/models` 应能打开应用。仅发布受信任的本站品牌图片至 `/branding/`，缺失文件不得返回页面 HTML。确认登录和读取接口无共享缓存，逐次核对 `X-Request-Id`。用已登录的站点公告事件和实际模型事件分别验证首段、后续事件及断连。私有桶额外验证上传、条件复制、跨域读取、Range 和旧桶读取。

## 回滚与恢复

发布前记录配套数据库、原件版本、主密钥和配置的备份批次。按 API 说明在隔离环境演练。先发布维护预告，留出保存时间，再切换只读并暂停队列领取。记录待核实、等待上游和归档中的任务，尽量先完成收尾。恢复时禁用执行器，逐条核对已有上游编号与结果，避免重新生成。

回滚按兼容性选择匹配的 Web、API、站点配置和数据版本。先验证旧 API 能读取当前 schema 与任务，再切回对应镜像和静态软链接。涉及数据恢复时使用隔离副本，核对新增写入及影响后单独审批切换。复查原有站点、登录权限、私有原件与流式通道，确认后恢复接收和调度。
