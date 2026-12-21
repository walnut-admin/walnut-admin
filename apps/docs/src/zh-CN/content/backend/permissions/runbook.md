---
docType: reference
owner: auth
stability: iterating
stabilityReason: 认证运维 Runbook 随改造演进，页内含轮次与日期注记，待收口后转稳定
---

# 认证运维 Runbook

> **定位**：Auth R1 生产化的四个可执行流程 —— 准入开关上线、存量会话清理、AT 轮换、RT 轮换，以及
> 2026-12-16 决策的 admin native 登录观察与回滚。
> **读者**：发布 / 值班 / 后端 on-call。命令按「前置检查 → 命令 → 判据 → 回滚 → 不可逆面」组织。
> **权威边界**：开关契约与实现细节见 [Auth R1 生产化收口计划](../../plans/auth-r1-production-hardening-plan.md) 与
> [Auth 内核重构计划](../../plans/auth-kernel-refactor-plan.md)；2026-12-16 决策见
> [决策记录](../../plans/auth-module-audit-2026-12-15-decisions.md)、
> [ADR 0043](../../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)、
> [ADR 0044](../../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)；本页只写**怎么做**与**怎么判断做成了**。
> **红线**：任何一步都不要打印 / 复制 `JWT_*_SECRET`、`RT_ENCRYPTION_KEY`、`AUTH_OPAQUE_SECRET` 或 token 原文；目标库断言不通过就停手。

## 0. 通用前置 {#preflight}

所有命令都在 `apps/server/`（本地）或 backend 容器（生产）里执行；生产镜像只有 Node，不跑 pnpm / nest。

```bash
# 0.1 确认当前生效的开关与 key ring（启动日志，不含 secret）
docker compose logs backend | grep -E '\[AuthConfig\]|\[AuthKeys\]'

# 0.2 确认目标库（host / port / database / role，不含密码）
docker compose exec backend node dist/apps/cli/src/auth-session-maintenance.js --stats
```

判据：

- `[AuthConfig]` 必须出现，且 `admissionMode=` 的 `source=` 能区分「显式 env」与「默认 observe」；生产只接受 `all` / `default-deny`，未设置 / 显式 `observe` / `entry` 都会在启动阶段失败 —— 只有 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 是限时临时豁免（dev / test / stage 不受此闸影响；`entry` 只收紧登录/刷新入口，access 级 realm/clientType 仍不 enforce，生产只能作为带豁免的过渡态）。启动摘要还打印计算后的 `instanceId` / `instanceRole` / `eventBusChannel`（由 `HOSTNAME` / 进程入口 / `APP_CACHE_PREFIX` 派生，不含密钥；`INSTANCE_ID` / `APP_INSTANCE_ROLE` / `AUTH_EVENT_BUS_CHANNEL` 已退役）。
- K6 后启动日志不再有 `realmEnforce` / `clientEnforce` / `obligations`；`AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 已从代码 / schema / 模板移除，`main.ts` 不再输出遗留 warn，部署残留值按未知 env 忽略（见 [ADR 0046](../../adr/0046-backend-env-config-governance.md)）。
- `[AuthKeys]` 的 `access.currentKid` / `refresh.currentKid` 与变更单一致；`previousKids=-` 表示没有旧 key。
- 清理 CLI 的 `target` 行与预期库一致；`--stats` 只读。

## 1. Runbook A：准入开关上线（staging 可 observe / entry；生产 all → default-deny） {#enforce}

### 1.1 前置检查

- 已部署包含 `AUTH_ADMISSION_MODE` 解析与启动摘要的版本（K2+）。
- 观察窗口内 `auth_admission_would_deny_total`（按 code / stage）已收敛；桌面壳 / 历史会话已核对。
- 身份一致性（40121）自 K6 起始终 enforce；不应再依赖旧 `AUTH_*_ENFORCE` 观察窗口。
- 变更单记录：目标环境、目标 mode、覆盖清单路径（`all` / `default-deny`）、回滚负责人、观察窗口起止。

### 1.2 命令（生产）

生产值由仓库 `apps/server/env-encrypted/.env.production` 解密后随发版同步到服务器 `env/.env.production`（`deploy.yml` 每次部署**覆盖**该文件）。因此**不要只改服务器**：要改长期值就由密钥所有者用 dotenvx **单值**更新密文并提交（保留现有 `.env.keys`，不要跑 `encrypt-env` 全量轮换），再走正常发版 / Deploy workflow；`deploy.yml` 在解密后、上传前有生产 env preflight（见 §1.4 末尾）。

生产启动闸只接受 `all` / `default-deny`（或带显式限时豁免的 `observe` / `entry`）。生产模板当前为 `all` + 覆盖清单；`entry` 只收紧登录/刷新入口，access 级 realm/clientType 仍不 enforce，**不得作为生产长期模式**。

```bash
# 第一步：全量准入（所有已声明 access 元数据 enforce；缺元数据只记录）—— all 也必须带覆盖清单
AUTH_ADMISSION_MODE=all
AUTH_ADMISSION_COVERAGE_MANIFEST=/app/auth-admission-coverage.json

