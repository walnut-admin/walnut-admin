# ADR-0044: 原生 / 桌面端 CAP 策略与小程序 WXWebAssembly 过渡门禁

**Date:** 2026-12-16
**Status:** Accepted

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
  Round 2 本地提交 `5bb3cba5`，未 push；CAP / Lock 的原生 deviceId 读取已不再只认 cookie）。

## Decision 3: miniapp 保留带 owner / expiry 的 CAP 等价门禁，直至真机验证完成

- 在 `WXWebAssembly` 真机验证通过并完成小程序 CAP 适配前，`miniapp` 保持
  `capSolver = null`：不要求也不会完成标准 CAP，但**不得免门禁**——保留现有 admin-native
  等价门禁（设备已验证 + 风险评分 + 请求签名 + MFA / admin 策略要求），以显式例外登记在
  `auth-admission-overrides.ts`。
- 该例外的 owner 为 **auth 后端 owner**，`expiresAt` 为 **2027-12-31**；到期前必须由 owner
  复核：若真机验证通过则接入兼容 CAP 并清理例外；若未通过则按决策记录续期 / 调整为明确的
  过渡期限，不得静默续期或删除门禁。
- 小程序在验证完成前隐藏密码登录 / 设置入口，保持 OTP-only（+ legacy 微信默认关闭）；其
  CAP / OPAQUE 的开启都以真机验收为前置，不由其他端的能力提升自动推断。

## Decision 4: WXWebAssembly spike 结论与真机验收门槛

- 已确认的事实（DevTools + Node 模拟）：cap.js widget 原样不可行；`cap_wasm_bg.wasm` 可通过
  路径加载并正确求解 `solve_pow`（与 Node 向量一致）；`@serenity-kit/opaque` 的注册 / 登录
  基础协议、`externref` 表与参数、内存增长到 1043 页（65.2 MiB）在 DevTools 上可运行；
  两者都需要小程序适配层（路径加载、`{instance,module}` 归一化、同步随机数池、构建期提取
  wasm / 剥离内联 base64、包体门禁）。
- 尚未验证：iOS / Android 真机上的 `reference-types` / `externref`、低版本基础库、Argon2
  65 MiB 内存与耗时 / ANR 风险、真实后端 HTTP 联调、冷启动 / 前后台切换与随机池耗尽恢复。
  真机验证通过前，不把 DevTools 结果当作线上验收，也不把小程序纳入标准 CAP / OPAQUE 的
  必需路径。
- 若真机验证失败或风险不可接受：**回退为小程序 OTP-only + 现有 CAP 等价门禁**（owner /
  expiry 按决策执行），不硬推小程序原生 OPAQUE / 纯 JS 实现；后续是否改走其他方案另立评估。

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
  不再依赖长期例外；CAP token 传输对浏览器与非浏览器载体都有受控路径；小程序有明确的过渡
  门禁、owner、到期复核与失败回退，不把未验证能力写成已验收。
- 负面：移动端与桌面端需要集成 cap.js 求解器、处理 WebView / Chromium 兼容与性能；
  `X-Cap-Token` 回落增加 Guard 读取分支与防伪装测试；小程序在真机验证前仍只支持 OTP，
  CAP / OPAQUE 相关能力受限；真机验证（性能、内存、低版本基础库）可能推翻小程序路线。
- 中性：`capSolver` 能力声明进入 contract 与策略解析，与 `requireCap` 解耦；客户端可将
  CAP 求解成功 / 失败纳入既有 40111 / 40116 / 40117 处理；`cap.js` token 服务端存储当前仍为
  单实例（多实例按所有者决策延后，见多实例就绪评估）。
- 约束：无 CAP 能力且策略 `requireCap=true` 时必须 fail-closed 拒签；`X-Cap-Token` 回落
  不得绕过声明端 / deviceId 校验；小程序等价门禁必须登记 owner / expiresAt 并由 CI 检查
  过期；不得用纯 JS 方案或免 CAP 作为未通过真机验证的捷径。
- 实施状态（2026-12-16，最终实现记录）：**标准 CAP 与 `X-Cap-Token` header 回落已落地**
  （本地分支 `feat/auth-module-audit` 已分多批提交，未 push；实现批次 `55c65056..cef6ef77`，
  其后含清理与文档提交，详见 git log）：
  - contract `CLIENT_CAPABILITIES` 中 `admin-desktop` / `mobile-app` 的 `capSolver` 为 `'cap-js'`，
    `miniapp` 为 `null`；迁移 `1793590000000-EnableStandardCapForDesktopMobile` 将 desktop / mobile
    的 admin / app 四行 `require_cap` 归一为 `NULL`（继承 `capSolver='cap-js'` 默认 `require_cap=true`），
    `admin-web` 默认 true、`miniapp` 默认 false。
  - `CapGuard` 实现 cookie 优先 + `x-cap-token` header 回落：header 只在载体具备 CAP 能力 /
    声明端有效且设备可解析时接受（预认证还需可信设备或 `@NativePreAuth` + verified device）；
    校验共用同一缓存 / 锁 / deviceId 绑定；畸形 token `40111`、缺凭据 / 需交互 `40116` / `40117`。
  - `mobile-app` 自托管 cap.js widget / WASM 资产、内存 token、单飞求解与 40111/40116/40117
    重试；`admin-desktop` 通过 loopback 加载 admin dist 的 cap.js 并使用 cookie；两端原有
    admin-native CAP 等价例外已删除；`miniapp` 仅保留带硬门禁常量
    `WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL = '2027-12-31'`、owner `auth-backend-owner`
    的等价门禁，不静默续期。
  - 验证：定向规格覆盖 `cap-guard-header` 等；仍未完成 `miniapp` WXWebAssembly 真机（iOS / Android、
    低版本基础库、性能 / 内存）与真实设备 mobile CAP 验收；`miniapp` 在验证前保持 OTP-only。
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
