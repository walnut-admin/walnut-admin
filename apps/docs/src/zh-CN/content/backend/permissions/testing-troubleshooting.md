# 测试与故障排查

> **定位**：把权限与安全相关的测试分层、跑法和常见错误码的排查路径集中到一页，作为本章的排障入口。
> **读者**：本地/CI 跑测试、排查 401/403/406、或要给某个安全行为补测试的人。
> **权威边界**：测试目录约定、集成测试隔离与 e2e 编排以 [apps/server/AGENTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/AGENTS.md) 与 [apps/e2e/AGENTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md) 为准；接口级清单以 [ENDPOINTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/ENDPOINTS.md) 为准。本页不重复测试计划正文。

## 1. 职责 {#responsibility}

本页只做三件事：

1. 说明权限/安全相关测试放在哪一层、怎么跑。
2. 给一张「看到错误码先查哪层」的决策树。
3. 指向已有的测试真源，避免在文档里维护第二份用例清单。

## 2. 测试分层与命令 {#test-layers}

| 层               | 目录                                            | 跑法                                                                                               | 适合验证                                     |
| ---------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 纯单测           | 各 lib 的同目录 `__tests__/`                    | `cd apps/server && pnpm test`                                                                      | 解析器、Guard 分支、缓存键、策略纯函数       |
| API 回归         | `apps/server/apps/api/test/api/<模块>/`         | `cd apps/server && pnpm test`                                                                      | 端点守卫、错误码、响应壳、权限链路           |
| 集成（PG/Redis） | `apps/server/apps/api/test/integration/<领域>/` | `cd apps/server && pnpm test:integration`                                                          | RT 轮换、RLS、MFA、跨表事务                  |
| 架构漂移         | `apps/server/apps/api/test/architecture/`       | 随 `pnpm test`                                                                                     | Guard 顺序、权限覆盖、设备 ID 形态、模块边界 |
| 全链路 E2E       | `apps/e2e/`                                     | 见 [apps/e2e/AGENTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md) | 登录→刷新→权限→踢人闭环                      |

仓库根也可以用 `pnpm test` 走 Turbo；后端裸命令必须在 `apps/server/` 下跑（ConfigModule 用 `process.cwd()` 定位 env）。

> **每轮隔离（2026-12 起）**：集成 / e2e 的 globalSetup 会生成本轮 run id，建独立的 `walnut_admin_it_<runId>` PG 库，并给 Redis 用逻辑库 + `WALNUT_CACHE_IT_<runId>` 键前缀；teardown 只清理本轮库/前缀，**禁止 `FLUSHDB`/`FLUSHALL`**。因此不同 run 可以并发，但同一 run 内仍应串行；完整夹具说明见 [后端测试与夹具](../testing.md) 与 [apps/server/AGENTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/AGENTS.md)。

## 3. 覆盖矩阵 {#coverage-matrix}

