---
docType: reference
owner: monorepo
---

# DB Export 工作流

> **读这一页能回答**：线上参考数据怎么导回仓库；`workflow_dispatch` 的两个输入如何校验；导出在哪个容器、用哪份 env 执行；产物能保留多久；哪些数据会真的被导出；密钥与真实数据边界在哪。
> **权威边界**：workflow 事实以 [`.github/workflows/db-export.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/db-export.yml) 为准；导出 / 脱敏 / 裁剪实现见 [`export-pg.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/export-pg.ts)、[`anonymize.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/anonymize.ts) 与 [`policy.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/policy.ts)。部署侧的参考数据收敛语义见 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md) 的「参考数据注入」。

## 定位与边界

`DB Export` 是**手动触发**的线上参考数据回灌通道。线上后台改过 `sys_role` / `sys_menu` / `sys_locale` / `sys_dict_*` 等仓内真源表后，把库里的现状导出来，再由开发者在本地跑 `db:seed:reshape` 拍平成 `apps/server/db/seed/` 的行形态，review diff 后提交 PR。否则下次部署的 seed 收敛会把线上改动覆盖掉（收敛语义见 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md) 与 [数据库与初始化数据](/content/backend/postgresql)）。

它是“参考数据回灌工具”，不是备份 / 迁移 / 全库 dump，也不随 push、PR 或发版自动运行。导出面有明确边界：

- 只导出**仓内 seed 目录列得出的非 junction 集合**（`export-pg.ts` 的 `REVERSE_MAPPERS` 注册表）；junction 关系内嵌到父集合（`sys_user.roles`、`sys_role.menus`），不单独出文件。
- 以及 `shared_area` 只有传入 `--areas` 才另存；workflow **不传** `--areas`。
- 即使 `anonymize=false`，仍会套用与仓内一致的 seed 裁剪策略：`sys_user` 只保留 `admin` / `visitor`，头像置空。它不是“整库原样”。

产物是 **workflow artifact**，保留 **7 天**，绝不挂 GitHub Release：未脱敏时它包含真实生产数据，脱敏也是有损的，二者都不是发行物。

## 触发与输入

只有 `workflow_dispatch`，两个输入：

| 输入        | 类型    | 默认   | 行为                                                                                                                     |
| ----------- | ------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `anonymize` | boolean | `true` | 为 `true` 时容器内 CLI 追加 `--anonymize`；为 `false` 时不追加，并在 runner 侧打 `::warning::` 注解、写入 step summary。 |
| `only`      | string  | 空     | 逗号分隔的集合名（如 `sys_menu,sys_role`）；空 = 仓内 seed 目录的全部可导出集合。                                        |

`only` 在 **Package export tooling** 一步经 env 接收并校验：用 `case` 对整串做 `[A-Za-z0-9_,]` 白名单检查，空格、引号、换行等一律在该步失败，后续 SSH 步骤不执行。校验通过后，该步才把 `only` 写入 step output；Summary 只读取这个校验输出并再次检查字符集，不直接回显 `inputs.only`。Export 步仍经 SSH action 的 `envs` 接收同一 workflow_dispatch 输入并作为 CLI 的 `--only` 参数，不拼进 shell 脚本。未知集合名会被 `export-pg.ts` 过滤掉；若过滤后为空，CLI 以退出码 2 报“没有可导出的集合”。只写 junction 表名同样不会产生导出。

## 权限、并发与凭据

- `permissions: contents: read`，不申请写仓库 / 写 Release / 写包权限。
- `concurrency`：固定 group `db-export`，`cancel-in-progress: false`：不取消在途；同组只保留一个 running 与一个 pending，新来的 pending 会取消旧的 pending，连续手动触发不保证每次都执行。
- 使用仓库 Secret `PROD_SERVER_HOST`、`PROD_SERVER_USERNAME`、`PROD_SERVER_PASSWORD` 连接生产服务器；workflow 依赖这些 Secret，没有声明受保护 `environment` 门禁。
- 生产数据库连接不来自 GitHub Secret：服务器上的 backend 容器内已经挂载 `/app/env-local/.env.production`，CLI 用 `--env-file` 指向它；workflow 不上传、不打印、不生成任何 env 文件。
- 真实数据 artifact 的可见范围与仓库 Actions 权限一致；仓库成员可在保留期内下载。