# 第二步：default-deny（缺元数据 40122）；必须先有零缺失清单
AUTH_ADMISSION_MODE=default-deny
AUTH_ADMISSION_COVERAGE_MANIFEST=/app/auth-admission-coverage.json
```

以上值写入 `env-encrypted/.env.production`（并同步 `env-local`）后走正常发版生效；不要把直接改服务器 `env/.env.production` 当作长期方案（下次部署会被覆盖）。

`entry` 仅用于 stage / dev 的渐进验证；若生产确需临时停在 entry，必须与观察窗口一样设置限时的 `AUTH_ALLOW_OBSERVE_IN_PROD=1`，并在变更单记录到期日与负责人。

覆盖清单由 `pnpm walnut auth:manifest` 生成（源码扫描 + `sourceDigest`），提交在
`apps/server/auth-admission-coverage.json`；**任何 `apps/api/src` / `libs` /
`packages/platform-any/contract/src` 下的 `.ts` 源码改动都会改变 `sourceDigest`，必须重新生成**。
`@walnut/contract` 的 `ClientType` / `Realm` / `getRealmByClientType` /
`createDefaultClientPolicy` 直接决定准入语义，已与 server 源码同属扫描面 —— 只改 contract
也必须重生成清单（找不到 repo root 的 dist-only 镜像仍只靠构建 artifact）。
启动闸要求 `handlers` / `controllers` > 0、`totals` 的
`missingRealm + missingCategory + missingPublicReason + classPublicUnscoped + socketUncovered`
全为 0、`allZero` 与实算一致、`sourceDigest` 等于当前代码。源码树存在时以源码现算为准；
只有镜像里没有源码树时才读 `pnpm build` 写出的 `dist/auth-admission-source-digest.json`。
两者同时存在且不一致时按「digest 不可用」拒绝启动（不信任陈旧 / 伪造 artifact）。
只临时比对不上时才用 `AUTH_ADMISSION_MANIFEST_ALLOW_STALE=1`，**并且必须同时设置**
`AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL=YYYY-MM-DD`（到期日，UTC 日终）：缺有效期或已过期
都会启动失败；启动 warn 会带到期日，到期后必须重新生成清单，不是长期方案。

生成命令是幂等的（同源码同 digest 沿用旧 `generatedAt`），CI / 本地可这样校验清单是否过期：

```bash
pnpm walnut auth:manifest
git diff --exit-code -- apps/server/auth-admission-coverage.json
```

CI 的 quality job 也执行同一条命令：源码改动后没有重新生成清单，这一步会直接红。

### 1.3 判据

```bash
docker compose logs backend --since 10m | grep -E '\[AuthConfig\]|\[AuthAdmission|\[AuthMetrics\] (40121|40122)'
```

- `[AuthConfig] admissionMode=all|default-deny(source=env)` 与变更单一致（生产不应是 observe / entry，除非限时豁免）。
- `auth_admission_would_deny_total` 在切 enforce 后不再增长；`[AuthAdmissionDeny]` 只出现预期端点。
- 40121 没有持续增长；若出现一批，先确认是否为「客户端声明错端」的真实流量，而不是误杀。
- `GET /auth/sessions` 仍可用；登录、刷新、登出三条主链人工各走一次。

### 1.4 回滚

生产 `NODE_ENV=production` 下，只把 `AUTH_ADMISSION_MODE` 改回 `observe` 或 `entry` **会启动失败**（fail-closed）；回滚到观察 / 过渡窗口必须同时显式接受临时豁免，并且该豁免必须**限时**。受控回滚走 `deploy.yml` 的手动豁免路径：

1. 由密钥所有者把 `apps/server/env-encrypted/.env.production` 的 `AUTH_ADMISSION_MODE` 改回 `observe`（或 `entry`）、设置 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（dotenvx 单值加密，保留现有 `.env.keys`，不要 `encrypt-env` 全量轮换）；同步 `env-local`，并在变更单记录到期日 / 窗口负责人。
2. **直接手动触发 Deploy workflow（`workflow_dispatch`）**，`image_tag` 填要部署的 tag，并勾选 `allow_auth_observe_exemption=true`。
3. 判据：preflight 打 `::warning::生产 env preflight：临时回滚豁免生效` 且 Summary「准入回滚豁免 | true」；`[AuthConfig] admissionMode=observe|entry`（同时有启动 warn）。`AUTH_ALLOW_OBSERVE_IN_PROD=1` 期间已认证请求的 access 级准入仍是 observe-only，到期必须收紧。

`deploy.yml` 的生产 env preflight（解密后、上传前，与启动闸同源）：

- **正常路径**（自动 release 与默认手动部署）：`AUTH_ADMISSION_MODE`（trim + 小写后）只允许 `all` / `default-deny`；`AUTH_ADMISSION_COVERAGE_MANIFEST` 必须非空；`AUTH_ALLOW_OBSERVE_IN_PROD` 只允许未设置 / `0` / `false`（`1`/`true` 或脏值直接失败）。不满足即在**上传前**失败，例如「`生产 env preflight 失败：AUTH_ADMISSION_MODE=observe 在生产被禁止（自动/正常发版只允许 all 或 default-deny；observe/entry 需走受控手动回滚豁免）`」。
- **豁免路径**：仅**直接手动触发 Deploy（`workflow_dispatch`）且 input `allow_auth_observe_exemption=true`** 才可能启用；同时 env 必须满足 `AUTH_ALLOW_OBSERVE_IN_PROD=1/true` 且 mode 为 `observe` / `entry`，缺一失败；input=true 但 mode 已是 `all` / `default-deny` 也失败。`release.yml` 不传该输入（默认 `false`），自动发版永远不会启用；豁免时 manifest 不强制（设置了也透传）。
- **仅回滚上一发布镜像 tag**（env 仍 `all` / `default-deny` + manifest）不需要豁免：直接填 `image_tag=上一个 tag`，**不要**勾选 `allow_auth_observe_exemption`。
- 观察 / entry 窗口结束前必须按 §1.2 重新收紧到 `all` / `default-deny`：把 env 改回并移除 `AUTH_ALLOW_OBSERVE_IN_PROD`（单值加密提交），再走正常发版（input 默认 false）；若 env 忘了撤回，下一次自动 / 正常发版会被 preflight 直接拦截。窗口内若只能继续观察，回滚负责人必须在变更单写明新的到期日，不能把豁免留成默认值。
- dev / test / stage 回滚只需 `AUTH_ADMISSION_MODE=observe`，不需要 `AUTH_ALLOW_OBSERVE_IN_PROD=1`。
- 若故障来自准入之外的变更（策略 / 配额），优先按对应段的回滚矩阵处理，不要把全员切回 observe 当作唯一手段。

### 1.5 不可逆面

- mode 本身可逆；**已被 40121 拒绝的旧 AT / RT 不会被恢复**，受影响用户需要按提示换正确端重新登录或重登。**40122 是能力拒绝（capability-denied）**：只拒本次请求、保留会话，不撤销 RT；端策略恢复后同一 AT / RT 可继续使用（端停用期间新登录 / 旧 RT 刷新才会 40122）。
- 旧 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS` 不再生效；回滚它们不会改变行为，必须从部署 env 删除。
- 不要把 `AUTH_ALLOW_OBSERVE_IN_PROD=1` 当长期方案；它只用于限时观察 / 回滚 / entry 过渡窗口（以及窗口内的清理 CLI 临时豁免），到期必须移除。

