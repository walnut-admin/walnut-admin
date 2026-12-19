# ADR-0044: 原生 / 桌面端 CAP 策略与小程序 WXWebAssembly 过渡门禁

**Date:** 2026-12-16
**Status:** Accepted

> **2026-12-16 最终实现追记**：Decision 3 的 2027 过渡门禁与 CAP 等价例外已随 miniapp
> WXWebAssembly 全量上线**移除**，例外登记表当前为空；`miniapp` 已具备 `capSolver:'cap-wx'` /
> `opaqueClient:true` 并使用标准 CAP 与统一 OPAQUE。标题保留历史命名；真机 iOS / Android 兼容性
> 仍未验证，保留人工检查清单。

## Context

当前 CAP 只有 `admin-web` 具备标准 cap.js 求解能力：`CLIENT_PROFILES` 中 `admin-desktop`、
`mobile-app`、`miniapp` 的 CAP 求解器均为 `null`。为了在不降低安全下限的前提下放行管理员在
原生载体的登录，服务端在 `auth-admission-overrides.ts` 维护了按端点 + 声明端收窄的静态例外
（`adminNativeOnly + requiresSignAndMfa`、设备已验证 + admin 策略 + sign/MFA 等价门禁，
owner / expiresAt 登记），不是「按 app 档位免 CAP」。

但这套等价门禁是过渡方案：

- `mobile-app` 的 WebView 与 `admin-desktop` 的 Chromium 渲染层具备标准 `WebAssembly` /
  WebCrypto，可以接入与 admin-web 相同的标准 cap.js，不再需要静态 native 例外。
- 原生 / 桌面端没有浏览器 cookie jar 时，CAP token 当前只通过签名 cookie `CAPJS_TOKEN`
  传递与校验；`CapGuard` 只读 cookie，非浏览器端需要显式、受控的 token 传输回落。
- `miniapp` 运行期没有标准 `WebAssembly`（只有 `WXWebAssembly`），且不能直接运行 cap.js
  widget（依赖 DOM / Custom Elements / Worker / Blob URL / `crypto.subtle` 等）。小程序
  的 CAP 与 OPAQUE 能力都要等 `WXWebAssembly` 真机验证；验证前不能按 app 档位直接免 CAP。

2026-12-16 独立 spike 在 DevTools（SDK 3.18.2）与 Node 模拟中验证了小程序路径加载
`cap_wasm_bg.wasm` 求解 `solve_pow`、以及 `@serenity-kit/opaque` 的完整注册 / 登录基础协议
（含 `externref` 表、内存增长到 65.2 MiB、sessionKey 一致）；**iOS / Android 真机、低版本
基础库、真实 HTTP 联调与性能 / 内存压力尚未验证**。证据与适配清单见
[小程序 WXWebAssembly 承载标准 CAP / OPAQUE 的可行性 spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)。

## Decision 1: mobile-app 与 admin-desktop 接入标准 cap.js

- `mobile-app` 与 `admin-desktop` 的载体能力声明为标准 cap.js 求解器（`capSolver: 'cap-js'`），
  按与 `admin-web` 相同的挑战 / 求解 / 校验流程完成 CAP；不再长期依赖 native CAP 例外。
- 策略层面由 `capSolver` 能力与 `(realm, clientType)` 策略共同决定 `requireCap`：载体具备
  cap.js 能力且策略要求时，登录 / 刷新必须完成 CAP；若策略 `requireCap=true` 而载体不具备
  CAP 能力，服务端按 fail-closed 拒绝签发（40122），不发放无法履行义务的会话。
- 标准 CAP 在 `mobile-app` / `admin-desktop` 稳定后，删除对应端在静态 override 表中的
  native CAP 例外；保留期间仍按 owner / expiresAt 管理，不得静默续期。
- 过渡期策略先以 `require_cap=false` 灰度，客户端与验证通过后再切 `true`；支持按策略行
  回滚到关闭态，但不得把无 CAP 能力载体降成「无门禁」。

## Decision 2: CAP token 采用 cookie 优先、`X-Cap-Token` header 回落

- `POST /security/cap/redeem` 仍返回 token；浏览器 / 桌面 Web 载体继续使用签名 cookie
  `CAPJS_TOKEN`（cookie 优先，不改浏览器路径与错误码）。
