# Wayvia 发布与回退

## 现场约定

服务器命令用 `ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes sub2api-hostodo 'sudo -n bash -se'`，通过带引号的 heredoc 传脚本。若另设 `WAYVIA_SSH_HOST`，以下命令也要使用同一已核实的别名。远端根目录为 `/opt/infinite-canvas`。不要把 SSH 私钥复制到服务器。

| 对象 | 位置与约束 |
| --- | --- |
| Web | `web/current` 是指向 `releases/<web版本>` 的相对软链接，实际文件在 `web/releases/<web版本>/`。共享 Caddy 只读挂载整个 `web`。 |
| API | `releases/<api版本>/api/` 是精简镜像构建目录。Compose 项目 `wayvia-canvas` 的服务名为 `api`，镜像 `wayvia-canvas-api:<api版本>`，容器 `wayvia-canvas-api-1`。宿主机网络、只读根文件系统、非 root。 |
| 配置 | `private/release.env` 引用 `private/api.env` 和 `private/master.key`。只调整发布版本，保留环境文件和密钥权限。Compose 用 `config --quiet` 或 `config --images`，避免打印展开值。 |
| 数据 | `sub2api-postgres` 内独立库 `wayvia_canvas`、schema `canvas`，所有者 `canvas_owner` 为 NOLOGIN，`canvas_app` 是应用角色。备份目录 `backups/`。共享数据库服务由 `/opt/sub2api/compose.infra.yml` 管理。 |
| 媒体 | API 在 `/var/lib/wayvia/pending-media` 读写专用持久卷，原件归档到后台配置的私有阿里云 OSS。后端自动识别官方端点。补归档不重发模型请求。保留原密钥和卷，磁盘空间不足先处理，不能将卷当缓存清空。 |
| 入口 | `sub2api-caddy` 属于 `/opt/sub2api/compose.app.yml`。`deploy/wayvia/Caddyfile` 是站点模板。只有明确涉及代理变更时才核对线上导入文件，先备份、验证、按授权重载并复查其他站点。 |

若目标版本启用 `CANVAS_REGISTRATION_PROXY`，同时核对目标代码与线上 Caddy 的 `X-Canvas-Client-IP` 约定。确保只信任已校验的 Cloudflare 来源，由代理覆盖客户端传入的同名头。更新 API 镜像不会自动应用 Caddy 模板。需要变更共享代理时先明确影响和授权，按依赖顺序切换并核实注册接口。

## 准备发布包（本机 Bash）

用 `status.sh` 记录旧版本，分开看 `git diff <旧Web> <目标> -- apps/web packages` 和 `git diff <旧API> <目标> -- apps/canvas-api packages deploy/wayvia`，并检查根依赖与锁文件。若本机没有旧提交，先从 Fork 获取相应历史。`TARGET` 选用用户指定并已核实的 Git 提交。使用相同的短 SHA 作为发布目录名和镜像标签。已存在同名产物时先核对摘要，避免覆盖运行版本。

```bash
set -euo pipefail
sha=$(git rev-parse --verify "${TARGET:?请指定目标提交}^{commit}")
rev=$(git rev-parse --short "$sha")
stage=$(mktemp -d)
printf 'rev=%s stage=%s\n' "$rev" "$stage"
```

发布包含 Web 时执行下段。快照中必须有 `VERSION`、`CHANGELOG.md` 及工作区依赖。使用项目锁文件对应的 pnpm，检查目标若有新静态目录需同步更新白名单。正式站屏蔽 `plugin-files-sw.js` 和开发插件。

```bash
mkdir "$stage/src"
git archive "$sha" | tar -xf - -C "$stage/src"
(
  cd "$stage/src"
  pnpm install --frozen-lockfile
  pnpm --filter @infinite-canvas/web build:wayvia
  cd apps/web/dist/wayvia
  test -s index.html
  test -s config.js
  test -z "$(find assets -name '*.map' -print -quit)"
  COPYFILE_DISABLE=1 tar -czf "$stage/web.tar.gz" agents assets config.js icons index.html logo.svg sponsors
  shasum -a 256 index.html config.js
)
```

发布 API 时从目标提交打包。先核对 `deploy/wayvia/Dockerfile`、同目录 `Dockerfile.dockerignore` 和新增工作区依赖，保持构建上下文匹配。

```bash
git archive --format=tar.gz -o "$stage/api-release.tar.gz" "$sha" \
  package.json pnpm-lock.yaml pnpm-workspace.yaml deploy/wayvia \
  apps/canvas-api/package.json apps/canvas-api/src \
  packages/shared/package.json packages/shared/src \
  packages/model-runtime/package.json packages/model-runtime/src
```

检查 `tar -tzf` 清单，排除私有配置、开发产物和凭据。授权发布后按本次生成的包上传。以下命令只创建新包，SSH 传入的是二进制数据，不能再用同一标准输入传脚本。若连接中断，先检查已上传文件大小和摘要，再处理不完整文件。

```bash
for bundle in "$stage"/*.tar.gz; do
  name=$(basename "$bundle")
  digest=$(shasum -a 256 "$bundle" | cut -d' ' -f1)
  ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes "${WAYVIA_SSH_HOST:-sub2api-hostodo}" \
    "sudo -n bash -ec 'set -C; cd /opt/infinite-canvas; mkdir -p releases/$rev; cd releases/$rev; cat > $name; echo \"$digest  $name\" | sha256sum -c -'" < "$bundle"
done
```

## 切换 API（远端 Bash）

每个远端脚本先 `set -euo pipefail` 并 `cd /opt/infinite-canvas`。显式填入已核实的 `rev`、`old_api`、`old_web` 短 SHA，跨 SSH 调用需重新设置。不要把未校验的用户文本插入远端命令。先构建，不启动额外的正式 API 进程，避免打断已有流式请求或重复启动执行器。