## 2. Runbook B：存量会话清理 {#cleanup}

### 2.1 前置检查

- 已部署包含维护 CLI 的版本（批次 1）。
- 明确清理范围：`--user <uuid>` / `--device d1_...` 定向优先；全量清理只用于跨域 / 脏 `client_type` 收敛。
- 记录目标库 `host` / `port` / `database` / `role`；准备 `--expect-db` / `--expect-host`。
- **保留期默认值（2026-12-16 所有者接受；运行期波次已接 Policy Center）**：过期 RT 保留 **7 天**、`sys_log_auth`
  保留 **180 天**、孤儿会话最小年龄 **1 小时**；上线**首周 dry-run**。默认 / 下限真源是
  `apps/server/libs/const/src/app/cleanup.ts` 的 `WALNUT_ADMIN_AUTH_CLEANUP_DEFAULTS`，唯一策略来源是
  Policy Center `auth.cleanup.retention`（preview 族：observe 期间候选不生效、仍用默认，enforce 才应用；读取失败 /
  越界回落默认，fail-closed）。清理三个内部过渡 env（`AUTH_RT_RETENTION_DAYS` / `AUTH_LOG_RETENTION_DAYS` /
  `AUTH_CLEANUP_DRY_RUN`）已退役并按未知 env 忽略；运行期调整走策略中心（带 revision / 审计），不要再改部署 env。

