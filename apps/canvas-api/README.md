# Wayvia Canvas API

独立邀请制服务。原 Web、CLI 和桌面入口保持原有存储方式。当前提供账号管理、私有媒体存储、云端画布与个人渠道。暂不面向公网开放。

使用 Node.js 24 和仓库指定的 pnpm，在仓库根目录安装依赖。用独立 PostgreSQL 数据库，在本机设置以下环境变量。不要把实际密码或数据库连接串提交到 Git。

| 变量 | 说明 |
| --- | --- |
| `CANVAS_DATABASE_URL` | 画布专用 PostgreSQL 连接串，初始化和运行时分别使用有建表权限和仅具业务读写权限的身份 |
| `CANVAS_ORIGIN` | 浏览器访问源，精确到协议和端口，无路径或末尾斜杠。本机开发可用 `http://localhost:3000`，远程要求 HTTPS |
| `CANVAS_PORT` | API 回环监听端口，Web 开发代理读取同一变量 |
| `CANVAS_INVITE_SECONDS`、`CANVAS_RESET_SECONDS`、`CANVAS_SESSION_SECONDS` | 分别指定邀请链接、重置链接、登录会话的有效秒数。必须显式提供正整数，过期后重发或重新登录 |
| `CANVAS_ADMIN_PASSWORD_FILE` | 仅初始化首个管理员时使用。指向权限受限的随机初始密码文件，完成后撤销挂载 |
| `CANVAS_PROJECT_BYTES` | 可选。画布文档与素材库变更的 JSON 请求体上限，正整数字节数。不提供时沿用 Express JSON 解析器默认值，超出后返回 413，原记录不变。上线前需确定容量 |
| `CANVAS_PROJECT_CONFLICT` | 可选。`overwrite` 沿用最后保存生效，`reject` 在旧版本写入时返回 409。未配置时沿用原行为。删除始终要求版本一致 |

```sh
pnpm --filter @infinite-canvas/canvas-api init-db
pnpm --filter @infinite-canvas/canvas-api init-admin 你的管理员登录名
pnpm --filter @infinite-canvas/canvas-api start
```

初始化命令创建 `canvas` schema 和所需表、字段、索引，不删除旧库。为运行账号授予 schema 的 USAGE、业务表的 SELECT/INSERT/UPDATE/DELETE、审计表的 SELECT/INSERT 和必要的序列权限。已有管理员时 `init-admin` 拒绝重复执行。数据库连接、初始化或权限失败时先排查配置，不能通过删库重置。

管理员访问 `/admin/overview` 可按账号查看画布数量、已归档原件、预览和待确认上传。统计来自业务记录，不代表存储桶实际占用或在线状态。`/admin/users` 支持按登录时间和会话标识撤销单次登录，`/admin/audit` 可按账号全名和动作查询已记录的管理操作、登录及激活事件。当前未采集完整的登录失败与拒绝事件。

本地开发另开终端，提供相同的 `CANVAS_PORT`，执行 `pnpm --filter @infinite-canvas/web dev:wayvia`。用设置的源打开 `/admin/users`。正式环境同源转发 `/api/canvas/*`，保留路径与 Origin，禁用 API 缓存及敏感请求体日志。激活链接含一次性凭据，仅交付对应的受邀人，不能粘贴到公开页面、日志或工单。

## 私有媒体存储

同时提供 `CANVAS_MASTER_KEY_FILE` 和 `CANVAS_S3_ORIGINS` 后启用存储模块。密钥文件存放随机生成的 32 字节主密钥，以 64 位十六进制文本编码，限制为服务身份可读，独立于数据库备份。更换文件会使原有密文无法读取。未挂载时仍可管理账号，媒体和渠道接口未开放。

| 变量 | 含义 |
| --- | --- |
| `CANVAS_S3_ORIGINS` | 逗号分隔的 S3 API 源，使用 HTTPS，末尾无斜杠。本机 HTTP 开发可指定回环地址 `http://127.0.0.1:端口`。保留历史桶的源 |
| `CANVAS_UPLOAD_SECONDS`、`CANVAS_READ_SECONDS` | PUT 和 GET 签名的有效秒数，显式设置正整数。过期后需重新申请，签发的地址有效期内可以重复使用 |
| `CANVAS_MAX_UPLOAD_BYTES` | 单文件允许字节数，显式设置正整数。超出时拒绝签发。当前只支持单次 PUT 和条件复制，按供应商两项能力中较小者设置 |

1. 新建私有桶，给服务身份授权专用前缀内的读、写、条件复制和删除。桶 CORS 只允许站点源的 PUT、GET、HEAD 及所需的 Content-Type 和 Range 请求头。签名 URL 含临时授权信息，不记录到日志。
2. 在 `/admin/storage` 新增配置。验证会写入 `checks/`，并分别核对服务端读写、浏览器上传和浏览器读取。通过后才可启用。启用同目标的新版本将同步更新同一位置的历史凭据，切换桶时需保留旧桶读取权限。
3. `/assets/uploads` 返回暂存上传授权。客户端上传后调用 `/assets/:id/complete`，确认实际类型、大小和条件复制成功后才能通过 `/assets/read-urls` 读取。以上路径均位于 `/api/canvas` 下。`staging/` 和 `checks/` 可能残留中断的临时文件，尚未自动清理。不要对正式 `assets/` 配置临时文件清理规则。

## 云端画布

登录后在 `/canvas` 创建画布。管理员可从管理页进入自己的画布。列表只加载当前账号的摘要，打开 `/canvas/:id` 时才加载单个文档。画布节点及素材库保存稳定的资源键，文件通过 `/assets/resolve` 按用户和集合授权。缩略图、视频封面与原件可使用相同的键，分别存入不同集合。移除画布或素材只解除对应引用，保留媒体原件。

只有保存成功后才在另一设备继续编辑。断网或账号失效时保留当前页面，恢复网络或在新页面重新登录原账号后重试。另存副本沿用原媒体引用。关闭页面会丢失未提交的修改。视口、背景等设备偏好按账号和项目保存在本机。模型生成、聊天、第三方插件及作品包导入尚未接入，云端编辑器不启动本地服务或 WebDAV 同步。

## 个人渠道与访问策略

挂载主密钥后，用户可在画布设置的「渠道」中添加分组，选择列表格式和调用方式。`CANVAS_LIST_SECONDS` 为拉取列表的有效秒数，未设置则拒绝拉取。支持 OpenAI 和 Gemini 格式的模型列表。密钥按账号、渠道、分组及地址加密，仅返回配置状态和脱敏标识。切换地址前先移除所有分组的密钥。跨设备编辑出现版本冲突时重新加载配置。

管理员在 `/admin/policy` 指定域名清单、禁用的模型和协议。仅支持公网 HTTPS 域名及默认端口，连接时使用经过校验的解析地址，拒绝重定向。限制作用于新调用，不影响已保存的个人配置。云端禁用配置导入导出、地址栏导入密钥和自定义脚本。
