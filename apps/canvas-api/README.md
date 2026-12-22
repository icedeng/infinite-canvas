# Wayvia Canvas API

独立邀请制服务。原 Web、CLI 和桌面入口保持原有存储方式。当前阶段仅提供账号和用户管理，未接入云端作品或模型服务。暂不面向公网开放。

使用 Node.js 24 和仓库指定的 pnpm，在仓库根目录安装依赖。用独立 PostgreSQL 数据库，在本机设置以下环境变量。不要把实际密码或数据库连接串提交到 Git。

| 变量 | 说明 |
| --- | --- |
| `CANVAS_DATABASE_URL` | 画布专用 PostgreSQL 连接串，初始化和运行时分别使用有建表权限和仅具业务读写权限的身份 |
| `CANVAS_ORIGIN` | 浏览器访问源，精确到协议和端口，无路径或末尾斜杠。本机开发可用 `http://localhost:3000`，远程要求 HTTPS |
| `CANVAS_PORT` | API 回环监听端口，Web 开发代理读取同一变量 |
| `CANVAS_INVITE_SECONDS`、`CANVAS_RESET_SECONDS`、`CANVAS_SESSION_SECONDS` | 分别指定邀请链接、重置链接、登录会话的有效秒数。必须显式提供正整数，过期后重发或重新登录 |
| `CANVAS_ADMIN_PASSWORD_FILE` | 仅初始化首个管理员时使用。指向权限受限的随机初始密码文件，完成后撤销挂载 |

```sh
pnpm --filter @infinite-canvas/canvas-api init-db
pnpm --filter @infinite-canvas/canvas-api init-admin 你的管理员登录名
pnpm --filter @infinite-canvas/canvas-api start
```

初始化命令只创建 `canvas` schema 和所需表、索引，不删除旧库。为运行账号授予 schema 的 USAGE、业务表的 SELECT/INSERT/UPDATE/DELETE、审计表的 INSERT 和必要的序列权限。已有管理员时 `init-admin` 拒绝重复执行。数据库连接、初始化或权限失败时先排查配置，不能通过删库重置。

本地开发另开终端，提供相同的 `CANVAS_PORT`，执行 `pnpm --filter @infinite-canvas/web dev:wayvia`。用设置的源打开 `/admin/users`。正式环境同源转发 `/api/canvas/*`，保留路径与 Origin，禁用 API 缓存及敏感请求体日志。激活链接含一次性凭据，仅交付对应的受邀人，不能粘贴到公开页面、日志或工单。