### 2.2 命令

```bash
# 只读 dry-run（默认；--json 便于存档 / diff）
docker compose exec -e AUTH_ALLOW_OBSERVE_IN_PROD=1 backend \
  node dist/apps/cli/src/auth-session-maintenance.js --dry-run --json

# 定向核对
docker compose exec backend \
  node dist/apps/cli/src/auth-session-maintenance.js --user <uuid> --device d1_...

# 执行（必须 --yes + 目标断言）
docker compose exec backend \
  node dist/apps/cli/src/auth-session-maintenance.js \
  --apply --yes --expect-db <db-name> --expect-host <host> --json
```

### 2.3 判据

- dry-run 的 `total` / `byClientType` / `byRealm` / `byReason` 与人工核对一致；逐行摘要只含 id / user / device / clientType / realm / sessionId。
- `--apply --yes` 输出 `revoked` 数；重复执行读到空候选集（`revoked=0`）即幂等。
- `[AuthAudit] security_policy` 每受影响用户一条；Redis 删除失败只 warn，不回滚 PG。
- `--stats` 的活跃会话数下降，且没有现役合法会话被误删。

### 2.4 回滚

**没有运行时回滚**：撤销不可逆（与 `signout` 语义一致）。误操作的唯一恢复路径是数据库备份。

### 2.5 不可逆面

- `auth_refresh_token.revoked = true` 且 `revoke_reason = forceQuitOnline`；原值不保留（表无 `revoked_at` 历史列）。
- Redis `AUTH:SESSIONS:*` 删除后无法重建；用户需重新登录。
- 因此默认 dry-run、`--yes` + `--expect-db` / `--expect-host` 是仅有的防误伤手段。

## 3. Runbook C：AT key ring 轮换 {#at-rotation}

> 关键前提：**无 kid 的旧 token 只回落 current**，`PREVIOUS_KEYS` 保护不到它。
> 切换 current 之前必须先让存量 AT 都变成「带阶段一 kid」的 token。

### 3.1 阶段一：只部署 ring 代码，不换 secret

```bash
# 显式设置并写进变更单（不要留空：留空时实际生效是 default）
JWT_ACCESS_TOKEN_KID=k1
JWT_REFRESH_TOKEN_KID=r1
docker compose up -d backend
```

判据：`[AuthKeys] access.currentKid=k1 refresh.currentKid=r1`，`previousKids=-`；观察 `[AuthMetrics] jwt_kid_missing{"kind":"access"}`。

### 3.2 切换前闸

- 阶段一部署后至少等满一个 AT TTL（`JWT_ACCESS_TOKEN_EXPIRE`）。
- `jwt_kid_missing{kind=access}` 归零，或明确选择维护窗口强制所有客户端重登。
- 未归零就切 = 未带 kid 的旧 AT 全部 40101。

### 3.3 切换

```bash
# 生成新 secret（>= 32 字符随机）与新 kid（如 k2）
JWT_ACCESS_TOKEN_KID=k2
JWT_ACCESS_TOKEN_SECRET=<new-secret>
JWT_ACCESS_TOKEN_PREVIOUS_KEYS=k1:<old-secret>
docker compose up -d backend
```

判据：`[AuthKeys] access.currentKid=k2 access.previousKids=k1`；`[AuthMetrics] jwt_old_kid_used{kind=access}` 在 AT TTL 内出现并逐步归零。

### 3.4 收尾与回滚

- `jwt_old_kid_used{kind=access}` 归零（≥ AT TTL + 时钟余量）后删除 `k1` 并滚动重启；此时旧 kid 的 AT → 40101。
- **回滚**：把 `KID` / `SECRET` 指回旧 key，新 key 放进 `PREVIOUS_KEYS`，全量滚动重启；不要从 `PREVIOUS_KEYS` 删任何可能仍在被验证的 key。
- **不可逆面**：删除 previous 后无法用该 key 验签；旧 AT 会 40101（客户端刷新即可，除非 RT 也被删）。

## 4. Runbook D：RT key ring 轮换 {#rt-rotation}

