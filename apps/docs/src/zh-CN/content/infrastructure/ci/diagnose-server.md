---
docType: reference
owner: monorepo
---

# Diagnose server 工作流

> **读这一页能回答**：部署失败时怎么一次拉回第一现场证据；诊断采集哪些段、每段看什么；为什么 job 绿不等于每段成功；权限、只读边界与日志安全注意。
> **权威边界**：workflow 事实以 [`.github/workflows/diagnose-server.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/diagnose-server.yml) 为准；容器名与部署形态见 [`deploy/docker-compose.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/docker-compose.yml) 与 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)。本页只讲诊断工作流，不替代部署排障手册。

## 定位与边界

`Diagnose server` 是**手动触发**的发版排障第一现场采集器。典型场景是部署失败：backend 健康检查过了但业务接口全 500、`migration:run` 守卫报错、seed 没跑，或容器在 restart 循环。一次 `Run workflow` 把服务器上分段的原始证据拉进 GitHub Actions **job 日志**，避免反复 SSH 猜测。

它通过 job 内的 SSH step 采集，**不是门禁，也不做修复**：

- 只读：不改服务器状态，不重启容器，不跑迁移 / seed，不写数据库。
- 不产出 artifact、不挂 Release、不 checkout 仓库。
- 单段失败或空结果不中断后续段：远端脚本用 `set -u`，各段经 `run_segment` 捕获退出码与输出；失败或空结果会打 `::warning::` 并记入末尾「采集摘要」，但仍返回 0。某段失败本身就是证据，不能因为第一段失败就截断后续采集。
- 没有 SSH 交互入口，也没有自动重试；重跑就是再手动触发一次。

## 触发、输入、权限与并发

| 项                | 行为                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| 触发              | 仅 `workflow_dispatch`，不随 push / PR / 发版运行                                                        |
| 输入 `tail_lines` | `type: number`，默认 40；有效范围 1..500，越界钳制、非纯数字回落 40                                      |
| `permissions`     | 仅 `contents: read`                                                                                      |
| `concurrency`     | 未声明；多次手动运行可并行，均为只读采集                                                                 |
| 超时              | job `timeout-minutes: 10`；SSH action `command_timeout: 5m`                                              |
| 连接凭据          | Secret `PROD_SERVER_HOST`、`PROD_SERVER_USERNAME`、`PROD_SERVER_PASSWORD`，经 `appleboy/ssh-action` 使用 |

`tail_lines` 在远端统一归一化到 1..500：空值或非纯数字（含负数、小数、注入串）回落 40 并告警；`0` 钳到 1；大于 500 钳到 500；前导 `0` 先去掉再判断（例如 `0000000040` 归一为 40）。告警不打印原始输入。`workflow_dispatch` 的 number 输入不可信，远端不把它直接拼进 `--tail`，避免空值吃掉参数位、异常输入进入 workflow command 或超大日志输出。

## 流程图

```mermaid
flowchart TB
  T["workflow_dispatch：tail_lines"] --> J["diagnose job：ubuntu-latest，timeout 10 分钟"]
  J --> S["appleboy/ssh-action：command_timeout 5 分钟"]
  S --> V["远端归一化 tail_lines 到 1..500，越界或非法给 warning"]
  V --> C1["run_segment：容器列表 docker ps -a"]
  V --> C2["run_segment：backend 日志"]
  V --> C3["run_segment：worker 日志"]
  V --> C4["run_segment：backend 镜像内容核查"]
  V --> C5["run_segment：PostgreSQL 表清单"]
  V --> C6["run_segment：PostgreSQL 角色清单"]
  V --> C7["run_segment：df -hP / 根分区磁盘"]
  V --> W["cd 失败或 .env 不可读：记录 warning"]
  C1 --> R["失败或空结果：::warning:: 并写入末尾采集摘要"]
  C2 --> R
  C3 --> R
  C4 --> R
  C5 --> R
  C6 --> R
  C7 --> R
  R --> SUM["末尾打印采集摘要，仍 exit 0；job 绿≠采集成功"]
  W --> SUM
```

## 采集内容与远端命令

远端先尝试 `cd /home/ubuntu/walnut-admin/deploy`；进入失败会记录 warning，后续 `.env` 读取回落默认值。随后按顺序经 `run_segment` 输出以下段：

