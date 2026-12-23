---
name: wayvia-deploy
description: 在 icedeng/infinite-canvas 项目中核对 Wayvia 正式环境、分析待发布差异、发布或回滚 canvas.wayvia.dev 的 Web 和画布 API。适用于“部署到 wayvia 服务器”“只发前端”“更新画布后端”“查线上版本”“回退上次发布”。本机 Docker 调试、普通 Git 推送和其他站点发布不适用。
---

# Wayvia 画布发布

从仓库根目录操作。先区分只读核查、准备发布、实际切换和回滚。按本次用户指令确定范围，之前会话的上线、重启或付费测试许可不可沿用。只问状态或方案时，完成只读核查就停。

## 先获取现场状态

```bash
git status --short --branch
git remote get-url origin
git log -3 --oneline
bash .agents/skills/wayvia-deploy/scripts/status.sh
```

- 本机 `~/.ssh/config` 的 `sub2api-hostodo` 指向 Wayvia 生产主机，使用该别名和 `sudo -n`。可用 `ssh -G sub2api-hostodo` 在本机核实用户、主机和 IdentityFile。换机时需要已有授权的 SSH 配置和已核验的主机指纹。不得输出密钥、整份环境文件、完整 `docker inspect`、数据库连接串或签名链接。
- 分别记录 `web/current` 指向、实际 API 镜像、`private/release.env` 中的 `CANVAS_RELEASE` 和 `canvas.schema_version`。Web 与 API 可各自发布。API 配置与实际镜像不一致时先查清。脚本还会核对公网页面与源站摘要、API 鉴权、暂存卷及在途任务。SSH 或数据库不可用时明确哪些信息未知，不能视为零任务。
- Fork 为 `icedeng/infinite-canvas`，常用分支 `codex/wayvia`，`upstream` 为原版。检查本地领先提交、未提交改动和远端目标 SHA。分别从线上 Web 和 API 的提交比对到用户指定的目标，关注 `packages/shared`、`packages/model-runtime`、依赖、`schema.sql`、`init-db.ts`、授权和路由。不要将其他会话的改动混入发布。需要推送时按当前授权使用 `git push git@github.com:icedeng/infinite-canvas.git HEAD:refs/heads/codex/wayvia`，并用 `git ls-remote` 验证。

## 选择发布路径

| 范围 | 行动 |
| --- | --- |
| 仅 Web | 确认兼容当前 API，在干净目标提交构建 Wayvia 入口，原子切换 `web/current`。保留旧页面仍引用的静态资源。 |
| 仅 API | 确认兼容现有 Web 和数据库，构建独立镜像。紧靠切换前复查在途任务，只有无在途任务或已明确安排停机处理时才替换 `api`。 |
| 数据库或跨层 | 先确认备份、升级脚本、初始化数据、最小授权和旧版本兼容性。兼容升级通常按数据库、API、Web 的顺序。同次发布使用同一个目标提交。 |
| 回滚 | 恢复本次切换前记录的组件版本。先核对数据兼容性，保留待归档原件。数据恢复与代码回退分开处理。 |

操作前阅读 [发布及回滚步骤](references/release.md) 的相应章节，结合目标提交的 [部署模板](../../../deploy/wayvia/README.md) 和 [API 说明](../../../apps/canvas-api/README.md) 核对实际命令。

## 共享资源与验收

- 站点 `https://canvas.wayvia.dev` 走 Cloudflare 和共享 `sub2api-caddy`，仅 `/api/canvas/*` 反代到宿主机回环 `127.0.0.1:3108`。常规发布无需改动共享服务、证书、DNS 或 Cloudflare。新增顶级页面路由要核对 Caddy 路由白名单和直接刷新。
- 复用 `sub2api-postgres` 中的独立库 `wayvia_canvas`。保留 `wayvia-canvas_pending-media` 加密暂存卷，禁止 `down -v`。私有 OSS、平台渠道及配额由管理端维护，不用部署模板覆盖。验证发布无需重发旧任务、提交付费模型或写入正式桶。
- 切换后再运行 `status.sh`，从正式域名核对受影响页面或接口，记录新旧版本、检查结果、未验证项及回退位置。异常时先判断当前实际版本，禁止盲目重复提交、切换或迁移。