## 流程图

```mermaid
flowchart TB
  T["workflow_dispatch：anonymize、only"] --> V["Package export tooling：整串校验 only → 打包 bin、src、seed-ref → 写校验输出"]
  V --> S["Prepare：SSH 清宿主旧 export-files、seed-tooling、out 与容器旧目录 → scp 工具包"]
  S --> W{"anonymize 是否为 false"}
  W -->|是| WARN["runner 打 warning 注解并写 step summary"]
  W -->|否| EXP
  WARN --> EXP["Export：解包 → 按 compose 找 backend → docker cp 到 /app/seed-tooling → EXIT trap 兜底清容器临时目录"]
  EXP --> RUN["backend 容器内执行 db-export-pg.ts，读取 /app/env-local/.env.production"]
  RUN -->|anonymize 为 true| ANON["CLI 追加 --anonymize"]
  RUN -->|anonymize 为 false| RAW["不脱敏；仍套 seed 裁剪；远端打印 WARN"]
  ANON --> OUT["docker cp /app/db-export 到服务器 out；容器内临时目录由 trap 与 Cleanup 清理"]
  RAW --> OUT
  OUT --> DL["runner scp 取回 db-export/out，不在该步删除服务器 out"]
  DL --> ART["上传 artifact db-export-run_id，保留 7 天，不挂 Release"]
  ART --> CLEAN["Cleanup server export data（always）：清宿主 out、seed-tooling、export-files 与容器内目录"]
  CLEAN --> SUM["Summary（always）：展示校验后的 only、脱敏开关、产物与清理状态"]
```

## 作业逐步逻辑

### 1. 打包导出工具链

`actions/checkout` 拉取仓库后，在 runner 上用 `case` 做 `only` 的整串白名单校验，再把 `tooling/scripts/bin`、`tooling/scripts/src` 与 `apps/server/db/seed` 复制进临时目录 `export-files/seed-tooling/`，写入 `{"type":"module"}` 的 `package.json`，打成 `export-files/seed-tooling.tar.gz`。校验通过后写 step output `only`，供 Summary 展示。

seed 目录作为 `seed-ref` 带进容器只用于**列文件名清单**，决定哪些集合可导出；CLI 的 `--seed-dir` 指向它，`--out` 指向另外的 `/app/db-export`。带 seed 目录不是为了让导出覆盖仓库真源。

### 2. 上传工具包与告警

- **Prepare export directory on server**：SSH 先删除宿主的 `export-files`、`seed-tooling` 与 `out`，再按 compose 查找运行中的 `backend` 容器并清理容器内 `/app/seed-tooling`、`/app/db-export`；找不到 backend 容器会直接报错退出。旧宿主目录与容器目录在开始前被清掉，避免残留混入这次产物。
- **Upload export tooling to server**：用 `appleboy/scp-action` 把 `export-files/` 传到服务器 `db-export` 目录。
- **Warn when export is not anonymized**：仅 `anonymize == false` 时执行；在 runner 上打 warning 注解（远端 SSH 的 `::warning::` 不会变成 GitHub 注解）并追加 summary。

### 3. 在服务器与 backend 容器内导出

**Export on server** 通过 SSH 执行，`command_timeout: 10m`；`ANONYMIZE`、`ONLY` 经 `envs` 传入：