> 关键前提：历史 RT 行只有在该用户刷新过一次后才变成「带阶段一 kid」的新 RT。
> RT 的切换前观察闸是 **一个 `JWT_REFRESH_TOKEN_EXPIRE`**，不是 AT TTL。

### 4.1 切换前闸

- 阶段一部署后至少等满一个 `JWT_REFRESH_TOKEN_EXPIRE`。
- `jwt_kid_missing{kind=refresh}` 归零；否则自阶段一以来未刷新过的 RT 行会在切 current 后 `missing → current(新 key)` 验签失败 → 40102，表现为一批用户被强制重登。
- 不能等满 TTL 时，明确选择维护窗口并在窗口内强制重登（清 RT 行 / 全端登出）。

### 4.2 切换

```bash
JWT_REFRESH_TOKEN_KID=r2
JWT_REFRESH_TOKEN_SECRET=<new-secret>
JWT_REFRESH_TOKEN_PREVIOUS_KEYS=r1:<old-secret>
docker compose up -d backend
```

判据：`[AuthKeys] refresh.currentKid=r2 refresh.previousKids=r1`；登录 / 刷新 / MFA verify 各走一次；`jwt_old_kid_used{kind=refresh}` 在 RT 过期窗口内归零。

### 4.3 收尾与回滚

- `jwt_old_kid_used{kind=refresh}` 归零（≥ `JWT_REFRESH_TOKEN_EXPIRE`）后删除 `r1`。
- **回滚**：同 AT —— 指回旧 key，新 key 放 `PREVIOUS_KEYS`，全量滚动重启。
- **多实例**：先把新 key 放进所有实例的 `PREVIOUS_KEYS`（current 不动）→ 全量重启 → 再切 current；不要只重启一部分就切。
- **不可逆面**：删除 previous 后，仍持有旧 kid RT 的客户端刷新会 40102（需重登）；RT 行本身不会被删除。

## 5. Runbook E：admin native 登录观察与回滚（2026-12-16 决策） {#native-observation}

### 5.1 范围与角色

- **对象**：管理员账号在 `miniapp` / `mobile-app` 的 native 登录链路（OTP → MFA → admin realm 会话、
  刷新、扫码确认）。`miniapp` 与 `mobile-app` **分别监控、分别回滚**，不把两个载体合并成一个开关。
- **观察期**：**30 天**（自上线 / 放量起算，变更单记录起止日期）。
- **owner**：**auth 后端 owner** 负责观察、周报与到期评审；值班 on-call 在阈值触发或确认事件时可执行
  对应 `(realm, clientType)` 策略停用回滚。**周报**每周输出读数、异常与处置记录。
- 关联：`mobile-app` / `admin-desktop` 标准 cap.js 与 `X-Cap-Token` 回落已实现（`c6dc774f` / 179359，
  未 push），`mobile-app` 真实设备 CAP / OPAQUE 验收仍待补；**miniapp 已随 WXWebAssembly 全量上线接入
  标准 CAP（`cap-wx`）与统一 OPAQUE**（迁移 179360；CAP 等价例外与 2027-12-31 硬门禁已移除，例外
  登记表为空），DevTools 闭环已通过，iOS / Android 真机兼容性清单仍待人工。策略停用只影响对应端，
  不把整个 realm 的 web / desktop 一起关掉（除非确认是全局安全事件）。

### 5.2 指标与默认阈值

| 指标                      | 默认阈值 / 触发条件                                           | 数据来源 / 备注                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 登录失败率                | 24h > **5%** 或高于 7 日基线 **2 倍**                         | `walnut_auth_login_attempts_total{method,realm,client_type,result}` / 登录审计；按 `(realm, clientType)` 分子分母分列                                                                                                                                        |
| 4012x 安全错误 / RT reuse | 15min > **1%** 或高于基线 **2 倍**                            | `walnut_auth_security_errors_total{code,scope}` / `walnut_auth_rt_reuse_total{client_type}` / `[AuthMetrics]` 40121–40124 / rt_reuse_detected                                                                                                                |
| MFA verify 失败率         | > **5%** 或高于基线 **2 倍**                                  | `walnut_auth_mfa_verify_total{realm,client_type,factor,result}`（factor：totp / webauthn / backup_code / unknown；失败率 = `failure / (success + failure)`）；已接线 `/auth/mfa/verify`、TOTP / WebAuthn verify 与 `/security/sensitive/verify`；无 PII 标签 |
| 人工 incident / 活跃会话  | 出现任何确认的安全事件，或人工复核发现异常活跃会话 / 设备行为 | 值班 / owner 人工记录；活跃会话按端抽样核对                                                                                                                                                                                                                  |