- 无 cookie jar 的载体（非浏览器 / 原生 / 需要 header 传输的客户端）保存 token 并在请求头
  `X-Cap-Token` 携带；`CapGuard` 按「cookie 优先 → `X-Cap-Token` 回落」读取，回落仅在载体
  能力 / 声明端匹配时接受，不把裸 header 变成绕过签名 cookie 的通用通道。
- CAP 校验结果缓存键继续绑定 `deviceId` + token 摘要；不得用伪造 `DEVICE_ID` 或跨端自报
  绕开设备 / 声明校验；失败仍返回既有受控错误（40111 / 40116 / 40117），不新增语义重叠错误码。
- 配套的 `CapGuard` 设备解析与原生端 `x-device-id` 回落按统一 helper 处理（见 2026-12-16
  Round 2 本地提交 `5bb3cba5`，已本地提交、未 push；CAP / Lock 的原生 deviceId 读取已不再只认 cookie）。

## Decision 3: miniapp 经 WXWebAssembly 全量接入标准 CAP 与 OPAQUE（原过渡门禁已移除）

> 2026-12-16 最终实现更新：原决策要求 miniapp 在真机验证前保持 `capSolver=null`、OTP-only 并保留
> `owner=auth-backend-owner` / `expiresAt=2027-12-31` 的等价例外；该过渡安排已被全量上线取代。

- miniapp 通过 WXWebAssembly 适配层接入**标准 CAP**（`capSolver:'cap-wx'`，cap-wasm 二进制 + 路径
  加载 glue）与**统一 OPAQUE**（`opaqueClient:true`，OPAQUE WASM / glue 经
  `apps/miniapp/scripts/extract-wasm-assets.ts` 构建期抽取到 `src/assets/wasm`，不内联 base64）；
  统一 OPAQUE 登录 / 用户端点接受 miniapp，密码登录 / 设置 / 修改 UI 与强度检查已落地。
- `auth-admission-overrides.ts` 中 miniapp CAP 等价例外、`WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL`
  硬门禁常量与相关 env / overrides 已删除；例外登记表为空；迁移
  `1793600000000-EnableMiniappWasmCapOpaque` 完成能力 / 策略切换；不再保留 2027-12-31 到期门禁。
- `auth-request-origin.guard.ts` 新增对原生载体的豁免：小程序请求的 `Referer` 固定为
  `servicewechat.com`，不能按浏览器 Origin/Referer 语义误拒；豁免按服务端声明的载体识别，
  不开放浏览器跨站面。
- legacy 微信入口保持默认关闭（`app.auth.wechat.authEnable=0`）；OTP 仍是 miniapp 可用通道。
- 真机 iOS / Android、低版本基础库与真实内存 / 耗时压力尚未验证；DevTools 闭环与自动化通过不等同
  真机通过，发布前仍按人工兼容性清单验收。

## Decision 4: WXWebAssembly spike 结论与上线验证门槛

- 已确认的事实（DevTools + Node 模拟）：cap.js widget 原样不可行；`cap_wasm_bg.wasm` 可通过
  路径加载并正确求解 `solve_pow`（与 Node 向量一致）；`@serenity-kit/opaque` 的注册 / 登录
  基础协议、`externref` 表与参数、内存增长到 1043 页（65.2 MiB）在 DevTools 上可运行；
  两者都需要小程序适配层（路径加载、`{instance,module}` 归一化、同步随机数池、构建期提取
  wasm / 剥离内联 base64、包体门禁）。
- **上线验证口径（2026-12-16 最终实现）**：以 DevTools 闭环与自动化作为全量上线门槛 —— 已通过
  unit 512/51 files、production build（主包 1688.4 KB / 2048.0 KB）、automator 既有 e2e 10/10、
  真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e 1/1（覆盖 cap-wx 能力、CAP token 缓存命中、
  OTP 登录、OTP 重认证后设置密码、OPAQUE 登录、refresh 轮换、旧口令拒绝、改密与新口令登录），
  控制台 0 error。DevTools 当前构建无 `selectComponent('.page-shell')`，QR 入口以能力声明 +
  既有 mock 扫码页 automator 验证。
- **仍未验证 / 不声称**：iOS / Android 真机上的 `reference-types` / `externref`、低版本基础库、
  Argon2 65 MiB 内存与耗时 / ANR 风险、真实设备冷启动 / 前后台切换与随机池耗尽恢复；真机
  兼容性人工检查清单保留。真机失败或风险不可接受时按既定策略回退（策略行停用 / 通道收窄 /
  必要时恢复 OTP-only），不把 DevTools 结果当作线上真机验收。