1. 清理 `seed-tooling` 与 `out`；解包工具；检查 `bin/` 与 `seed-ref/` 是否存在，缺则报错退出。
2. 在 `/home/ubuntu/walnut-admin/deploy` 下用 `docker compose ps -q backend` 找到部署的 backend 容器；找不到直接报错。`docker exec -T` 清理容器内 `/app/seed-tooling` 与 `/app/db-export`，`docker cp` 把工具目录拷到 `/app/seed-tooling`。放到 `/app` 是因为 Node 从导入文件位置向上查找 `node_modules`，放 `/tmp` 会找不到 `pg` 依赖。
3. 安装 `EXIT` trap：无论导出成功、失败还是中途退出，都尝试清理容器内 `/app/seed-tooling` 与 `/app/db-export`，并保留原始退出码；清理失败只打印 `WARN`，不覆盖导出 / 拷贝的原始失败。trap 不碰宿主机 `out/`（后续 scp 与 artifact 上传还要用）。
4. 在容器内执行 `node /app/seed-tooling/bin/db-export-pg.ts --seed-dir /app/seed-tooling/seed-ref --env-file /app/env-local/.env.production --out /app/db-export`；`anonymize=true` 追加 `--anonymize`，`only` 非空追加 `--only "$ONLY"`。
5. `docker exec` 成功后把 `/app/db-export` 拷到宿主机 `out/` 并列出文件；容器内目录由 trap（以及末尾 Cleanup）清理。

workflow 的 `docker exec` 通道与部署时 seed 步骤一致：都在生产 backend 容器里执行，容器内已有 Node 运行环境与 `pg` 依赖。

### 4. 取回产物、上传 artifact 与汇总

- **Download export from server**：在 runner 上尝试安装 `sshpass`；用 `sshpass -e scp -r` 从服务器 `db-export/out` 取回到 `db-export/`；取回目录为空则报错。这一步**不删除**服务器上的 `out`，因为它还要供下一步上传 artifact。
- **Upload artifact (never a release asset)**：`actions/upload-artifact` 上传 `db-export/out/`，名称为 `db-export-<run_id>`，`retention-days: 7`，`if-no-files-found: error`。它只挂 Actions artifact，不进 GitHub Release。
- **Cleanup server export data**：独立步骤，`if: always()`，位于 scp 取回与 artifact 上传之后；SSH 清理宿主的 `out`、`seed-tooling`、`export-files`，并尝试清理 backend 容器内 `/app/seed-tooling`、`/app/db-export`。任一项清理失败会把状态置为非零并 `exit 1`，job 变红；错误信息提示手工删除路径，Summary 也会显示清理结果。
- **Summary**：`if: always()`；表格展示脱敏开关、经 Package 校验的 `only`（校验或打包失败时只显示“未展示”）、artifact 是否可用（来自 upload 步骤 outcome）、下载 / 上传 / 清理步骤 outcome、服务器清理状态与 Release 未挂载声明；未脱敏时追加 WARN 提示仍套 seed 裁剪、仍可能含个人数据，下载后立即妥善处理并按需删除。

### 5. 本地回灌仓内真源（workflow 之外）

下载并解压 artifact 后，在仓库本地执行「库 → 快照 → 行形态真源」两步：

```bash
pnpm walnut db:seed:reshape --from <下载并解压的导出目录>   # 快照 → apps/server/db/seed（行形态）
git diff apps/server/db/seed                                # 只提交确实要回灌的行
```