> 生产 Grafana / Prometheus 看板与告警规则实际接线是部署侧外部待办（指标已由 `/internal/metrics` 暴露；仓库内已提供 `deploy/monitoring/` 的 Prometheus 抓取 / 告警规则与 Grafana 看板 JSON 基线，生产实际接线仍属外部运维门禁）；30 天观察尚未上线执行。

> **观察评估是只读的，不自动晋升 enforce**（2026-12-16 运行期波次）：`PolicyCenterObservationService` /
> 纯函数 `evaluateObservationWindow` 读取 `auth.observation.thresholds` 并按窗口到期 / 到期前提醒 / 最小样本 /
> 拒绝率给出 `promotionEligible` 与原因，但不写库、不改 mode、不自动把候选观察阈值或策略晋升为 enforce；
> `POST /system/policy-center/simulate` 的 `observation` 事实样本同样只做 before / after 对比、零写入。
> 任何晋升仍必须走显式、带 `reason` / `expectedVersion` 的 mode 变更并留审计 / revision。观察阈值 observe 模式下
> 候选值只记录 `would_apply` / `would_deny`，不会改变当前生效阈值。

> 任何一项命中即按 §5.3 处置；不要等满 30 天。阈值是默认线，owner 可在周报中提出调整但需记录理由。

### 5.3 处置与回滚

1. **确认与止损**：值班先确认影响端 / realm、错误码与是否安全事件；必要时立即停用对应
   `(realm, clientType)` 策略行——在 admin 策略页或 `PATCH /system/auth/policy/:realm/:clientType/status`
   将 `status` 置为 `false`（带 `reason` 与 `expectedVersion`；写审计），拒绝该端新登录与旧 RT 刷新
   （40122）。停用后不要同时停用另一正常端；分别验证。
2. **验证回滚**：对应端登录 / 刷新被拒且其他端（admin-web / 另一 native 端）不受影响；`/auth/sessions`
   与策略审计记录可见；记录停用时间、operator、reason 与恢复时间。
3. **恢复**：确认原因消除并验证主链（登录 / 刷新 / MFA / 扫码 / 策略 / auth/permissions）后，按同一
   admin API / 策略页恢复 `status=true`；记录恢复理由与观察结论。
4. **周报与到期评审**：auth 后端 owner 每周汇总指标 / incident / 阈值命中与回滚记录；30 天观察期结束前
   给出结论（继续、延长观察或调整策略/前置条件），并同步台账与 [夜间任务留痕](../../plans/overnight-worklog.md)。
5. **多实/部署注意**：当前默认部署仍单实例；2026-12-17 已补齐多实例工程前置（CAP 共享 Redis、策略 / 设置跨实例失效、
   实例身份与心跳、socket websocket、nginx upstream / SSE、观察 CLI / 监控基线，见
   [ADR 0047](../../adr/0047-auth-multi-instance-readiness-shared-state.md) 与
   [多实例就绪清单](../../plans/auth-multi-instance-readiness.md) §13）。真实多副本拓扑 / LB `real_ip` / staging 演练 /
   30 天生产观察仍是外部发布门禁；上线前按 §13 检查单执行并留证，不在本轮声称完成。

### 5.4 不可逆面与边界

- 停用策略不会撤销已签发会话的所有历史审计，但会阻止该端后续刷新 / 新登录；受影响用户需重新走可用端或
  等恢复后重登。
- CAP 不再有等价例外：`miniapp` 已与 `admin-desktop` / `mobile-app` 一起走标准 CAP（`cap-wx` / `cap-js`）
  与 `X-Cap-Token` 回落，原等价门禁与 2027-12-31 门禁已删除（ADR 0044）；真机兼容性问题按策略行
  停用 / 通道收窄处置，不得重新引入免 CAP 或纯 JS 兜底。
- **仅 `opaque-v1` 可按 OPAQUE 读取**；缺失 metadata / 旧 `app-password-v1` / 未知格式行一律返回
  `resetRequired`（旧格式识别分支已删除，历史迁移 / 审计保留）；宽限期后的清理是运营动作（尚未执行），
  清理前用户仍可 OTP 登录并重置；回滚到旧代码不承诺恢复旧密码登录。
- 观察阈值 / 周报不替代真实安全事件响应；确认越权 / 跨 realm 泄漏按 P0/P1 立即升级并阻断。