- 原「回退为 OTP-only + 现有 CAP 等价门禁」的过渡兜底已随例外拆除而不再现役；若真机出现阻断性
  兼容问题，需由所有者重新决策过渡方案，不得用纯 JS OPAQUE / 免 CAP 作为捷径。

## Alternatives considered

- **继续为 mobile-app / admin-desktop 保留 native CAP 例外**。实现最省事，但例外表会长期
  存在且覆盖具备标准 WASM 的载体，安全评审面随端 / 域组合扩大；管理员 / 普通用户在这些端上
  始终缺少与 admin-web 同等的标准 CAP 证明。选择接入标准 cap.js 并清理例外。
- **CAP token 只走 cookie，要求原生端实现 cookie jar**。会强迫非浏览器载体维护不完整的
  cookie 语义并引入新的存储 / 传输复杂度；或迫使服务端为原生端放宽校验。选择 cookie 优先 +
  `X-Cap-Token` 受控回落。
- **CAP token 只走 header / 全局移除 cookie**。会改变 admin-web / desktop 既有浏览器路径、
  签名 cookie 语义与错误码分布，回归面大；保留 cookie 优先、header 仅作非浏览器回落。
- **让 miniapp 直接运行 cap.js widget**。widget 依赖 DOM / Custom Elements / Shadow DOM /
  Blob URL Worker / `fetch` / `new Function` / `crypto.subtle`，小程序 AppService 无这些能力，
  不可行；必须写小程序适配层。
- **为 miniapp 用纯 JS SHA-256 或纯 JS OPAQUE 兜底并立刻开放**。纯 JS OPAQUE 与标准实现
  不可互通且性能差；用慢速纯 JS 兜底替代真机验证会把体验与不可用风险留到线上。保持
  OTP-only 与等价门禁，等真机数据。
- **对 miniapp 免除 CAP（按 app 档位直接放行）**。会让无 CAP 能力载体绕开人机验证，且与
  admin native 等价门禁的既有安全要求冲突；已明确拒绝。

## Consequences

- 正面：`mobile-app` 与 `admin-desktop` 可接入与浏览器一致的标准 CAP，管理员 / 普通用户
  不再依赖长期例外；CAP token 传输对浏览器与非浏览器载体都有受控路径；miniapp 经 WXWebAssembly
  全量接入标准 CAP 与 OPAQUE，四端能力统一，过渡例外表清空。
- 负面：移动端与桌面端需要集成 cap.js 求解器、处理 WebView / Chromium 兼容与性能；
  `X-Cap-Token` 回落增加 Guard 读取分支与防伪装测试；miniapp 引入 WASM / 包体与适配层维护成本；
  真机验证（性能、内存、低版本基础库）仍可能暴露 DevTools 未覆盖的问题，人工兼容性检查未完成。
- 中性：`capSolver` 能力声明进入 contract 与策略解析，与 `requireCap` 解耦；客户端可将
  CAP 求解成功 / 失败纳入既有 40111 / 40116 / 40117 处理；CAP token 服务端存储已支持
  `AUTH_CAP_TOKEN_STORE=file | redis`（多副本显式切共享 Redis、GETDEL 一次性消费、fail-closed，
  默认 `file` 保持单实例，见 [ADR 0047](./0047-auth-multi-instance-readiness-shared-state.md)）。
- 约束：无 CAP 能力且策略 `requireCap=true` 时必须 fail-closed 拒签；`X-Cap-Token` 回落
  不得绕过声明端 / deviceId 校验；miniapp 不再享有 CAP 等价例外，其 CAP / OPAQUE 与其它端
  走同一标准链路；不得用纯 JS 方案或免 CAP 作为真机问题的捷径。