| 段名                 | 关键命令                                                                                                                                         | 用来判断                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| 容器列表             | `docker ps -a` 的 Names、Image、Status 三列                                                                                                      | 正在跑的镜像 tag、容器是否退出 / 重启循环                                                                               |
| backend 日志         | `docker logs walnut-backend --tail "$TAIL_LINES" 2>&1`                                                                                           | API 启动错误、500 栈、迁移 / seed 异常；含 stderr                                                                       |
| worker 日志          | `docker logs walnut-worker --tail "$TAIL_LINES" 2>&1`                                                                                            | 后台任务、会话维护、Bull 消费错误                                                                                       |
| backend 镜像内容核查 | `docker exec walnut-backend sh -c 'ls node_modules/typeorm/typeorm.js; ls node_modules/typeorm/cli.js; ls dist/apps/cli/src/data-source.cli.js'` | 镜像里 `migration:run` 依赖的 CLI 入口与编译产物是否存在；三处分别覆盖兼容入口、typeorm 1.x 的 bin 入口与 apps/cli 产物 |
| PG 表清单            | `docker exec prod-postgres psql -U "$PG_USER" -d "$PG_DB" -c '\dt'`                                                                              | 空库无表通常意味着迁移没跑                                                                                              |
| PG 角色清单          | `docker exec prod-postgres psql -U "$PG_USER" -d "$PG_DB" -c '\du'`                                                                              | 角色 / 属主缺失、RLS 运行时角色问题                                                                                     |
| 根分区磁盘           | `df -hP /` 的完整输出（表头 + 数据行）                                                                                                           | 镜像 / 日志堆积；磁盘先在这里露头                                                                                       |

PG 段的用户名与库名从部署目录的 `.env` 读取：`POSTGRES_USER=`、`POSTGRES_DB=` 各自 `grep -m1` 取第一行、`cut -d= -f2-` 去值并去掉双引号；读不到时分别回落 `postgres`。`.env` 不可读（或未进入部署目录）会通过 `record_issue` 告警，提醒 PG 段结果可能不可信。`psql` 在 `prod-postgres` 容器内走本地 socket，不传密码。这两个值是部署数据层环境的名字，不是口令；workflow 不打印它们。

每段经 `run_segment` 执行：命令的 stdout 与 stderr 合并捕获到临时文件后原样打印；非零退出或空输出分别记录 `::warning::` 并追加到临时报告，末尾的「采集摘要」再列一遍。函数始终返回 0，让后续段继续采集；`record_issue` 同时输出 workflow command 与写报告，即使注解被截断 / 不解析，日志摘要里也看得到。`docker exec` 里的三条 `ls` 用 `;` 串联，所以即使前两条失败也会继续列完后三条路径。`df -hP /` 不再接 `| tail -1`，避免管道退出码掩盖 `df` 失败，完整输出交给 `run_segment` 判断。容器名 `walnut-backend`、`walnut-worker`、`prod-postgres` 是固定值，来自部署的 `docker-compose.yml` 的 `container_name`；改部署容器名时要同步改这个 workflow。

## 关键不变量与安全约束

- **只读边界**：`docker ps`、`docker logs`、`docker exec ... ls`、`psql` 的 `\dt` / `\du` 元命令、`df`；没有 `docker restart` / `up` / `down`、没有 migration、没有 seed、没有写 SQL。`cd` 只是切换目录，失败会告警但不中断后续段。
- **不打印口令**：PG 段只读取用户名与库名；`psql` 走容器内本地 socket，不需要密码；SSH 的 `PROD_SERVER_PASSWORD` 由 GitHub Secret 注入 action 并由 Actions 掩码。不要把 `.env`、env 文件或带密码的连接串加到诊断命令里。
- **输入归一化并告警**：`TAIL_LINES` 经 `envs` 传入远端，归一化到 1..500（空 / 非纯数字 → 40，0 → 1，>500 → 500，前导 0 规范化）；告警不打印原始输入。它避免参数注入、空值吞参数与超大日志输出。
- **输出只在 job 日志**：不上传 artifact、不写 GitHub Release、不写回仓库。job 日志的保留与访问由 GitHub Actions 配置决定。
- **日志可能含敏感数据**：backend / worker 日志是生产原始输出，可能含用户邮箱 / 手机、请求参数、token、设备标识等；workflow **没有脱敏**。分享或粘贴到 issue / 聊天前必须人工脱敏，且只给有权限的人看。
- **采集器不保证“全绿”**：段内失败或空结果被 `run_segment` 记为 warning 并写入采集摘要，但仍返回 0。要判断某段是否成功，必须读末尾「采集摘要」与各段输出，不能只看 job 结论。
- **目录 / env 失败也只告警**：`cd` 失败或 `.env` 不可读会经 `record_issue` 告警；PG 段回落的 `postgres` 用户名 / 库名可能让结果不可信，仍会继续后续采集。

## 安全注意与已知边界