### 5.5 Policy Center 运行期调参与观察（只读评估 / 显式晋升） {#policy-runtime-observation}

- **允许 observe 的五个 preview 族**：`auth.cleanup.retention`、`auth.observation.thresholds`、
  `auth.risk.thresholds`、`auth.session.runtime`、`auth.event-bus.tunables`。observe 期间候选值**绝不生效**，
  只记录 `would_apply` / `would_deny` 并使用代码 / 契约 fail-closed 基准；enforce（含过期 observe 自动回落
  enforce）才应用。安全族（`auth.client-policy`、`app.auth.*`、`app.global.*`、`app.functional.role`）、不变量、
  限时例外与 bootstrap 开关恒 `enforce-only`，对它们设置 observe 会被受控 40099 拒绝（库中遗留 observe 行按
  enforce 处理）。
- **排障信号**：`walnut_auth_policy_runtime_decisions_total{policy_key,version,mode,decision,reason}` 与
  `/internal/metrics`；日志 `[PolicyCenterRuntime]` 仅打印 key / version / mode / decision / reason / source
  （同元组去重，不含策略值 / PII / 密钥）。`fallback` 或 `read_failed_fallback` 增长时查 Policy Center 表 /
  读取可用性；读取失败 / 非法值 / 未知键一律回落基准值，不会放宽保留期、阈值或安全判定。
- **缓存**：进程内 2 秒短 TTL；本进程策略写入（值 / mode / rollback）立即失效，跨实例变更最多延迟 2s。
  跨进程主动失效已随 AU-18 / ADR 0047 实现：`app.setting.changed` / `auth.policy.changed` / `auth.client_policy.changed` 广播 + 重连清缓存 + 有界 TTL 兜底，并由双实例真实 PG / Redis 集成测试 `multi-instance.auth.int-spec.ts` 覆盖；实际多副本部署拓扑 / LB `real_ip` / staging 演练仍属外部发布门禁。

### 5.6 迁移与 fail-closed 语义（2026-12-17 复审修复） {#review-fix-migrations}

- **迁移 `1793620000000-SessionMaintenanceRetry`**：`auth_refresh_token` 加 `legacy_session_cleanup_pending`
  标记与部分索引 `idx_rt_legacy_cleanup_pending (created_at, id)`；只重试标记行（游标收敛 >1000 行、有限重试），
  普通 `forceQuitOnline` 撤销行不再被反复重放；DOWN 删列 / 索引。
- **迁移 `1793630000000-PolicyCenterBackfill`**：旧库启动时一次性把 16 个已迁移键从 legacy `app_setting`
  回填 `sys_policy_value`：合法旧值按 schema 归一后迁入；**畸形 JSON / 非字符串 / schema 非法旧值持久化
  `failClosedValue` 并告警**（不跳过、不阻断）；已有 `sys_policy_value` 行优先（`ON CONFLICT DO NOTHING`）；
  不删旧 `app_setting` 行；UP 幂等、DOWN no-op。
- **迁移 `1793640000000-TotpBindUnique`**：去重存量 `sys_user_mfa` TOTP 行后建部分唯一索引
  `uq_user_mfa_totp_device (user_id, type, device_id) WHERE type='totp'`；TOTP bind 并发仅一个胜者。
- **FunctionalGuard fail-closed**：迁移安全键（`app.auth.*` 等）按 Policy Center registry schema 校验完整
  auth 对象形状：缓存缺键、坏 JSON、部分对象（如 `{"authEnable":1}`）或字段非法一律 50301；通用前端
  功能键仍保持缺省放行。`APP:SETTING` 投影形状校验 + failClosed 兜底、共享投影锁、投影失败 overlay /
  广播 / 有界重试；Policy Center mode 读失败 → `readFailed` / preview 基线，simulate 非数组 / 嵌套非法
  输入 → 40099。
- **运维注意**：CAP `AUTH_CAP_TOKEN_STORE=file` 仅适用于单机，共享卷**不能**保证多副本互认（多副本必须
  `redis`）；worker 心跳看 `walnut_auth_worker_heartbeat_timestamp_seconds{worker_instance,role}`
  （缺失 / 逐 series 陈旧告警），cleanup 指标标签为 `cleanup_job`（不是 `job`）。

## 6. 统一回滚矩阵 {#rollback-matrix}