| 安全域                   | 主要 spec                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登录/账号                | `test/api/auth/auth-p1.api-spec.ts`、`auth-session.api-spec.ts`、`authz-p0.api-spec.ts`、`identity-status-and-signup.api-spec.ts`、`test/api/auth/opaque/opaque-admin.api-spec.ts`、`test/api/auth/opaque/unified-opaque.api-spec.ts`、`test/api/auth/otp/otp.api-spec.ts`、`test/api/auth/otp/otp.app-realm.api-spec.ts`、`test/api/auth/qr/qr-login.api-spec.ts`、`test/api/auth/qr/qr-q3.api-spec.ts`、`test/api/auth/oauth/external-oauth.api-spec.ts`、`test/api/auth/oauth/oauth-callback.api-spec.ts`、`test/integration/auth/auth.login-chain.pg.int-spec.ts`、`libs/auth/src/modules/client/__tests__/client-context.spec.ts`、`client-policy.service.spec.ts`、`libs/auth/src/modules/admission/__tests__/auth-policy.resolver.spec.ts` |
| Token/刷新               | `test/api/auth/auth-p1.api-spec.ts`、`jwt-guard.api-spec.ts`、`auth.expiry-and-races.api-spec.ts`、`test/integration/auth/auth.refresh-token.pg.int-spec.ts`、`libs/auth/src/modules/refresh/shared/__tests__/refresh.reuse.spec.ts`、`refresh.shared.service.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 会话管理                 | `test/api/auth/auth-p1.api-spec.ts`、`libs/auth/src/modules/session/__tests__/session-management.service.spec.ts`（Round 2 本地提交 `3a3af38e` 补 `deviceName` / `lastActiveAt`，未 push）、`session.service.spec.ts`；admin `views/me/tabs/security/tab3/__tests__/session-model.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| MFA                      | `test/api/system/user/user-mfa.api-spec.ts`、`user-mfa-guard.api-spec.ts`、`webauthn-manage.api-spec.ts`（Round 2 本地提交 `3a3af38e`，未 push）、`test/integration/auth/user.mfa.pg.int-spec.ts`、`libs/identity/src/user_mfa/totp/__tests__/totp.service.spec.ts`、`libs/identity/src/user_mfa/__tests__/webauthn.manage.spec.ts`（Round 2 本地提交 `3a3af38e`，未 push）、`libs/cache/src/service/__tests__/mfa.cache.spec.ts`、admin `views/me/tabs/security/tab2/__tests__/mfa-actions.test.ts`                                                                                                                                                                                                                                              |
| 设备/请求安全            | `test/api/platform/guard-matrix.api-spec.ts`、`cap-guard.api-spec.ts`、`cap-guard-header.api-spec.ts`、`cap-throttle.api-spec.ts`、`throttle.api-spec.ts`、`test/api/security/sign-guard.api-spec.ts`、`sensitive-totp.api-spec.ts`、`mobile-app-sign.api-spec.ts`、`test/api/system/device/device-guard.api-spec.ts`、`test/integration/device/*.int-spec.ts`、`test/integration/auth/throttle.storage.int-spec.ts`（Round 2 `53fbd8c5`，未 push）、`libs/guards/src/guards/__tests__/device-id.spec.ts`（Round 2 `5bb3cba5`，未 push）                                                                                                                                                                                                          |
| 授权                     | `test/api/platform/permission-chain.api-spec.ts`、`test/api/system/role/role.api-spec.ts`、`test/api/system/menu/menu.api-spec.ts`、`test/api/auth/auth-policy-live-session.api-spec.ts`、`role-mode-matrix.api-spec.ts`、`libs/guards/src/guards/__tests__/permission.guard.spec.ts`、`roles.guard.spec.ts`、admin `store/modules/user/__tests__/user-permission.test.ts`                                                                                                                                                                                                                                                                                                                                                                        |
| 数据权限                 | `test/api/system/data-scope/data-scope-matrix.api-spec.ts`、`data-scope.api-spec.ts`、`data-scope.dept.api-spec.ts`、`test/integration/data/data-scope.rls.int-spec.ts`、`libs/system/src/data-scope/__tests__/data-scope.resolver.spec.ts`、`data-scope.service.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 审计                     | `test/api/system/logs/log-auth.api-spec.ts`、`log-operate.api-spec.ts`、`test/api/app/monitor/monitor-user.api-spec.ts`、`libs/cache/src/service/__tests__/authz.cache.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 结构漂移                 | `test/architecture/guard-order.drift.spec.ts`、`permission-coverage.drift.spec.ts`、`seed-permission-parity.drift.spec.ts`、`auth-client-policy.seed.drift.spec.ts`、`policy-center.seed.drift.spec.ts`、`env-access.drift.spec.ts`、`device-id-form.drift.spec.ts`、`repo-global.drift.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Policy Center / 配置治理 | `test/integration/system/policy-center.pg.int-spec.ts`、`test/api/app/setting/setting.api-spec.ts`、`test/api/auth/otp/otp.app-realm.api-spec.ts`、`test/api/system/data-scope/data-scope-matrix.api-spec.ts`（M10b）、`test/api/auth/wechat/wechat-login.api-spec.ts`、`libs/config/src/__tests__/env-registry.spec.ts`、`libs/config/src/__tests__/process-env.drift.spec.ts`、`libs/const/src/app/__tests__/cleanup.spec.ts`、`libs/cache/src/service/__tests__/appSettings.cache.spec.ts`                                                                                                                                                                                                                                                     |
| 客户端 / 端侧            | miniapp `apps/miniapp/src/utils/{storage,aes-gcm,storage-crypto}.test.ts`、`apps/miniapp/src/api/auth-token.test.ts`（Round 2 本地提交 `4770ca32`，未 push）；desktop `apps/desktop/src/main/deeplink.test.ts`、`apps/desktop/src/shared/deep-link-guard.test.ts`、`apps/desktop/src/preload/api.test.ts`（Round 2 本地提交 `6d9525b7`，未 push）；admin `views/qr/__tests__/qr-confirm.test.ts`、`utils/desktop/__tests__/qr-deep-link.test.ts`（Round 2 本地提交 `65936b1d`，未 push）                                                                                                                                                                                                                                                          |
| 真实场景 e2e             | `test/server-e2e/auth-permission-real-scenario.server-e2e.spec.ts`（seeded 矩阵 + 真实 HTTP / 进程）、`auth-matrix.server-e2e.spec.ts`、`auth-default-deny.server-e2e.spec.ts`；账号矩阵夹具见 [测试与夹具](../testing.md)（`developer` 账号使用 seed 角色的新最小权限矩阵：app / ops 权限 + 策略 `list`/`read`/`update`）                                                                                                                                                                                                                                                                                                                                                                                                                        |

## 4. 流程图：错误码排查决策树 {#troubleshooting-tree}

```mermaid
flowchart TD
  E["收到 401/403/406/429"] --> C{"body.code"}
  C -->|40101| A1["AT 过期或 AUTH:SESSIONS 查无<br/>（含登出/踢人/按 sid 撤会话）"]
  A1 --> A2["先 POST /auth/refresh"]
  A2 -->|刷新成功| A3["重放原请求"]
  A2 -->|40102| A4["RT 失效：重新登录"]

  C -->|40102| B1["RT 行不存在/过期/设备或 sid 不匹配<br/>或旧 jti 在 reuse 宽限期内"]
  B1 --> B2["检查 RT_JTI cookie / x-refresh-token / body.refreshToken<br/>必要时重新登录"]

  C -->|40105| D1["无权限：权限串不匹配 / visitor 写动作<br/>/ VisitorDeny / 数据权限天花板"]
  D1 --> D2["重拉 GET /auth/permissions"]
  D2 -->|仍 40105| D3["核对菜单 meta.permission 与装饰器需求串<br/>前后端共用 @walnut/contract 同一 matcher<br/>支持授予侧前缀通配（system:user:* / art.*）"]

  C -->|40106| F1["角色不满足 / SWITCH 数组+and / 非 root-developer"]
  F1 --> F2["核对 AT 的 currentRoleName 与 @HasRole 参数"]

  C -->|40115| G1["第二因子未证明"]
  G1 --> G2{"账号已配置 MFA？"}
  G2 -->|否| G3["走首次绑定：generate/bind 或 webauthn register<br/>成功后 POST /auth/mfa/verify"]
  G2 -->|是| G4["输入 TOTP/WebAuthn 码<br/>调 system 的 verify 端点"]
  G4 -->|换绑被拒| G5["先在本设备完成一次真实因子验证"]

  C -->|40120| H1["授权版本落后"]
  H1 --> H2["强制 POST /auth/refresh"]
  H2 --> H3["重拉 GET /auth/permissions"]
  H3 -->|反复 40120| H4["查角色/状态是否被高频 bump<br/>看 [AuthzMetrics] staleRate"]

  C -->|40121| H5["端不匹配"]
  H5 --> H6["核对请求 clientType / AT.ct / 会话记录<br/>始终 enforce：换正确的端重新登录"]

  C -->|40122| H7["端不被允许 / 策略不允许"]
  H7 --> H8["登录入口白名单或载体能力不允许（OPAQUE / OTP 放行四端，四端均具备 opaqueClient；OAuth 仅 Web / 桌面）<br/>或策略 status=false / allowed_login_channels 不允许 / 策略读失败"]

  C -->|40123| H9["会话绝对过期"]
  H9 --> H10["滑动 TTL 不能再续，重新登录"]

  C -->|40124| H11["RT 重用"]
  H11 --> H12["该设备全部会话已被撤销<br/>查 [AuthMetrics] rt_reuse_detected，重新登录"]

  C -->|40605| I1["DEVICE_ID cookie / x-device-id 缺失或形态非法"]
  I1 --> I2["前端 40605 自愈：POST /system/device/initial"]

  C -->|40606 / 40607| J1["设备锁定 / 封禁"]
  J1 --> J2["管理端 PATCH /system/device/:id/unlock|unban"]

  C -->|40667| K1["风控不可用且命中凭据面 fail-close"]
  K1 --> K2["查 Risk 服务、deviceId、risk.sensitivity 清单"]

  C -->|40112 / 40113| L1["签名无效 / 签名过期"]
  L1 --> L2["重新握手 /security/sign/initial + aes-key<br/>检查 nonce、timestamp、UA"]

  C -->|42900| M1["限流"]
  M1 --> M2["看 Retry-After；OTP 的 tracker 是 identifier:ip"]