- **`tail_lines` 有边界**：远端归一化到 1..500，空 / 非纯数字回落 40，0 → 1，>500 → 500，前导 0 规范化；越界或非法会打 `::warning::` 并写入采集摘要。极端大值不会再原样传给 `docker logs --tail`。
- **生产日志仍未脱敏（残余风险）**：`docker logs` 的生产原文会经 `appleboy/ssh-action`（drone-ssh 流）边收边打印到 Actions job 日志；runner 侧没有在打印前拦截的位置，workflow 不做脱敏，也不在远端拼半成品 `sed` 规则。分享 / 粘贴前必须人工脱敏，只给有权限的人看；后续专项再评估“远端落盘 → 取回 → 统一规则脱敏 → 再打印”。这不是“已脱敏”的口径。
- **SSH 密码认证**：workflow 依赖 `PROD_SERVER_PASSWORD` 与第三方 SSH action；轮换服务器口令后同步更新 Secret。未声明受保护 `environment`，能触发 workflow 的仓库成员即可使用这些凭据。
- **固定容器名与部署路径**：所有命令假设部署在 `/home/ubuntu/walnut-admin/deploy`，容器名为 `walnut-backend`、`walnut-worker`、`prod-postgres`。部署布局变更后容器相关段会报错、打 warning 并进入采集摘要，但 job 仍可能保持绿色；先在容器列表段核对。

## 失败排查

| 现象                                         | 优先检查                                                                                                                                                                                                                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| job 在第一步失败、没有任何 `===` 段          | SSH 连接 / 认证失败：检查 `PROD_SERVER_HOST`、`PROD_SERVER_USERNAME`、`PROD_SERVER_PASSWORD` Secret 与服务器可达性。                                                                                                                                                          |
| job 超时（10 分钟）或 `command_timeout` 命中 | 日志尾部已限制最多 500 行；通常是 SSH 卡住或远端命令响应慢，重跑并确认服务器网络与 Docker 响应。                                                                                                                                                                              |
| 某段没有输出或出现 `No such container`       | 看末尾 **采集摘要** 与开头的容器列表段：失败 / 空结果会被列出；容器名是否与 `docker-compose.yml` 的固定名一致、服务是否在运行。                                                                                                                                               |
| 日志段只看到启动错误                         | 截取完整栈前先确认 `tail_lines` 是否足够；默认 40 行可能只看到末尾，最多可调到 500。                                                                                                                                                                                          |
| 镜像内容核查报 `No such file`                | 部署的 backend 镜像 tag / 构建产物与预期不符；对比 **容器列表** 里的镜像，检查部署的 `migration:run` 入口。                                                                                                                                                                   |
| PG 段报连接失败 / 角色不存在                 | `cd deploy` 是否成功、`.env` 是否包含 `POSTGRES_USER` / `POSTGRES_DB`、`prod-postgres` 是否在运行；回落值 `postgres` 只用于兜底，不代表实际部署配置。                                                                                                                         |
| 根分区 `Use%` 很高                           | 镜像 / 日志堆积；按 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md) 清理并复核。                                                                                                                                                          |
| `tail_lines` 输入了小数或负数                | 远端按非纯数字处理，回落 40 并告警；输入 `0` 钳到 1、大于 500 钳到 500、前导 0 先规范化。                                                                                                                                                                                     |
| job 绿但服务仍 500                           | 这是采集器不是门禁；先读末尾 **采集摘要** 看是否有段失败 / 空结果，再按日志里的迁移 / seed / backend 栈定位根因，并回到 [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md) 与 [数据库与初始化数据](/content/backend/postgresql) 的排障口径。 |

## 证据与源码

| 依据                                                                                                                                    | 用途                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`.github/workflows/diagnose-server.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/.github/workflows/diagnose-server.yml) | 触发、输入校验、SSH 采集脚本与各段命令                              |
| [`deploy/docker-compose.yml`](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/docker-compose.yml)                         | `walnut-backend`、`walnut-worker`、`prod-postgres` 容器名与健康检查 |
| [部署手册](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)                                                     | 部署、参考数据、回滚与数据层说明                                    |
| [`apps/server/package.json`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/package.json)                           | `migration:run`、`build` 等入口，帮助对照镜像内路径                 |
| [数据库与初始化数据](/content/backend/postgresql)                                                                                       | 迁移、seed 与登录可用性的排障上下文                                 |

相关阅读：[CI 流程总览](/content/infrastructure/ci/) ｜ [CI/CD 与容器构建](/content/monorepo/ci-cd) ｜ [数据库与初始化数据](/content/backend/postgresql) ｜ [环境管理](/content/monorepo/env-management)