| 变更                                          | 回滚动作                                                                                                                                                                                                                                                                         | 不可逆面                                                                                                                                                        |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 准入开关（`AUTH_ADMISSION_MODE`）             | 改回 `observe` / `entry` + 限时 `AUTH_ALLOW_OBSERVE_IN_PROD=1`（env 单值加密提交）；**仅直接手动触发 Deploy（`workflow_dispatch`）并勾选 `allow_auth_observe_exemption=true`** 才放行（dev / test / stage 不需要）；仅回滚旧镜像 tag 且 env 仍 `all` / `default-deny` 不需要豁免 | 已被 40121 / 40122 拒绝的旧会话不恢复；用户换端重登或重登；观察 / entry 豁免到期必须移除，未撤回会被正常发版 preflight 拦截                                     |
| 存量会话清理 `--apply`                        | 无运行时回滚；恢复只能靠数据库备份                                                                                                                                                                                                                                               | RT 行撤销 + Redis 会话键删除，用户需重登                                                                                                                        |
| AT key ring 切 current                        | 指回旧 key，新 key 放 `PREVIOUS_KEYS`，全量滚动重启                                                                                                                                                                                                                              | 删除 previous 后旧 AT 40101                                                                                                                                     |
| RT key ring 切 current                        | 同上（RT 独立 ring）                                                                                                                                                                                                                                                             | 删除 previous 后旧 RT 40102，用户需重登                                                                                                                         |
| admin AT 内存化（3A）                         | 回退 admin 构建产物；`HAS_SESSION` 多写一个布尔无害                                                                                                                                                                                                                              | 无服务端依赖；回退后旧版会重新从 localStorage 读遗留 AT                                                                                                         |
| admin native 登录（`miniapp` / `mobile-app`） | 通过 admin 策略页 / `PATCH /system/auth/policy/:realm/:clientType/status` 停用对应 `(realm, clientType)` 策略（带 reason / expectedVersion），两端分别操作；也可用 `allowed_login_channels` 收窄登录方式；阈值 / owner / 周报见 Runbook E                                        | 停用后该端新登录 / 刷新 40122；已签发历史审计保留；不影响其他端；可重新启用恢复                                                                                 |
| 统一 OPAQUE / 旧 app 口令硬切（2026-12-16）   | 旧 `/auth/app/password/*`、旧模块 / 配置 / `@node-rs/argon2` 已删除，无运行时回滚到旧口令校验；需要回退时只能通过可用 OTP 登录 / 重置为兜底（不承诺恢复旧 Argon2 口令）；策略行 `allowed_login_channels` 可临时移除 `opaque` 通道                                                | 仅 `opaque-v1` 可读；旧 / 缺失 / 未知格式行保留为惰性残留（`resetRequired`）；旧格式识别分支删除、历史迁移 / 审计保留；宽限期后清理为运营动作；回滚不恢复旧口令 |
| 双域 / 中立 QR / 自助页                       | 策略页 / API 停用 `(app, admin-web)` 或 `(app, admin-desktop)` 策略行；或 `allowed_login_channels` 移除 `qr` / `otp` / `opaque` 收窄；角色 / 菜单与自助页可回退前端构建                                                                                                          | 旧 v1 票保持 admin-only fail-safe；停用行阻止新登录 / 刷新 40122；已签发历史审计保留                                                                            |
| 标准 CAP（desktop / mobile-app / miniapp）    | 停用对应策略行，或将 `allowed_login_channels` 移除需 CAP 的通道；策略行 `require_cap` 可显式改回 false 仅作限时灰度（需 reason / version / 审计）；miniapp 真机问题按策略行停用 / 通道收窄处置                                                                                   | 不把无 CAP 能力载体降为无门禁；miniapp CAP 等价例外与 2027 门禁已移除（例外登记表为空）；iOS / Android 真机兼容性待人工验收                                     |

## 7. 演练与留痕 {#drill}

- 每次演练记录：日期、环境、命令、`[AuthConfig]` / `[AuthKeys]` 摘要、`[AuthMetrics]` 前后计数、回滚是否验证。
- dev 环境至少完整走一遍 AT / RT 轮换（含 previous 命中与删除后拒绝）；生产只做演练过的步骤。
- 演练发现与偏差写进 [夜间任务留痕](../../plans/overnight-worklog.md) 的当日节，不新建文件。
- Runbook E（admin native 观察 / 回滚）的演练口径见 [移动端真机验收清单](../../plans/mobile-app-real-device-acceptance-checklist.md) §3；MFA verify 失败率指标 `walnut_auth_mfa_verify_total` 已上线，30 天观察尚未开始执行，生产看板 / 告警实际接线为外部待办（仓库内 `deploy/monitoring/` 基线已交付）。