```

## 5. 常见排查点 {#common-checks}

| 现象                                 | 先看哪里                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 登录返回 40103，但用户名密码确认正确 | OPAQUE 是否已有 `user_identity(type=password, purpose=login)` 且 `metadata.format='opaque-v1'`、`GET /auth/opaque/user/status` 为 `usable=true`（`resetRequired=true` 表示缺失 metadata / 旧 `app-password-v1` / 未知格式 / 停用 / 未验证，需 OTP 重置；旧格式识别分支已删除）；`AUTH:OPAQUE_STATE` 是否 30 秒过期；统一 OPAQUE 是否用 canonical `userName` finish；OTP 是否走了 `newUserSignup` |
| 登录返回 40137 或跨域扫码 40054      | 40137 是通道 / 载体静态允许域不匹配（OPAQUE / OTP 双域后少见，策略收窄应 40122）；40054 是 QR 确认端 realm 与票快照 / 同域矩阵不匹配（admin 会话不能确认 app 票，反之亦然；旧 v1 票 admin-only）；按中立票 / allowedRealms 检查                                                                                                                                                                  |
| 刷新一直 40102                       | `auth_refresh_token` 是否有未撤销现役行；`session_id` 与 RT JWT 的 `sid` 是否一致；是否漏回种新 jti；旧 jti 是否已超过 reuse 宽限期（超过应看到 40124）                                                                                                                                                                                                                                          |
| 刷新返回 40124                       | 旧 jti 在轮换后被重放；该设备会话已被撤销。检查客户端是否多标签/多实例共享了同一 jti，查 `[AuthMetrics] rt_reuse_detected` 与异常 IP                                                                                                                                                                                                                                                             |
| 刷新/请求返回 40121                  | 请求声明的 `clientType` 与 RT 行/会话记录不一致；K6 起无条件拒绝（share_token 是唯一放行腿）                                                                                                                                                                                                                                                                                                     |
| OPAQUE / OAuth 登录返回 40122        | 该端不在入口白名单 / 能力闸：OPAQUE 与 OTP 放行四端（四端均具备 `opaqueClient`）；Google / Gitee / GitHub 仅允许 `admin-web` / `admin-desktop`；也可能是策略 `status=false` / `allowed_login_channels` 收窄 / 读失败 fail-closed                                                                                                                                                                 |
| `GET /auth/sessions` 看不到某会话    | 只列 `revoked=false` 现役行；已登出/被踢/绝对过期的行不在列表；`current` 由本次 AT 的 `sid` 归一化比较                                                                                                                                                                                                                                                                                           |
| 按 sid 踢人返回 40401                | sid 不属于当前用户，或已不是现役行；列表接口返回的 `sid` 是 PG uuid 形态，会话键比较时归一化                                                                                                                                                                                                                                                                                                     |
| 权限刚改完仍能访问                   | 旧 AT 的 `av` 是否还没刷新（40120 通道）；`AUTH:USER:AUTHZ:<user>:<av>` 是否仍是旧快照；两者不是同一层                                                                                                                                                                                                                                                                                           |
| 改 `app.functional.role` 后要求重登  | 不应发生：AUTHZ-02 只清 `AUTH:USER:AUTHZ:*`、不 INCR 版本；如果客户端被踢，查是否误走了角色变更/改密路径；该键 2026-12-16 起权威存储在 Policy Center `sys_policy_value`，应经 Policy Center 更新（通用 `/app/setting` 写迁移键返回 40000）                                                                                                                                                       |
| 策略页保存返回 40003                 | 乐观锁版本冲突：`expectedVersion` 已被其他会话更新；页面刷新后重试，并核对 `reason` 仍有效（4..200 字符）                                                                                                                                                                                                                                                                                        |
| 策略页显示只读 / 看不到编辑按钮      | visitor-only 页面门禁（策略端点在服务端全挂 `VisitorDeny`）；或账号缺少 `system:auth:policy:update`（admin 角色只读 list/read，developer 才有 update）                                                                                                                                                                                                                                           |
| 角色已移除但 `@HasRole` 仍通过       | 确认 effectiveRoleMode（COMBINE/SWITCH）；RoleGuard 已走 `AuthorizationProvider` 的 effective 快照，SWITCH 只看当前角色（AUTHZ-01）                                                                                                                                                                                                                                                              |
| visitor 能调用写接口                 | 检查 effective 集合是否只有 visitor；COMBINE 含业务角色时写权限来自业务角色（预期）；只有 visitor 时 `PermissionGuard` 白名单外一律 40105                                                                                                                                                                                                                                                        |
| visitor 看不到某些页面               | 页面来自 `status=true && show=true` 的本 realm 菜单；隐藏菜单（`show=false`）不下发，SWITCH 当前业务角色不触发 visitor 放大                                                                                                                                                                                                                                                                      |
| 数据权限看不到本部门数据             | `sys_user.dept_id` 是否为空；角色档位是 DEPT 还是 DEPT_AND_CHILD；部门子树 CTE 是否包含自身                                                                                                                                                                                                                                                                                                      |
| 接口 200 但列表为空                  | 是否 RLS `anonymous`（事务没写设置）；是否应用层谓词空集；查 `sys_log_operate` 的请求                                                                                                                                                                                                                                                                                                            |
| MFA 换绑 40115                       | 本设备是否有 `AUTH:MFA:VERIFIED` 或 trusted；首次开启是否已产生 ticket                                                                                                                                                                                                                                                                                                                           |
| 风控偶发 40667                       | 是否在 `risk.sensitivity.ts` 的 fail-close 清单；deviceId / Risk 评估是否异常                                                                                                                                                                                                                                                                                                                    |

## 6. 测试覆盖入口 {#test-entry}

- 接口矩阵与每段测试策略：[`ENDPOINTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/ENDPOINTS.md)。
- 已知缺陷与裁决：[`DESIGN-ISSUES.md`](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/apps/api/test/api/DESIGN-ISSUES.md)。
- 后端测试目录约定：[apps/server/AGENTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/server/AGENTS.md) 的「测试」节。
- E2E 编排、端口与安全闸：[apps/e2e/AGENTS.md](https://github.com/walnut-admin/walnut-admin/blob/main/apps/e2e/AGENTS.md)。
- 测试体系决策：[ADR 0015](../../adr/0015-testing-strategy.md)、[ADR 0016](../../adr/0016-validation-strategy.md)。

## 7. 关联 ADR 与计划 {#related}

- [ADR 0015：测试策略](../../adr/0015-testing-strategy.md)、[ADR 0016：验证策略](../../adr/0016-validation-strategy.md)。
- [后端多端认证与权限升级计划](../../plans/auth-multi-client-upgrade-plan.md) §3.5 验收与 §4 表变更 —— 新增断言时以计划里的判据为准。
- **Round 2 本地提交 / 边界（2026-12-16 更新，未 push）**：Device / Sign / MFA / Risk 的 deviceId 已走统一 helper，**CAP / Lock 已由 Round 2 本地提交 `5bb3cba5` 改走 `resolveGuardDeviceId`**（浏览器只认签名 cookie、原生端按 AT `ct` 回落 `x-device-id`，未登录 / 非法声明回落 `admin-web` 最严档位；`AU-05` 关闭，未 push）；Risk / Lock 没有端级档位。策略表 CRUD API、admin 配置页、会话管理 UI（含设备名 / 最后活跃）、MFA 管理 UI（含 WebAuthn 列表 / 解绑）与 admin 通配匹配均已落地；剩余 UI / 能力缺口见 [遗留台账](../../plans/auth-module-audit-2026-12-15-ledger.md)（TOTP 重显二维码 / 备用码 AU-09）。socket 主动断开已落地（`AUTH_SESSION_REVOKED` / `AUTH_AUTHZ_VERSION_BUMPED` 事件），R3-B1 跨实例事件总线 + reconcile 已完成；P1-9/P1-10 与 P2 授权抽象已收口；K7a/K7b/K7c 已完成（K7c 为自动化，真机证据待补），`admin-mobile` 已完全移除。2026-12-15 审计新增/扩展的边界 API spec、架构 drift spec 与真实场景 server-e2e 已进入 `test:security` / `pnpm test` 覆盖面（详见[评审快照](../../review/backend/auth-module-audit-2026-12-15.md)与[实施报告](../../reports/auth-module-audit-2026-12-15-implementation.md)）。负向用例按计划 §3.2.4/§3.3 已登记的边界写。
- **2026-12-16 实现与文档**：ADR 0043（双域 / 统一 OPAQUE / 中立 QR）、ADR 0044（标准 CAP / `X-Cap-Token` / miniapp WXWebAssembly 全量接入）、ADR 0045（Policy Center v1 后端 / 策略中心）、ADR 0046（env / config 治理）与 [决策记录](../../plans/auth-module-audit-2026-12-15-decisions.md)（O-01..O-12）已登记；Round 2 本地提交（`5bb3cba5..65936b1d`）与 P0–P3 / CAP / P2 客户端实现（本地分支已分多批提交，未 push；实现批次 `55c65056..cef6ef77`，其后含清理、文档与 miniapp / Policy Center / env 新波次，详见 git log）。**新波次关键测试面**：`policy-center.seed.drift.spec.ts`、`env-registry.spec.ts`、`env-access.drift.spec.ts`、`policy-center.pg.int-spec.ts`、`app.setting.int-spec.ts`、`unified-opaque.api-spec.ts`、miniapp `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e（DevTools / 真实后端闭环，未覆盖 iOS / Android 真机）。最终清理：`LoginChannel.APP_PASSWORD` 移除（历史审计 `password` 值保留）、`MePermissions` / 偏好与 OPAQUE 改密权限点移除并清理 seed 授权、CI app-password e2e step 移除、`AuthCapabilitiesController` 使用精确 `/auth/capabilities` 前缀。既有门禁通过：服务端 unit / architecture 313 文件 / 3113 通过 + 2 跳过、contract 153、`@walnut/client` 93、admin 254、mobile-app 205、miniapp 431、desktop 185、全仓 `types:check` 25/25、选定 PG/Redis API 规格（含 `cap-guard-header` 5/5）、OpenAPI 校验、contract routes / permissions / i18n、boundaries、`lint:seed` / lockfile / syncpack / secrets 与文档门禁。**未重跑**全量服务端 integration、未做 miniapp iOS / Android 真机与真实设备 mobile CAP / OPAQUE、未做旧行宽限期清理 / 生产看板告警接线 / `prepush` / push，不声称这些已完成；新波次 `auth-manifest` / OpenAPI / api-types 由集成批次统一重生成。