```bash
mkdir "releases/$rev/api"
tar -xzf "releases/$rev/api-release.tar.gz" -C "releases/$rev/api"
(cd "releases/$rev/api" && docker build -t "wayvia-canvas-api:$rev" -f deploy/wayvia/Dockerfile . </dev/null)
compose="releases/$rev/api/deploy/wayvia/compose.yaml"
CANVAS_RELEASE="$rev" docker compose --env-file private/release.env -f "$compose" config --quiet
```

**存在数据库变更时**，核对目标 `apps/canvas-api/README.md`、`src/init-db.ts`、`src/schema.sql` 及 `main.ts` 的启动检查。备份当前独立库并检查 `pg_restore --list`，按需同步卷和原件备份。确认升级授权后，使用受控初始化身份连接 `wayvia_canvas` 并按需 `SET ROLE canvas_owner`，执行目标版本完整初始化逻辑。若存在额外数据写入，必须包含该步骤。核对目标 `canvas.schema_version`、新表及视图的最小授权和运行身份可用性。不要给应用提权、重建共享库或重置管理员。升级失败或旧版不兼容时先停止切换并评估恢复路径。

**切换前**，再运行 `status.sh`，确认旧版本未变、无在途任务、流式会话或租约。`unresolved` 单独表示历史失败、部分完成或待核实的任务。脚本运行成功本身不代表允许重启。若需维护或暂停领取，按当次授权执行并记录原状态。

```bash
compose="releases/$rev/api/deploy/wayvia/compose.yaml"
backup="private/release.env.before-$rev"
next="private/release.env.next-$rev"
unset CANVAS_RELEASE
test "$(docker inspect -f '{{.Config.Image}}' wayvia-canvas-api-1)" = "wayvia-canvas-api:$old_api"
grep -Fxq "CANVAS_RELEASE=$old_api" private/release.env
test ! -e "$backup"
test ! -e "$next"
cp -p private/release.env "$backup"
cp -p private/release.env "$next"
sed -i "s/^CANVAS_RELEASE=$old_api$/CANVAS_RELEASE=$rev/" "$next"
docker compose --env-file "$next" -f "$compose" config --images | grep -Fx "wayvia-canvas-api:$rev"
mv -T "$next" private/release.env
docker compose --env-file private/release.env -f "$compose" up -d --no-build --no-deps --pull never api </dev/null
```

等待进程就绪，再查回环 `/api/canvas/site`、实际镜像、卷可写和 `status.sh`。首次连接拒绝时先检查启动状态，持续异常按下方措施回退，不重复重建。前后端联发时先验证 API 再切 Web。

## 切换 Web（远端 Bash）

从 `/opt/infinite-canvas` 开始。先核实新入口引用的 JS、CSS 均存在，`config.js` 变化必须符合本次发布意图。保留旧入口仍需的带摘要资源，避免已打开的页面懒加载失败。下例从上一版原始包获取清单。若原始包缺失，改用旧入口的实际依赖清单。

```bash
test "$(readlink web/current)" = "releases/$old_web"
new="web/releases/$rev"
mkdir "$new"
tar -xzf "releases/$rev/web.tar.gz" -C "$new"
test -s "$new/index.html"
cmp web/current/config.js "$new/config.js"
sha256sum "$new/index.html" "$new/config.js"
# 仅沿用上一版原始包中的脚本和样式，避免逐次累积历史文件。
tar -tzf "releases/$old_web/web.tar.gz" | while IFS= read -r file; do
  [[ "$file" =~ ^assets/[a-zA-Z0-9._-]+\.(js|css)$ ]] || continue
  if [[ ! -e "$new/$file" ]]; then cp -p "web/current/$file" "$new/$file"; fi
done
```

比对本机入口摘要，检查 Caddy 对文件的读取权限，再在同一文件系统原子替换软链接。

```bash
test "$(readlink web/current)" = "releases/$old_web"
ln -s "releases/$rev" "web/current.next-$rev"
mv -Tf "web/current.next-$rev" web/current
```

复跑 `status.sh`，使用 `curl -fsS --compressed` 从 `https://canvas.wayvia.dev` 读取实际变更路由，确认 HTML 引用新入口，核对关键资源 SHA-256 与本机一致。验证 API 与配置缓存策略，缺失静态资源应返回 404。保留旧目录和镜像，清理本次本机临时文件。只更新 Web 不应改变 API、Caddy 或 PostgreSQL 的启动时间。

## 回退

先确认现场仍是本次发布，防止覆盖其他会话刚切换的版本。按受影响组件操作，若已接收新任务先检查租约和数据兼容性。

- **Web** 在 `web/` 下执行 `test -s "releases/$old_web/index.html"`，核对通过后执行 `ln -s "releases/$old_web" "current.rollback-$rev" && mv -Tf "current.rollback-$rev" current`。
- **API** 在 `/opt/infinite-canvas` 核对旧镜像、旧 Compose、`private/release.env.before-$rev` 和数据库兼容性。确认备份与现有配置仅版本不同，再用 `cp -p` 复制到同目录新文件并 `mv -T` 原子还原 `private/release.env`。清除 shell 中的 `CANVAS_RELEASE` 覆盖，使用 `releases/$old_api/api/deploy/wayvia/compose.yaml` 和还原后的环境文件，仅执行上述 `up ... api`。回滚到不支持暂存的版本前先处理待归档任务。
- **数据库** 不随应用自动回退。需要恢复时先在隔离副本验证新写入影响并单独取得恢复授权。最后再次核实线上版本、任务、健康状态及原有维护开关。
