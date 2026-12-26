---
docType: reference
owner: warm-registry
stability: iterating
lastVerified: 2026-12-26
---

# warm-registry-base：基础镜像层预暖

> 本篇只描述 [`.github/workflows/warm-registry-base.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/warm-registry-base.yml)：何时需要它、它在生产服务器上做什么、为什么只推占位 tag、以及输入与安全边界。常规镜像构建见 [Release 发布流水线](./release.md)，服务器部署见 [Deploy 部署流水线](./deploy.md) 与 [服务器部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)，镜像分层与推送重试的整体背景见 [CI/CD 与容器构建](/content/monorepo/ci-cd)。

## 定位与边界

- **解决什么问题**：`release.yml` 的 `images` job 在 GitHub hosted runner 上构建镜像后跨境推送到腾讯云 TCR。升级 `apps/server/Dockerfile` 的 `FROM` 时，新基础镜像会带来较大的新 base layer，跨境上传可能超过单次 15 分钟推送超时。本 workflow 改在生产服务器（到 Docker Hub 与 CCR 更近）上拉取基础镜像，再 retag / push 到 `backend` 仓库，把基础层 blob 预置进 CCR。
- **做了什么**：手动 `workflow_dispatch` workflow；其 `warm` job 通过 `appleboy/ssh-action` 登录生产服务器执行 `docker pull` → `docker login` → `docker tag` → `docker push` → `docker image inspect`。
- **不做什么**：不构建应用镜像，不修改 `apps/server/Dockerfile`，不部署容器，不创建 Release / tag，不清理 TCR 或 Docker 数据；它不替代 `release.yml`，日常应用发版**不需要**运行。
- **固定目标仓库**：目标镜像写死为 `ccr.ccs.tencentyun.com/tron1997/backend:<target_tag>`。因此它只预暖后续 `backend` 镜像会复用的基础层；改 `deploy/nginx/Dockerfile` 或其它镜像仓库的 `FROM` 不会因此被预暖，需要走各自的构建/推送路径。

## 触发、权限与并发

| 项目                | 值                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 触发                | 仅 `workflow_dispatch`；不随 push、PR、tag 或 schedule 自动运行                                                                                                                      |
| 输入 `source_image` | 字符串，必填，默认 `node:24.24.0-bookworm-slim`；要预暖的基础镜像                                                                                                                    |
| 输入 `target_tag`   | 字符串，必填，默认 `base-node-24.24.0`；`backend` 仓库里的占位 tag，**必须以 `base-` 开头**进入专用预暖命名空间                                                                      |
| 权限                | `permissions: contents: read`，不读写 GitHub 内容                                                                                                                                    |
| 并发                | `concurrency.group: warm-registry-base`，`cancel-in-progress: false`：不取消在途；同组只保留一个 running 与一个 pending，新来的 pending 会取消旧的 pending，连续触发不保证每次都执行 |
| job                 | `warm`，`ubuntu-latest`，`timeout-minutes: 20`；单步 ssh `command_timeout: 15m`                                                                                                      |
| 环境                | 未声明 GitHub `environment:`，没有审批 / 保护规则；使用仓库级 secrets                                                                                                                |

| 名称                                                                 | 用途                                         |
| -------------------------------------------------------------------- | -------------------------------------------- |
| `PROD_SERVER_HOST` / `PROD_SERVER_USERNAME` / `PROD_SERVER_PASSWORD` | `appleboy/ssh-action` 登录生产服务器执行脚本 |
| `TCR_USERNAME` / `TCR_PASSWORD`                                      | 在服务器上登录 CCR 并推送占位 tag            |

本 workflow 不读取 `ENV_KEYS`，不解密任何应用 env，也不触碰应用容器或 `.env`。

## 流程图

```mermaid
flowchart TD
  M["手动 workflow_dispatch<br/>source_image 与 target_tag"] --> W["warm job<br/>ubuntu-latest / 20m"]
  W --> A["ssh-action 登录生产服务器"]
  A --> V{"输入校验：source_image 白名单<br/>target_tag 必须 base- 命名空间<br/>且 TCR 凭据非空"}
  V -- "不通过" --> X["报错退出，未执行 docker 写操作"]
  V -- "通过" --> P["docker pull source_image"]
  P --> L["docker login CCR<br/>密码经 stdin"]
  L --> T["docker tag 为 backend:target_tag"]
  T --> U["docker push backend:target_tag"]
  U --> I["docker image inspect<br/>输出源与目标的摘要"]
```

## 服务器上执行的逻辑

1. 通过 `ssh-action` 的 `envs` 把 `SOURCE_IMAGE`、`TARGET_TAG`、`TCR_USERNAME`、`TCR_PASSWORD` 传入远端脚本；脚本 `set -euo pipefail`。
2. 输入校验（workflow_dispatch 输入不可信）：
   - `source_image` 必须匹配 `^[A-Za-z0-9._:/@-]+$`，且不能以 `-` 开头（防止被 docker 当作选项）。
   - `target_tag` 若形如 `v<数字>.<数字>.<数字>`、`latest` 或 `stable`，直接拒绝；随后要求以 `base-` 开头且后接字母或数字；其余字符只允许 `[A-Za-z0-9._-]`。这样占位 tag 只能落在 `base-` 专用命名空间，不会覆盖发布 / 回滚 tag 或共享别名。
   - `TCR_USERNAME`、`TCR_PASSWORD` 必须非空。
   - 任一不满足立即退出，不做任何 docker 写操作。
3. 固定 `REGISTRY=ccr.ccs.tencentyun.com`、`NAMESPACE=tron1997`、`IMAGE=backend`，得到 `TARGET_IMAGE=ccr.ccs.tencentyun.com/tron1997/backend:<target_tag>`。
4. `docker pull "$SOURCE_IMAGE"`；`printf '%s\n' "$TCR_PASSWORD" | docker login "$REGISTRY" -u "$TCR_USERNAME" --password-stdin`（口令只经 stdin，不进 argv / 日志）；`docker tag "$SOURCE_IMAGE" "$TARGET_IMAGE"`；`docker push "$TARGET_IMAGE"`。
5. `docker image inspect` 打印源与目标镜像的 Id、RepoDigests、Size，作为执行证据；**刻意不 `docker logout`**，服务器上的部署步骤 `docker compose pull` 依赖本机保存的 CCR 登录态。

运行日志里可以核对 `==> docker pull …`、`==> docker login …`、`==> docker tag …`、`==> docker push …` 与 `==> image summary` 各段是否成功。

## 用法与时机

1. 修改 `apps/server/Dockerfile` 的 `FROM`（或该基础镜像内的层）为新的基础镜像后，先确认新镜像与 `source_image` 一致。
2. Actions → **Warm registry base image** → Run workflow：`source_image` 填新的基础镜像（建议用精确版本 tag，或 `repo@sha256:…` 固定 digest）；`target_tag` 必须以 `base-` 开头，如 `base-<镜像名>-<版本>`；脚本会拒绝 `vX.Y.Z`、`latest`、`stable` 与非 `base-` 命名空间。
3. 等该 workflow 成功；日志末尾的 image summary 会显示目标镜像的 RepoDigest / Size。
4. 再正常发版（push 发布 tag）。`images` job 的 `docker push backend:vX.Y.Z` 对已存在于 `backend` 仓库的基础层会命中 `Layer already exists`，只上传应用层、依赖变化层与 manifest / config 等小对象，从而绕开跨境传大层超时。
5. 基础镜像再升级时，用新的 `target_tag` 重跑一次；占位 tag 本身不参与部署，也不会被 `deploy.yml` 自动使用。

## 关键不变量与安全边界

- **预暖只对相同层 digest 生效**：它把 `source_image` 的层原样推进 `backend` 仓库；只有当紧随其后的 `backend` 构建 FROM 的层 digest 与之完全一致（同一镜像 / 平台）时才能命中。若 `Dockerfile` 换了别的基础镜像，需重新按新镜像预暖。
- **只推 `backend` 仓库**：目标仓库写死为 `backend`；即使 `source_image` 是任意镜像，也只是把它 retag 成 `backend:<target_tag>`。它不会预暖 `nginx`、`frontend` 等仓库的基础层。
- **占位 tag 的命名空间由脚本强制**：`target_tag` 必须以 `base-` 开头（后接字母或数字），并显式拒绝 `v<数字>.<数字>.<数字>`、`latest`、`stable`；因此不能借此覆盖 `backend:vX.Y.Z` 发布 / 回滚镜像或共享别名。它仍会在 `backend` 仓库创建或覆盖 `base-*` 占位 tag，运行前仍应人工确认该占位名不与团队约定冲突。
- **不固定源镜像内容**：`source_image` 只做字符集与 `-` 前缀校验，可以是任意镜像引用（包括其它仓库或本 registry 的镜像），workflow 不验证来源、签名或与 `apps/server/Dockerfile` 的对应关系。直接 `docker pull` 输入的引用；用可变的 `latest` / 模糊 tag 可能拉到与预期不同的内容。优先使用版本 tag 或 digest 引用；把实际拉到的 RepoDigest 记入变更记录，便于与后续 `backend` 镜像的层比对。只有具备 Actions 写权限的可信操作者才应触发。
- **在服务器执行 docker 写操作**：使用生产服务器上的 Docker daemon 与网络；脚本只做 pull / tag / push / inspect，不 `docker compose down`、不删除镜像或卷、不改应用容器。登录态刻意保留，因此每次运行后服务器上仍保存 CCR 凭据（与部署流程共用）。
- **输入不可信的处理**：白名单正则与禁止 `-` 开头只用于防止参数注入与错误引用；它不保证镜像存在、可拉取或安全。执行者应具备 Actions 写权限并自行确认镜像来源可信。
- **TCR 侧的资源影响**：每次预暖都会在 `backend` 仓库新建或覆盖一个占位 tag，占用仓库 tag 与版本数；TCR 个人版的版本上限与生命周期策略见 [CI/CD 与容器构建](/content/monorepo/ci-cd) 的镜像仓库清理一节。不要在生命周期策略里误删仍被后续 release 复用的基础层别名（如 `nginx:brotli` 是前端镜像的基础）。

## 失败排查与重跑

| 现象                                           | 可能原因                                                                                                                            | 处置                                                                                                                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 输入校验失败                                   | `source_image` 含空格或非法字符，或以 `-` 开头；`target_tag` 不是 `base-` 开头、是 `vX.Y.Z` / `latest` / `stable`，或含 `/`、`:` 等 | 按错误提示改为仓库名加 tag（如 `node:24.24.0-bookworm-slim`）与 `base-<名称>` 占位 tag；不要传带空格的组合                                                                        |
| 缺少 TCR 凭据                                  | 仓库 secrets `TCR_USERNAME` / `TCR_PASSWORD` 未配置                                                                                 | 由仓库管理员补齐 secrets；不要通过日志或 commit 传递口令                                                                                                                          |
| `docker pull` 失败                             | 服务器到 Docker Hub 的网络问题、镜像名或架构不对、镜像不存在                                                                        | 在服务器上手动 `docker pull` 核对；确认是 linux/amd64 平台；换精确版本或国内镜像源后重跑                                                                                          |
| `docker login` 失败                            | TCR 凭据错误或权限不足                                                                                                              | 检查 secrets 与 TCR 命名空间权限；重跑                                                                                                                                            |
| `docker push` 超时或失败                       | 服务器到 CCR 的网络问题、磁盘满、tag 非法、镜像层过大                                                                               | ssh 步骤 `command_timeout: 15m` 或 job 20 分钟超时都可能导致失败；看日志定位；排除网络与磁盘后重跑；可改用 digest 引用                                                            |
| 预暖成功但 release push 仍慢                   | 预暖的层与 `backend` 构建实际 FROM 的层 digest 不一致；慢在变化的大层（例如依赖桶整体变化）                                         | 核对 `apps/server/Dockerfile` 的 FROM 与 `source_image`、平台与实际 digest；看 release run summary 的 bake / push 耗时与 `docker-build-*` 构建记录，区分是 base 层还是应用/依赖层 |
| 某发布 tag 被基础镜像覆盖，`deploy` 拉到后崩溃 | 仅可能来自绕过本 workflow 校验的手工 `docker push` 等外部操作；本 workflow 的 `target_tag` 已强制 `base-` 命名空间                  | 不要继续用该 tag；重新用正确镜像发版并重推该 tag，或回滚到另一个完整发布 tag；排查 registry 写权限与操作记录                                                                      |

**重跑**：该 workflow 是手动触发、幂等的覆盖操作：用相同输入再次运行即可（同一 `target_tag` 会被重新 push）。它没有自动重试，也没有失败后的自动回滚；失败时只完成了一部分层推送也没关系，重跑会继续推送。需要换占位名时，先用新 `target_tag` 成功预暖，再正常发版验证。

## 源码与配置

- workflow：[`.github/workflows/warm-registry-base.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/warm-registry-base.yml)
- 后端镜像基础与上下文：[`apps/server/Dockerfile`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/Dockerfile)、[`docker-bake.hcl`](https://github.com/walnut-admin/walnut-admin/blob/main/docker-bake.hcl)
- 使用方与推送重试：[`.github/workflows/release.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/release.yml) 的 `images` job（`Stage backend runtime`、`Push backend + frontend images (timeout + retry)`）
- 部署与回滚：[`.github/workflows/deploy.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/deploy.yml)、[Deploy 部署流水线](./deploy.md)
- 相关文档：[服务器部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)、[Release 发布流水线](./release.md)、[CI/CD 与容器构建](/content/monorepo/ci-cd)、[CI 流程总览](/content/infrastructure/ci/)