- 实施状态（2026-12-16，最终实现记录）：**标准 CAP 与 `X-Cap-Token` header 回落已落地**
  （本地分支 `feat/auth-module-audit` 已本地提交，2026-12-17 收口共 26 个 commit `eb8ee611..b34d55f5`，未 push；实现批次 `55c65056..cef6ef77`，
  其后含清理与文档提交，详见 git log）：
  - contract `CLIENT_CAPABILITIES` 中 `admin-desktop` / `mobile-app` 的 `capSolver` 为 `'cap-js'`，
    `miniapp` 随后随全量上线改为 `'cap-wx'`（原过渡期 `null` 已被取代）；迁移
    `1793590000000-EnableStandardCapForDesktopMobile` 将 desktop / mobile 的 admin / app 四行
    `require_cap` 归一为 `NULL`（继承 `capSolver='cap-js'` 默认 `require_cap=true`），
    `admin-web` 默认 true、`miniapp` 全量上线后按 `cap-wx` 走标准 CAP 默认 `require_cap=true`。
  - `CapGuard` 实现 cookie 优先 + `x-cap-token` header 回落：header 只在载体具备 CAP 能力 /
    声明端有效且设备可解析时接受（预认证还需可信设备或 `@NativePreAuth` + verified device）；
    校验共用同一缓存 / 锁 / deviceId 绑定；畸形 token `40111`、缺凭据 / 需交互 `40116` / `40117`。
  - `mobile-app` 自托管 cap.js widget / WASM 资产、内存 token、单飞求解与 40111/40116/40117
    重试；`admin-desktop` 通过 loopback 加载 admin dist 的 cap.js 并使用 cookie；两端原有
    admin-native CAP 等价例外已删除。
  - **miniapp 全量上线（2026-12-16 新波次；已随 2026-12-17 收口 26 个本地提交提交，未 push）**：contract `CLIENT_CAPABILITIES` 将
    `miniapp` 设为 `capSolver:'cap-wx'`、`opaqueClient:true`；标准 CAP WASM 与 OPAQUE WASM / glue
    经 `apps/miniapp/scripts/extract-wasm-assets.ts` 资产抽取落地（`src/assets/wasm`）；
    `CapGuard` 支持 cap-wx 求解 token 与缓存命中；统一 OPAQUE 登录 / 用户端点接受 miniapp；
    miniapp 密码登录 / 设置 / 修改 UI 与强度检查落地；迁移 `1793600000000-EnableMiniappWasmCapOpaque`；
    删除 miniapp CAP 等价例外、`2027-12-31` 门禁常量 / env / overrides，例外登记表为空；
    `auth-request-origin.guard.ts` 为原生载体增加 servicewechat.com Referer 豁免。
  - 验证：DevTools 闭环通过（unit 512/51 files、production build 主包 1688.4 KB / 2048.0 KB、
    automator 既有 e2e 10/10、真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e 1/1 覆盖 cap-wx
    能力 / CAP token 缓存命中 / OTP 登录 / OTP 重认证设密 / OPAQUE 登录 / refresh 轮换 / 旧口令拒绝 /
    改密 / 新口令登录；console 0 error；DevTools 无 `selectComponent('.page-shell')`，QR 入口由能力
    声明 + 既有 mock 扫码页 automator 覆盖）；**2026-12-17 最终验证**：miniapp 端测试与构建通过
    （`pnpm --filter @walnut/miniapp test` 530 用例、最终构建主包 1.67 MB，含 `pages/legal` 与资料年龄；
    真后端 auth-wasm e2e 1/1 41.46s、0 console errors、9 截图；证据在 gitignored
    `verification-artifacts/2026-12-17-auth-closure/miniapp/`，逐项见
    [三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md) §8）；仍未完成 miniapp
    iOS / Android 真机兼容性 / 低版本基础库 / 性能内存与真实设备 mobile CAP 验收（AU-22 人工发布门禁）。
  - 其余多实例 / 发布边界以 [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md)
    与 [Auth 多实例就绪评估](../plans/auth-multi-instance-readiness.md) 为准。

## Related

- [小程序 WXWebAssembly 承载标准 CAP / OPAQUE 的可行性 spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)
  — DevTools / Node 证据、适配清单与真机待验证项
- [Auth realm 隔离与能力矩阵统一设计](../plans/auth-realm-capability-unification-plan.md) — 能力矩阵与
  原生 CAP 接入计划
- [ADR 0043 Auth realm 隔离与能力矩阵统一](./0043-auth-realm-capability-unification-and-unified-opaque.md)
- [ADR 0045 内部有类型策略 / 能力中心演进](./0045-internal-typed-policy-center-evolution.md)
- [设备与请求安全](../backend/permissions/request-security.md) — CAP Guard、token、风险与失败码
- [认证运维 Runbook](../backend/permissions/runbook.md) — 观察与回滚流程
- [Auth 多实例就绪评估清单](../plans/auth-multi-instance-readiness.md) — CAP token 存储的多实例边界
