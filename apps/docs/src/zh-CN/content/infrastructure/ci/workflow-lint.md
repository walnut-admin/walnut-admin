---
docType: reference
owner: monorepo
---

# workflow-lint.yml：workflow 与 shell 块校验

> **读这一页能回答**：为什么校验 workflow 要单独一个 workflow；哪些变更会唤起它；actionlint 与 `lint:workflows-shell` 各查什么、不查什么；CI 固定的 actionlint 版本与校验和；本机跳过与 CI 判红的口径；红灯怎么定位。
> **权威边界**：触发、权限与 job 步骤以 [`.github/workflows/workflow-lint.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/workflow-lint.yml) 为准；actionlint 包装与 shell 块实现分别在 `tooling/scripts/src/ci/lint-workflows.ts`、`tooling/scripts/src/ci/check-workflow-shell.ts`。总览见 [CI 流程总览](/content/infrastructure/ci/)。

## 定位与边界

`workflow-lint.yml` 只做一件事：**校验 workflow 文件本身**。它包含 actionlint 与 shell 块语法检查两类互补检查，不执行 workflow 里的命令、不跑测试、不构建产物、不消费 secrets。

单独成文件的原因是：非法 workflow 自己不会运行。GitHub 判为 `Invalid workflow file` 后启动即失败、0 个 job，Actions 列表里只留下一个看起来像跑失败的红叉；若校验逻辑与被校验文件写在同一份 workflow 里，文件一坏就没人能报告它。因此校验必须由**另一个** workflow 承担；它也就不能被写进被校验的 `ci.yml` 里。

边界如下：

- **actionlint** 负责 workflow 的 YAML 结构、表达式与上下文可用性、runner / services 等 schema 检查；本仓的 `.github/actionlint.yaml` 只对 `ci.yml` 的 services `command` 键做一条窄豁免。
- **`lint:workflows-shell`** 负责把 `.github/workflows` 下每个 `run:` 与 `script:` 字符串抽出来，逐块交给 `bash -n` 只做语法解析，不执行脚本。
- `lint:workflows-shell` **不**扫 `.github/actions/**` 的 `run`（文件清单只列 `.github/workflows`）；它也不负责测试 workflow 的运行结果。本地其它门禁见 [ci.yml](/content/infrastructure/ci/ci) 与 `ci:local`。

## 触发、权限与并发

| 项                  | 行为                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `pull_request`      | 仅当变更命中 workflow 的 `paths` 列表时触发：`.github/**`、校验器调用链与依赖清单，见下。                  |
| `push`              | 仅当推到 `main` 且变更命中同一组 `paths` 时触发。                                                          |
| `workflow_dispatch` | 在 Actions 页手动触发，用于按需复验。                                                                      |
| 权限                | workflow 顶层 `contents: read`，没有 job 级覆盖；不申请写权限。                                            |
| 密钥                | 不引用任何 secrets，无 job / step 级 env。                                                                 |
| 并发                | 未声明 `concurrency`：由 GitHub 默认调度，同 ref 的多个 run 可以并存；job 都是只读校验，不写共享运行状态。 |

触发面覆盖 workflow 自身与校验器的实际调用链：

- **workflow 与 action 配置**：`.github/**`。
- **校验器实现、测试、入口与共享辅助**：`tooling/scripts/src/ci/lint-workflows.ts`、`tooling/scripts/src/ci/check-workflow-shell.ts`、`tooling/scripts/src/ci/__tests__/check-workflow-shell.test.ts`、`tooling/scripts/src/lib/**`、`tooling/scripts/src/run/**`、`tooling/scripts/bin/**`、`tooling/scripts/package.json`。
- **依赖与 pnpm 版本来源**：`package.json`、`pnpm-lock.yaml`（corepack 从根 `package.json` 的 `packageManager` 取 pnpm 版本）。

业务代码、纯文档及其它脚本的变更不触发这个 workflow；要按需复验用 `workflow_dispatch`。

## 流程图

```mermaid
flowchart TB
  T1["pull_request：命中 paths"] --> J
  T2["push main：命中同一组 paths"] --> J
  T3["workflow_dispatch"] --> J

  subgraph J["job actionlint：ubuntu-latest，超时 10 分钟"]
    direction TB
    C["actions/checkout@v7"] --> D["下载固定 v1.7.12 linux-amd64 tar.gz"]
    D --> V["SHA-256 校验：sha256sum -c"]
    V --> X["解压 ./actionlint 并以 --version 自检"]
    X --> A["./actionlint -color：YAML、表达式与 schema 校验"]
    A --> CE["corepack enable：按 packageManager 生成 pnpm shim"]
    CE --> N["actions/setup-node@v7：Node 24.24.0 与 pnpm store 缓存"]
    N --> I["pnpm install --frozen-lockfile"]
    I --> S["pnpm walnut lint:workflows-shell：逐块 bash -n"]
    S --> OK["输出 notice，job 结束"]
  end
```

## job：actionlint

job id 与显示名都是 `actionlint`，`runs-on: ubuntu-latest`，`timeout-minutes: 10`；没有 `needs`、没有 job 级 `if`、没有 services、没有矩阵。步骤按源文件顺序如下：

1. **checkout**：`actions/checkout@v7`，默认浅克隆，足以读取当前被校验的 workflow 与本地 action。
2. **下载固定版本并校验**：step 名 `Download actionlint (pinned + checksum)`，用 bash 下载官方 release 资产 `actionlint_1.7.12_linux_amd64.tar.gz`（版本写为 `version=1.7.12`，URL 指向 `v1.7.12` tag，curl 带重试）；随后用 `sha256sum -c -` 核对仓内固定的 SHA-256 `8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8`，通过后 `tar -xzf` 解出 `./actionlint` 并跑 `./actionlint --version` 自检。升级时同时改 `version` 与官方 checksums 文件里的摘要。
3. **运行 actionlint**：`./actionlint -color`。它读取 `.github/workflows/*.yml` 与本地 composite action（workflow 注释口径）。`.github/actionlint.yaml` 只为 `ci.yml` 忽略 `unexpected key "command" for "services" section`：GitHub 已支持 service 的 `command`，而该版本 actionlint 的 schema 还没跟上。该豁免是窄的，不要扩大成全局放宽；actionlint 原生支持该键后可删掉这段。
4. **启用 corepack（必须先于 setup-node）**：`corepack enable`。`actions/setup-node@v7` 的 `cache: pnpm` 会在 setup-node 自己的步骤里解析 pnpm，而 setup-node 不安装包管理器；这里先用 runner 预装、自带 corepack 的 Node 执行 `corepack enable`，按根 `package.json` 的 `packageManager` 生成 pnpm shim，下一步 setup-node 才能启用 pnpm store 缓存。其它需要 pnpm 的 workflow 用 `pnpm/action-setup@v6` 做同一件事，也先于 setup-node；不要调换顺序。
5. **安装 Node**：`actions/setup-node@v7`，固定 Node 24.24.0，`cache: pnpm`。Node 24.24.0 与 `.nvmrc`、`apps/server/Dockerfile` 及所有 workflow 的 setup-node 一致，由 `@walnut/scripts` 的 `node-version-policy.test.ts` 机械锁步。
6. **shell 块语法**：先 `pnpm install --frozen-lockfile`，再 `pnpm walnut lint:workflows-shell`。安装与检查合在同一个 step：没装依赖时 `yaml` 解析器与命令入口不可用。
7. **note**：输出一条 notice，说明 YAML 交给 actionlint、shell 交给 `lint:workflows-shell`。

## 校验判据分工

### actionlint：入口与四态

- CI 侧是权威闸门：`workflow-lint.yml` 下载固定 v1.7.12 资产并通过 SHA-256 校验后，直接跑 `./actionlint -color`，不经过 `pnpm walnut lint:workflows` 包装。
- 本地与 pre-push 用 `pnpm walnut lint:workflows`（`tooling/scripts/src/ci/lint-workflows.ts`）：先探测 `actionlint --version`，探测不到就抛 `SkippedError`（退出码 3，**不是 0**，提示「workflow 未验证」）；探测成功则 `actionlint -color` 并把退出码非零映射为 `ViolationError`（退出码 1）。
- 同一入口也在发版电池里；`ci:local` 的 `actionlint` 步骤调用 `pnpm walnut lint:workflows`。`gate-wiring.test.ts` 对 CI 侧记了一条显式豁免：CI 由 `workflow-lint.yml` 直接跑二进制，触发面存在但入口形态不同。
- **本地 SKIP 不等于通过**：`pnpm walnut lint:workflows` 退出码 3 只说明本机没装 actionlint；权威结论仍看 CI 的 `workflow-lint.yml`。本地包装仍用本机 PATH 上的 actionlint，版本可能与 CI 固定的 1.7.12 不同；装 shellcheck 可避免本机少掉 SC* 检查（CI 的 ubuntu runner 预装 shellcheck），复现时尽量使用同版 actionlint，以 CI 日志为准。

### lint:workflows-shell：逐块 bash -n

实现位于 `tooling/scripts/src/ci/check-workflow-shell.ts`，流程是：

1. 列出 `.github/workflows` 下按名称排序的 `.yml` / `.yaml` 文件；没有文件抛 `PreconditionError`（退出码 2）。
2. 用 `yaml` 解析每个文件，递归遍历节点；收集键名为 `run` 与 `script` 的字符串（包括 `with.script` 这类形态），用「文件 · 步骤名或键路径」标记出处。
3. 把 GitHub 表达式替换成占位符 `__GH_EXPR__`：不这么做，包含 secrets / matrix 的 workflow 会被 bash 误报 `bad substitution`；那是表达式语法，不属于 shell 语法检查。
4. 写临时文件，逐个执行 `bash -n`（只解析、不执行）；收集 stderr。有失败就抛 `ViolationError` 并列出每段的出处与 bash 报错；全部通过才输出通过信息。
5. 找 bash 的顺序：优先 `BASH_PATH`，Windows 再试 Git 的常见安装路径，其余平台试 `/bin/bash`、`/usr/bin/bash`、`/usr/local/bin/bash`；一个都找不到抛 `SkippedError`（退出码 3）。

四态契约：**0 通过 / 1 查出违规 / 2 前置条件未满足 / 3 环境缺失、这一步没跑**。CI 的 ubuntu runner 自带 `/bin/bash`，所以 CI 里这一步一定真跑；Windows 本机没有 bash 时要设 `BASH_PATH` 才验证，否则是退出码 3 的 SKIP。该入口在 prepush 的 `workflows-shell` 段与发版电池里；`ci:local` 只含 actionlint 一步，不含 shell 块检查。

## 关键不变量与安全边界

- **校验必须能与被校验文件解耦**：`workflow-lint.yml` 独立于 `ci.yml` 等业务 workflow；改坏其他 workflow 时它仍可由 `.github/**` 变更触发并报告。不要为了省一个 job 把它并回被校验文件。
- **触发面覆盖校验器自身**：`paths` 包含 `.github/**`、校验器实现 / 测试 / 入口 / 共享辅助、依赖清单与根 `package.json` / `pnpm-lock.yaml`，改校验器或依赖也会重新校验；业务代码与纯文档不会触发。
- **固定版本与校验和**：actionlint 从固定 release tag `v1.7.12` 下载 linux-amd64 资产，并用仓内固定 SHA-256 通过 `sha256sum -c` 后才解压执行；不下载 `main` 分支安装脚本。升级需同时更新版本、资产 URL 与官方 checksums 摘要；本地包装版本不同以 CI 固定版本为准。
- **Node 版本锁步**：Node 24.24.0 是 `.nvmrc`、`apps/server/Dockerfile` 与所有 workflow 的唯一版本，由 `node-version-policy.test.ts` 检查；不要只改某一条 workflow。
- **权限最小化**：只有 `contents: read`，不消费 secrets、不上传产物、不写 PR、不推镜像；即使校验脚本读到 PR 里的 YAML，也没有写权限。
- **窄豁免**：`.github/actionlint.yaml` 的 ignore 只针对 `ci.yml` 的 service `command` 误报；新增豁免要写清理由与范围，不能用配置关闭整类检查。
- **表达式不是 shell 语法**：`lint:workflows-shell` 的替换只影响 `bash -n` 的语法判断，不放行脚本执行；错误定位仍回到源文件的 step。
- **两边互补而非重复**：actionlint 查 workflow 表达式 / 上下文 / schema；`bash -n` 查字符串里的 shell 语法。任一缺失都会留下盲区。

## 失败排查与重跑

| 现象                                                   | 优先排查                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| workflow 不出现 / 列表显示 `Invalid workflow file`     | 若 `workflow-lint.yml` 自身非法就无法运行；看 GitHub 给出的文件与行号。本地装 actionlint 后跑 `./actionlint -color` 或 `pnpm walnut lint:workflows` 复现。                                                                                                                                         |
| `actionlint` 诊断表达式或上下文错误                    | 按 `file:line:column` 定位；重点看 `if` 里用了不允许的上下文、表达式拼写、runner / services schema。修 workflow，不要靠放宽配置绕过。                                                                                                                                                              |
| 只剩 `unexpected key "command" for "services" section` | 确认 `.github/actionlint.yaml` 仍存在且路径匹配 `ci.yml`；该条是已知 schema 误报的窄豁免，不要删成全局忽略。                                                                                                                                                                                       |
| 本地 actionlint 通过、CI 失败                          | CI 固定使用 actionlint 1.7.12；本地版本可能不同，且本地没装 shellcheck 时可能少掉 SC* 检查。装 shellcheck 并尽量用同版 actionlint 复现，以 CI 日志为准。                                                                                                                                           |
| `Download actionlint (pinned + checksum)` 失败         | 到 `github.com` release 资产的网络问题，或下载资产的摘要与仓内固定 SHA-256 不一致（升级时只改了部分版本 / URL / 摘要）。核对 `version`、资产 URL、官方 checksums 与仓内摘要后重跑。                                                                                                                |
| `lint:workflows-shell` 失败                            | 错误会给出文件、步骤名与 `run` / `script` 出处及 bash stderr；检查引号嵌套、heredoc 缩进、未闭合的 `if` / `fi`。表达式已被占位符替换，不要把它当作表达式错误。                                                                                                                                     |
| 本地 `lint:workflows-shell` 退出码 3                   | 本机没找到 bash；安装 Git Bash 或设 `BASH_PATH` 后重跑。退出码 3 是「未验证」，不是通过。                                                                                                                                                                                                          |
| 本地 `lint:workflows` 退出码 3                         | 本机没装 actionlint；按 `https://github.com/rhysd/actionlint#download` 安装（Windows 可用 scoop，macOS 可用 brew，Linux 用官方 release 资产）后重跑；CI 固定 1.7.12。                                                                                                                              |
| 改了业务代码 / 纯文档但 workflow-lint 没跑             | 预期行为：`paths` 只覆盖 workflow、校验器调用链与依赖清单；需要按需复验时用 `workflow_dispatch`。                                                                                                                                                                                                  |
| 改了校验器脚本 / 测试却不触发                          | 先确认改动路径在触发面内（`tooling/scripts/src/ci/lint-workflows.ts`、`check-workflow-shell.ts` 及其测试、`tooling/scripts/src/lib/**`、`src/run/**`、`bin/**`、`tooling/scripts/package.json`）；这些路径都已是 `paths` 的一部分，若仍未触发，用 `workflow_dispatch` 核对分支上的 workflow 版本。 |
| 需要重跑                                               | Actions 里对失败 job 点 Re-run，或在分支 ref 上使用 `workflow_dispatch`。workflow 内容修改后推新提交会触发新 run；以最新 run 的日志为准。                                                                                                                                                          |

## 证据与源码

- [`.github/workflows/workflow-lint.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/workflow-lint.yml) — 触发路径、权限、job 步骤、固定 actionlint 版本与 SHA-256。
- [`.github/actionlint.yaml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/actionlint.yaml) — 窄豁免配置。
- [`tooling/scripts/src/ci/lint-workflows.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/lint-workflows.ts) — `lint:workflows` 的探测、透传与四态。
- [`tooling/scripts/src/ci/check-workflow-shell.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/check-workflow-shell.ts) — shell 块抽取、表达式占位、`bash -n` 与失败定位。
- [`tooling/scripts/src/ci/__tests__/check-workflow-shell.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/check-workflow-shell.test.ts) — shell 块抽取与判据用例。
- [`tooling/scripts/src/ci/__tests__/node-version-policy.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/node-version-policy.test.ts) — Node 24.24.0 的三方锁步断言。
- [`.nvmrc`](https://github.com/walnut-admin/walnut-admin/blob/main/.nvmrc) 与 [`apps/server/Dockerfile`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/Dockerfile) — Node 版本的其它声明面。
- [`tooling/scripts/src/ci/prepush.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/prepush.ts) — `workflows` 与 `workflows-shell` 的 pre-push 触发面。
- [`tooling/scripts/src/ci/local-ci.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/local-ci.ts) — `ci:local` 的 actionlint 步骤。
- [`tooling/release/src/release/steps.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/release/src/release/steps.ts) — 发版电池中的 workflow 校验段。
- [`tooling/scripts/src/ci/__tests__/gate-wiring.test.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/ci/__tests__/gate-wiring.test.ts) — CI 触发面豁免表的理由与防腐化断言。

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [ci.yml](/content/infrastructure/ci/ci) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd) ｜ [环境管理](/content/monorepo/env-management) ｜ [发布 & 发版指南](/content/monorepo/release)