`db:export:pg --out` 指向 `apps/server/db/seed` 会直接被拒绝（退出码 2），脱敏导出也不许写入真源目录；快照是中间物，真源是 PG 行形态。详见 [数据库与初始化数据](/content/backend/postgresql) 与 [`apps/server/db/seed/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/db/seed/README.md)。

## 导出与脱敏语义（实现证据）

- **反向映射**：`export-pg.ts` 对 seed 文件名清单逐个集合执行 `SELECT * FROM <name> ORDER BY id`，按 `_id` 排序、套用 `applyPolicy` 后可选 `anonymizeDocs`，写出 Extended JSON（`_id` 为 uuid 本体）。junction 表被过滤掉，其关联在导出父文档时预取拼成数组。
- **裁剪策略**：`policy.ts` 对 `sys_user` 只保留 `DEMO_USER_NAMES`（`admin` / `visitor`）并把 `avatar` 置 `null`。这一步先于 `anonymize` 且始终执行，所以 `anonymize=false` 也不包含其他账号。
- **RLS 保护**：CLI 以管理角色连接后执行 `SET row_security = off`。若角色既非 superuser 也无 `BYPASSRLS`，启用 RLS 的表会直接报错（不会静默少行）；角色不足时 CLI 会先打印警告，最终以数据库错误失败。这是有意的 fail-loud。
- **脱敏规则**：按字段名（`password` / `secret` / `token` / `credential` / `hash` / `email` / `phone` / `ip` / `device` 等）与值形态（邮箱、手机号、IP）判定；邮箱保留首字母与域名，手机保留前后几位，IPv4 保留前两段；其余长字符串变成 `<redacted:长度>`。`_id` / `__v` 保留，敏感对象内部的坐标降到一位小数。`name` / `title` / `userName` 等非标识字段不掩，脱敏不是“所有列都安全”。
- **有损且不可逆**：脱敏后的快照不能替代生产数据，也不能写回仓内 seed；`--anonymize` 与 `--out` 等于 seed 目录组合会被 CLI 拒绝。
- **未脱敏 ≠ 整库原样**：`anonymize=false` 只跳过 `anonymizeDocs`，仍先执行 `applyPolicy`；`sys_user` 仅保留 `visitor` / `admin` 等演示账号并置空头像，其余集合按 seed 清单导出，不包含整库全部表。产物仍可能含个人数据，按真实生产数据对待。
- **输出目录**：CLI 的默认输出是 `apps/server/.tmp/pg-export`，属于中间物；workflow 显式把 `--out` 指向容器内 `/app/db-export`，导出完成后再拷出。

## 关键不变量与安全约束

- **对生产只读**：容器内只跑 `SELECT`、junction 预取查询与会话级 `SET row_security = off`；不写生产库、不跑迁移、不碰 seed。导出目录在 `/app/db-export`，不写 `/app/env-local/.env.production`。
- **env 不离开服务器**：连接参数只在服务器容器内由已挂载的 `/app/env-local/.env.production` 读取；workflow 不复制、不打印、不上传 env 文件。
- **输入不进 shell 模板**：`only` 先经整串字符白名单校验，再经 `envs` + 引号参数传递；`anonymize` 只作为布尔分支。Summary 只展示校验后的 Package 输出，不直接回显 `inputs.only`。
- **真实数据最小留存**：artifact 只保留 7 天、失败即报错（空目录不上传）；宿主 `out` 由独立的 `if: always()` Cleanup 在取回并上传 artifact 之后删除；容器内临时目录由 Export 的 `EXIT` trap 与 Cleanup 兜底清理。Cleanup 失败会使步骤报错并由 Summary 提示手工处理。
- **未脱敏需显式开关**：默认 `anonymize=true`；只有显式传 `false` 才跳过脱敏（仍套 seed 裁剪、仍可能含个人数据、按真实生产数据对待），并在 runner 注解、Summary 与远端日志提示。
- **不挂 Release**：artifact 名带 run id，只挂在对应的 workflow run；没有 Release asset 步骤。

## 已知边界与失败排查

| 现象                                 | 原因 / 处置                                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `only 只允许表名与逗号`              | `only` 含空格、引号、换行或其他字符；改成 `sys_menu,sys_role` 这类形式重跑。Summary 只显示“未展示”而不回显原始输入。                                                                                                                                                                                            |
| `没有可导出的集合`                   | `only` 里的名字不在 seed 文件清单、只写了 junction 表，或 seed-ref 缺文件；检查输入与 `apps/server/db/seed/` 文件名。                                                                                                                                                                                           |
| SSH / scp 认证失败                   | 检查 `PROD_SERVER_HOST`、`PROD_SERVER_USERNAME`、`PROD_SERVER_PASSWORD` Secret 与服务器可达性；Steps 里区分 Prepare、Upload tooling、Export、Download、Upload artifact 与 Cleanup。                                                                                                                             |
| `找不到 backend 容器` / compose 失败 | **Prepare export directory on server** 会先查找运行中的 `backend` 容器清理容器旧目录；服务器 `/home/ubuntu/walnut-admin/deploy` 下需要已部署且可用的 backend。在服务器确认 `docker compose ps backend`。                                                                                                        |
| 导出失败且权限 / RLS 报错            | 生产 `DATABASE_PG_USER` 需为 superuser 或具 `BYPASSRLS`；`SET row_security = off` 对普通角色会报错。                                                                                                                                                                                                            |
| 取回目录为空                         | 导出没有产生文件或 `docker cp` 失败；检查 **Export on server** 末尾的 `ls -l "$OUT"` 与 `export-files/seed-tooling.tar.gz` 是否解包齐全。                                                                                                                                                                       |
| artifact 上传为空 / 不可用           | Summary 的“产物可用性”会给出 download / upload 的 outcome；取回失败时 **Download export from server** 的非空断言失败，后续 upload 不会成功。确认 `db-export/out` 在 runner 上存在。                                                                                                                             |
| 服务器上残留真实数据 / Cleanup 失败  | Cleanup 是 `if: always()` 的独立步骤；失败会让 job 变红，Summary 会显示清理失败并要求手工删除宿主 `/home/ubuntu/walnut-admin/db-export/out` 与 backend 容器内 `/app/seed-tooling`、`/app/db-export`。若 job 被强杀或 runner 失去网络，Cleanup 可能来不及执行；下次运行的 Prepare 会先清宿主旧目录与容器旧目录。 |
| 误把 artifact 当全库备份             | 导出面只覆盖 seed 可导出的集合并套用裁剪策略；整库备份应使用 PostgreSQL 自有备份手段（见 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md) 数据层说明）。                                                                                                                     |

### 安全加固观察

以下为加固后仍存在的边界，文档如实记录：

- **下载步骤未固定 host key**：`Download export from server` 的 scp 仍使用 `-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null`。传输含真实数据的导出物时服务器身份无法被校验；应按服务器指纹固定 known_hosts，这是残余风险。
- **强杀 / 断网时 Cleanup 可能未执行**：`Cleanup server export data` 依赖 GitHub Actions 的 `if: always()` 在步骤结束后运行；job 被强杀、runner 失联或 SSH 不可达时可能留残留。下次运行 **Prepare export directory on server** 会先清宿主旧 `export-files`、`seed-tooling`、`out` 与容器内旧目录；期间需按 Summary 提示手工清理。
- **容器已停止时 Cleanup 无法进容器清理**：Cleanup 只对 `docker compose ps -q backend` 返回的运行中容器执行 `docker exec`；容器不存在或 compose 失败会报错并以非零退出，此时按 Summary 提示手工检查 `/app/seed-tooling`、`/app/db-export`。

## 证据与源码

| 依据                                                                                                                                | 用途                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| [`.github/workflows/db-export.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/db-export.yml)         | 触发、输入、SSH / scp 步骤、artifact 与 summary        |
| [`tooling/scripts/bin/db-export-pg.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/bin/db-export-pg.ts) | CLI 入口与 `runCli` 退出码                             |
| [`tooling/scripts/src/db/export-pg.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/export-pg.ts) | 反向映射、集合过滤、junction 内嵌、输出路径与 RLS 处理 |
| [`tooling/scripts/src/db/policy.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/policy.ts)       | seed 裁剪策略（`sys_user` 白名单与头像置空）           |
| [`tooling/scripts/src/db/anonymize.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/anonymize.ts) | 按字段名与值形态的脱敏规则                             |
| [`tooling/scripts/src/db/pg-conn.ts`](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/scripts/src/db/pg-conn.ts)     | `--env-file` 解析与 PG 连接目标                        |
| [`apps/server/db/seed/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/db/seed/README.md)             | seed 真源格式与回灌步骤                                |
| [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)                                                 | 参考数据注入的收敛语义与线上导出章节                   |

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [数据库与初始化数据](/content/backend/postgresql) ｜ [环境管理](/content/monorepo/env-management) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd)
