# ADR-0052: 客户端业务请求层与 `business` 目录组

> **历史决策记录**：本文只记录当时的决定与背景；当前签名 / 加密 / 密钥体系与 SDK 分层以 [签名与加密体系](../shared/sign.md) 为准。

**Date:** 2026-12-19
**Status:** Accepted

> **后续（Round12–14；ADR 0055）**：请求签 / 响应签均已 v3-only（`sk1-` / `pk1-`；响应签唯一
> `resp-v3`），Round7 追记里的 v2 `kReq` / v2 canonical / 响应签 v2 细节与时点开关均已由
> [ADR 0055](./0055-session-p256-v3-request-signing.md) 取代。本条 Decision 1–2 的三层结构、端口归属、
> `response-sign.ts` 可 import `@walnut/sign-sdk` 纯原语（F1 修订）与 `40122` canonical 继续有效；
> Decision 3 的旧拦截器 / `USE_LEGACY_INTERCEPTORS` 回滚已删（Round7 起唯一管线是本层），
> Decision 4 的三端范围与四包策略以 [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) 为准。
> 现行协议见 [签名与加密体系](../shared/sign.md)。

## Context

[ADR 0051](./0051-client-sdk-auth-and-logging-boundaries.md) 把「可下沉的客户端逻辑」限定为纯决策与端口编排，传输、拦截器挂载、存储、加密、路由、UI 留端；并计划先做 `auth-flow` 的 `errors` + `retry`。2026-12-19 的调研（`business-layer-design.md`、`session-sdk-design.md`）发现，三端真正重复且已经造成线上缺陷的，不是一份错误码常量，而是**整条请求生命周期**：

- admin（含 desktop 渲染层）把「加解密 → 签名 → token 刷新 → 业务码分类 → 重试 / 重放 → 单飞清态 → 通知 / 跳转 / 40119 弹窗」全部塞在 axios 拦截器与 store 里；miniapp 是另一种 500+ 行单文件；mobile-app 是 fetch 版本。三端各有各的错误码 `if` 顺序、刷新单飞与重放预算，语义相似、载具不同。
- 已有可复现缺陷正来自这层耦合：40011 自愈重放时复用了克隆的旧密文 config 且没有预算（可能无限 40011）；40102 在刷新轮换（`revokeReason=rotate`）时被 admin 当会话终态清态 / 撤 RT；`monitor/user/state` 40099 的心跳噪声与重复 signout 40102 也都在该链路被观测到。
- `@walnut/http` 已上收 platform-any（[ADR 0041](./0041-http-uplift-to-platform-any.md)），但它只提供**机制**（实例、拦截器钩子、id / cancel / cache / throttle、`replayWithoutDedup`），明确不认识业务码。把「40102-rotate / 40122 / 40116 预算 / 单飞 endSession / 陈旧守卫」继续塞回 `@walnut/http` 会违背 0041 的边界；放在 admin 则 miniapp / mobile 永远各写一份。
- 团队同时收到用户纠正：**业务层不能和 HTTP 机制层同放在 platform-any**。它是独立职责，应与 `platform-any` / `platform-web` 同级。

因此需要一篇 ADR 固化：业务请求层放哪、拥有什么、如何与 SDK 及端适配器划界、兼容与回滚怎么做，以及上线前必须拿到的真实验证。

## Decision 1: 三层结构——`@walnut/http` → `@walnut/request`（`packages/business/request`）→ UI

**三层职责（从下到上）**：

1. **`@walnut/http`（机制层，不动）**：Axios 实例、拦截器钩子、id / cancel / cache / throttle、`replayWithoutDedup`；不认识任何业务码，不读 store / i18n / router。
2. **`@walnut/request`（业务请求层，2026-12-19 落地）**：请求组装顺序、响应码策略（canonical 表 + 端点策略 + 端 override）、重试 / 重放预算、单飞 `endSession`、陈旧会话守卫、`40102-rotate`、错误归一与 notify 决策；通过 `./axios` 适配器复用 `@walnut/http`。源码直消费（`exports: { "./*": "./src/*.ts" }`、`sideEffects: false`、无 build 产物、无 tsdown / IIFE），**不是 SDK、不单独发版**。
3. **UI / 端适配（apps）**：路由、通知、弹窗、store、i18n、登录协议、业务 API 函数与各端 ports 实现；只把 typed ports 交给业务层，并执行业务层返回的 effect 决策。

**目录组**：业务层放 `packages/business/`，**与 `packages/platform-any/`、`packages/platform-web/` 同级**（目录组自身无 `package.json`，规则真源见 `packages/business/README.md`）。`packages/platform-any/*` 保持「平台无关的机制 / 纯函数 / 契约 / SDK」；业务层认识 `20000` / `40102` / `40122` 等业务码与重试预算，二者不是一类东西。

**不新建 platform tag**：`@walnut/request` 的 `turbo.json` tags 仍是 `kind-lib` + `platform-any` + `layer-infra`（`platform-any` 表示不依赖 DOM / Vue / wx 的可移植性，不表示「放在 platform-any 目录」）；boundaries 与 `lint:turbo-cache` 按 tags 工作，不按目录前缀发明新轴。`packages/business/` 是**职责目录组**，不是运行平台。

## Decision 2: 业务层拥有策略与编排，用端口反向注入宿主；不 import 认证 / 会话 SDK（2026-12-20 修订：response-sign 可 import sign-sdk 纯原语）

- **归 `@walnut/request` 所有**：响应码 → 语义分类（success / refresh / sign / terminal / duplicate / capability / cap / stepUp / mfa / lock / deviceReset / crypto / forbidden / rate-limited）、端点级覆盖与「端点只能收紧」、每类重试预算（默认每类 1 次、总预算封顶）、`40102-rotate` 不终态、`40109` 并发单飞只撤一次 / 清一次 / 回调一次、陈旧会话守卫（`sentAccessToken` / `sentSessionVersion` 与当前会话不一致时不做任何副作用，抛 `stale-session`）、signout / refresh 端点不递归自愈、错误归一与去重通知。40011 / 40012 / 40112 / 40113 的预算与重放属于策略，由 request 层决定，重放统一走 `replayWithoutDedup` 且「先扣预算、再按新 state 重新加密」。
- **端口归 `@walnut/request` 定义（所有权在业务层）**：`SessionPort`（getSnapshot / getCredentials / refresh / ensureSignMaterial / endSession …）、`SignerPort`、`CapPort`、`StepUpPort`、`DeviceResetPort`、`RequestTransforms`、`EffectPorts`。实现由各端组合根提供：admin 首版在 `apps/admin/src/utils/http/business/`（`session.ts` 等）以 store / `@walnut/sign-sdk` / 既有加密能力桥接。
- **`@walnut/request` 不 import 认证 / 会话 SDK**：不依赖 `@walnut/auth-sdk`（该 SDK 实现 `SessionPort`、由端 adapter 注入）；**2026-12-20 F1 修订**：`src/response-sign.ts` 可直接 import `@walnut/sign-sdk` 的纯、无状态 crypto 原语（`base64ToBytes` / `hkdfSha256` / `hmacSha256Bytes` / `sha256Bytes` / `utf8Bytes`），仅此文件、仅纯原语，不 import 签名编排 / session / transport / 状态（详见下方追记）；认证 / 会话 SDK 若未来落地，应**实现 `SessionPort`**（依赖倒置），而不是让 request 反向依赖它。`@walnut/request` 依赖 `@walnut/contract` / `@walnut/utils` / `@walnut/http`（仅 `./axios`）与 `@walnut/sign-sdk`（仅 `response-sign.ts` 的纯 crypto 原语，F1 修订）；不依赖 `@walnut/client`、Vue、Naive、router、Pinia、i18n 或任何 `apps/*` 源码。
- **端适配只做宿主能力**：加解密 / RSA 握手 / 40119 弹窗 / 登录跳转 / 权限重拉 / socket 广播仍留端或后续 SDK；request 层不实现密码学、存储、路由、UI，也不建通用事件总线。

> **2026-12-20 Round7 修订（F1：`@walnut/sign-sdk` 纯原语例外）**：用户 / lead 决定**显式修订**本 Decision 的「零 import `@walnut/sign-sdk`」：为做响应验签，`@walnut/request` 的 **`src/response-sign.ts` 唯一**可直接 import `@walnut/sign-sdk` 的**纯、无状态** crypto 原语（`base64ToBytes` / `hkdfSha256` / `hmacSha256Bytes` / `sha256Bytes` / `utf8Bytes`）；**不** import `@walnut/auth-sdk`、不 import sign-sdk 的 session / browser-session / 签名编排 / transport / 任何状态；请求签名仍走 `SignerPort`（端 adapter 调 sign-sdk）。本包仍不 import `@walnut/client` / Vue / router / Pinia / i18n / `apps/*`。边界由边界测试（仅 `response-sign.ts` 可 import sign-sdk 纯原语）与评审守护；`package.json` 已声明 `@walnut/sign-sdk: workspace:*` 依赖。**「零 import 认证 / 签名 SDK」的旧表述自本条起不再成立**。

## Decision 3: 兼容与回滚——旧拦截器保留、`USE_LEGACY_INTERCEPTORS` 一行切回、`40122` 已裁决走 canonical capability

- **admin 默认启用新管线**：`AppAxios = createBusinessAxiosClient({ originalConfig, ...createAdminBusinessOptions() })`；旧拦截器全部保留。回滚开关 `USE_LEGACY_INTERCEPTORS` 在 `apps/admin/src/utils/http/index.ts`：改为 `true` 后重新构建即走旧 Axios + `AxiosTransform` 路径。旧回滚路径也同步修复了 40011（克隆 config 恢复 `_plainData` / `_encrypted=false`、共享 `_cryptoRetried` 预算）。
- **`40122` 已裁决（2026-12-19 追记）**：所有者拍板 admin 与 miniapp / mobile-app 对齐 —— 40122 是 **capability-denied**：只拒绝本次请求、保留会话（不 refresh / 不重试 / 不 revoke / 不清态 / 不跳登录页），错误提示保留服务端文案。admin 已**删除** `overrides.ts` 中的 40122 legacy terminal override；`@walnut/client/auth-error.ts` 的 canonical `TERMINAL_AUTH_ERROR_CODES` 收窄为 40121/40123/40124，`shouldRevokeServerSessionOnTerminalAuthError` 只对 40121 为 true。**回滚窗口**：旧拦截器（`USE_LEGACY_INTERCEPTORS=true`）仍保留 40122「terminal + revoke + Session Ended」legacy 行为（`LEGACY_TERMINAL_AUTH_ERROR_CODES` / `shouldRevokeServerSessionOnLegacyTerminalAuthError`，专属 legacy 判定，不污染 canonical）。原「待所有者拍板」的表述由本条追记取代。
- **行为差异透明登记**：无信封非 2xx 的文案为 `HTTP 502`（不再映射 i18n `app.ajax.502`）；40116 / 40117 CAP 失败会按策略 notify；`40102-rotate` 在 `navigator.locks` 不可用时退回进程内单飞，多标签并发轮换的最坏结果是本次刷新失败（不再误登出）。这些差异在 `request-layer-implementation.md` §9 列明。
- **回滚分支**：新包是 additive；如需整体回退可 `git revert` 对应提交（无 DB / 契约 / 服务端变更），或只切运行时开关。

## Decision 4: 先 admin 收口，三端迁移与相邻 SDK 分线推进

- **本期范围仅 admin（含 desktop 渲染层）**：miniapp / mobile-app **未接入** `@walnut/request`；`./fetch` 适配器未写；三者继续走各自既有请求链。跨端接线须另批，先验证本 ADR 的端口与策略在三端语义上可对齐。
- **认证 SDK 不在本 ADR 落地**：`auth-sdk` 原型在 2026-12-19 已按新方向**暂停并移出 workspace**（原型仅存于 gitignored 的 `verification-artifacts/2026-12-19-round3/prototypes/auth-sdk/`，未提交、未接入任何端），SDK 组的 `sdk/auth` 目录不存在。认证 / 会话编排继续走调研与计划，不得写成已落地。
- **存储 / 加密 / 密钥 SDK 先调研后实施**：加密与存储仍留端；`crypto-sdk` / `storage-sdk` 目前只是规划（另见 [存储 / 加密 / 密钥 SDK 计划](/content/shared/sign) 与 [行业调研](/content/shared/sign)），不在本 ADR 中创建；40119 是敏感操作 step-up（服务端授权状态），不属密码学，不放进未来 crypto SDK。
- **与 ADR 0051 的关系**：本 ADR **部分取代** ADR 0051 Decision 1 / 2 的落地路径——请求生命周期编排不再留端，也不再先落 `auth-flow` 包；改由 `@walnut/request`（业务层，不是 SDK）拥有策略与端口编排，认证 SDK 暂停。ADR 0051 的其余结论继续有效：认证 / 日志 / 存储 / 加密 / UI 不整体下沉；**`40122` 终态语义已于 2026-12-19 裁决为 capability-denied（见 Decision 3 追记）**；风控 SDK 不立项；签名 SDK 试点不因本 ADR 改变。ADR 0051 的 `Status` 仍为 `Proposed`，不因本 ADR 改写。

> **2026-12-19 Round4 追记（本节「本期范围」与「认证 / 存储 SDK 未落地」已被取代）**：三端接入、`auth-sdk` 与 `crypto-sdk` / `storage-sdk` 均已落地——`@walnut/request` 现为 **admin（`./axios`）+ mobile-app（`./fetch`，默认启用）+ miniapp（`createBusinessRuntime` + axios 胶水，默认启用）**；`auth-sdk` 已在 admin / miniapp / mobile 真实接入（`SessionPort` 结构镜像、不反向依赖 request）；`crypto-sdk` / `storage-sdk` 已创建并接入 Web/admin；`storage-sdk` 的 miniapp / mobile adapter 也已并入（`1d90e755` / 合并 `6b8070bc`：miniapp 记录 v2 / keyring / AAD，mobile native Keystore + 规范 AAD）。**本 ADR 的 Decision 1–3 仍有效**（三层、端口归属、回滚开关与 40122 canonical）；三端范围与四包策略以 [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) 为准。旧 admin / miniapp 拦截器仍保留为回滚窗口；mobile 无 legacy 开关（回滚 = revert 接入提交）。

## Alternatives considered

- **继续让拦截器 / 错误码策略留在各端（现状）**：三端三套 `if` 顺序与重试预算，已导致 40011 无预算死循环、40102-rotate 误登出等真实缺陷；继续留端只会重复修复。拒绝。
- **把业务码策略放进 `@walnut/http`**：`@walnut/http` 的契约是机制层、不认识业务码（ADR 0041）；放进去会让机制层依赖业务语义与 store，且 miniapp / mobile 的机制差异被策略污染。拒绝。
- **把 `@walnut/request` 做成 SDK（`platform-any/sdk/request`）**：它没有独立协议 / wire、没有多形态产物与稳定公共发布面，只有源码直消费的跨端编排；做成 SDK 会凭空增加版本 / 构建 / 发布面。拒绝（目录组归 `packages/business`）。
- **为 business 新造 platform tag 或顶层 platform**：业务层是职责分组，不是运行平台；新 tag 会再造一套目录 / turbo 规则，且与 `platform-any` 的可移植性断言冲突。拒绝（tags 仍 `kind-lib` + `platform-any` + `layer-infra`）。
- **让 request 直接依赖认证 / 签名 SDK**：会把 SDK 的存储 / 错误语义与请求策略绑死，也让 auth-sdk 无法独立暂停 / 替换；改为 request 定义端口、宿主适配。拒绝。**2026-12-20 修订（F1）**：`response-sign.ts` 对 `@walnut/sign-sdk` 纯、无状态 crypto 原语的 import 是唯一例外（见 Decision 2 追记）；直接依赖 SDK 的 session / 编排 / 存储仍拒绝。
- **先做完整 `auth-flow` / 认证 SDK 再统一请求层（ADR 0051 原路径）**：认证原型在落地前已因分层调整暂停，40122 语义也未最终裁决；等待它会阻塞已可独立验证的请求层。改为先收口 request 业务层，auth / 存储加密分线。拒绝。
- **一次性把三端都切到新请求层**：miniapp / mobile 的传输与错误语义、CAP / step-up 处理差异大，且本期真实证据只在 Web / Desktop；三端同时切无法独立回滚。拒绝（先 admin，三端另批）。
- **直接删除旧拦截器、不保留回滚开关**：新管线首次真实 Web 运行曾暴露 `ensureSignMaterial` 自等待死锁（已修），说明真实路径仍有未知；保留旧路径与一行开关的代价远小于一次全量回归的爆炸半径。拒绝（保留旧路径一版，待观察后另批删除）。

## Consequences

**正面**

- 三端重复的请求策略第一次有了单一真源与可单测的运行时：147 个 request 单测 + admin 适配单测覆盖 40011 / 40102-rotate / 40122 / 40109 / 40116 预算、陈旧守卫、单飞 endSession 等；40011 的旧路径 bug 也一并修复。
- 分层可解释：`@walnut/http` 仍只做机制；业务策略在 `packages/business/request`；UI 与平台差异留 apps；未来认证 / 存储加密 SDK 只需实现端口，不必反向改进 request。
- 真实 Web 与 Desktop 在最终修复版上验证：Web 28/28、signed-request-probe 4/4、analyzer 7/7；Desktop 18/18 + 关联断言 12/12；`monitor 40099=0`、重复 `signout 40102=0`、服务端验签 Web 116 / Desktop 21 次 verified，无 40112 / 40113。`USE_LEGACY_INTERCEPTORS` 默认 `false`。
- 回滚成本低：旧拦截器保留、一行开关；新包 additive、无 DB / 契约 / 服务端变更；未改依赖 catalog（新增 workspace 链接与 lock 路径除外）。
- **Round7 F1 修订（正面）**：响应验签复用 `@walnut/sign-sdk` 的纯 crypto 原语（base64 / HKDF / HMAC / SHA-256 / UTF-8），不在 request 再抄一份；边界限制在 `response-sign.ts` 且由边界测试守护。

**负面 / 代价**

- 多了一套需要维护的编排层与两套并行路径（旧拦截器 + 新管线）直到观察期结束；`40122` 的 admin override 已按 2026-12-19 裁决删除（新管线 canonical capability），旧回滚窗口仍显式保留 legacy 终态，观察期结束后随旧拦截器一并退役。
- `packages/business/` 新增目录组需要 README、workspace / fixed 组、commitlint、attribution、knip、cycles、turbo 夹具、文档与 ADR 登记面；后续子包必须走 `packages/business/README.md` 的清单。
- 三端尚未统一：miniapp / mobile 仍走旧链，40102-rotate / 重放预算 / 陈旧守卫只在 admin 生效；跨端接线前不能宣称「三端请求层已统一」。
- 部分真实路径仍只由单测覆盖：真实多标签 40102-rotate、40011 / 40012 注入、40122、陈旧守卫、legacy A/B 回滚未在本轮浏览器 E2E 中执行；`./fetch` 适配器与 notify 去重窗口未做。
- 本 ADR 的 Web / Desktop 读数来自 `8e368ca9` 加工作树中的 `ensureSignMaterial` 修复（该修复现已在 `9bef81e9`）；最终证据以 gitignored 报告为准，不替代外部发布门禁（真机矩阵、LNA、SmartScreen、自动更新、生产观察等）。
- **Round7 F1 修订（负面 / 边界变化）**：`@walnut/request` 的依赖面从「零 import sign-sdk」变成「仅 `response-sign.ts` 可 import 纯原语」——多一个 workspace 依赖与边界测试维护成本；原「零 import 认证 / 签名 SDK」的绝对表述不再准确（以 Decision 2 追记为准）。

**中性 / 进行中**

- `@walnut/request` 的长期归宿（是否在未来产生第二个跨端业务子包、`./fetch` 适配器、notify 去重）属后续批次；本 ADR 只固定当前分层与边界。

## Implementation Progress

- **2026-12-19 · 落地**：`@walnut/request` @ `packages/business/request`（源码直消费；core 无 axios / DOM）；admin 接入默认启用，旧拦截器保留 + `USE_LEGACY_INTERCEPTORS` 回滚。提交：`491b5534 feat(request): add shared business request layer and wire admin http pipeline`、`9bef81e9 fix(admin): avoid sign-material self-wait on signed requests`（原 `8e368ca9` 后修复）；均在本地 `main`，未 push。
- **测试**：request 6 files / 147 tests；admin 定向与新增回归通过；真实 Web 28/28 + probe 4/4 + analyzer 7/7；真实 Desktop 安装包 18/18 + 12/12。逐项命令 / 日志见 gitignored 的 `verification-artifacts/2026-12-19-round3/reports/request-layer-implementation.md`、`e2e-round3-web.md`、`e2e-round3-desktop.md` 及 `reports/final-round3-summary.md`。
- **真实阻断与修复（如实记录，不是一次全绿）**：新管线首次真实 Web 运行卡在 splash——`ensureSignMaterial(false)` 在已有 aesKey 时仍 `SingletonPromiseSign()`，与嵌套 `/security/sign/aes-key` 自等待死锁，登录表单 30s 不出现（该次 0/1 fatal）；`9bef81e9` 改为只读 `getSignAesSecretKey || null` + 4 回归测试后 28/28。Desktop 缺该修复的首个安装包同样失败（归档 `pre-fix-build/`），重建 admin / desktop 后 18/18 + 12/12。旧拦截器与回滚开关保留；legacy A/B 未执行。
- **未做**：miniapp / mobile 接入、`./fetch` 适配器、真实多标签与 40011 / 40012 / 40122 / legacy A/B E2E、notify 去重窗口；`40122` admin override 已由下方后续裁决删除；auth-sdk 原型暂停（未落地）；存储 / 加密 / 密钥 SDK 仅调研 + 计划（未实施）。
- **2026-12-19 · 后续裁决（D1：40122 对齐）**：删除 admin 的 40122 legacy terminal override → 新管线走 canonical `capability-denied`（只拒本次请求、保留会话；`onCapabilityDenied` 在 admin 端显示服务端文案；不清态 / 不 revoke / 不跳登录）。`@walnut/client/auth-error.ts` 的 canonical 终态集合改为 40121/40123/40124；旧回滚拦截器经 legacy 专属集合保留 40122 终态 + revoke（回滚窗口）。测试与证据：request 6 files / 147 tests（含 admin 同型 override 不再把 40122 改回终态）、client 18 files / 99 tests、admin http 7 files / 48 tests；详见 gitignored 报告 `policy-40122-replace.md`。**未做**：浏览器级 40122 真实注入 E2E。
- **2026-12-19 · Round4 追记（三端接入 / `./fetch` / 真实边界 / 相邻 SDK）**：① 请求层三端已接：mobile 走 `createBusinessFetchClient`（`./fetch`；`fetch-client.ts` 只留传输 / ports / 组合根；无 legacy 开关），miniapp 走 `createBusinessRuntime` + axios 胶水（`USE_LEGACY_INTERCEPTORS` 可回滚），admin 默认 `./axios` 不变。② `./fetch` 适配器（`packages/business/request/src/fetch.ts`）复用 `createBusinessRuntime`，不依赖 axios / `@walnut/http` / DOM；请求包单测含 `fetch.test.ts` 17 条、mobile 新增 `fetch-client.request-layer.test.ts` 16 条。③ **真实边界验证**：真实多标签 40102-rotate 23/23、40011 真实注入 22/22、40122 保留会话 15/15，合计 **60/60**（真实浏览器 + 真实 admin dev + 真实后端 + 隔离 PG / Redis，HEAD `0d952a7c`；证据 `real-boundary-integration.md`）。④ 同端新设备默认替换（`onNewLogin=replace`、`replaceScope=same_client`）由 contract 默认生效，无迁移；40122 已裁决。⑤ **相邻 SDK 均已落地**：`crypto-sdk` / `storage-sdk` / `auth-sdk`（三端接入）；`auth-sdk` 不拥有码表 / 预算 / endSession，`endSession` 单飞仍在 request。⑥ 未做：notify 去重窗口；旧 admin / miniapp 拦截器删除与 legacy A/B；mobile / miniapp 真机真后端 E2E（留 lead 总回归）；storage-sdk 的 miniapp / mobile adapter；RSA 旧装默认自动迁移。见 [ADR 0053](./0053-client-sdk-four-packages-and-session-key-policies.md) 与台账 §13。
- **2026-12-19 · Round5 追记（错误码矩阵 / auth 策略 / 审计 / RSA / 媒体）**：
  - **错误码**：`f276dbf4` 把 `DEFAULT_CODE_POLICY` 从 39 → **85** 码显式覆盖（contract 全量），新增 `request-invalid` / `login-intent` / `not-found` / `server-error` / `service-unavailable` / `timeout` 类型；新增 tracked [四端错误码决策矩阵](../backend/permissions/error-code-matrix.md) 并重写 `error-codes.md` §4；`40050–40066` 改 `login-intent` + `notify:never`，Web QR / device 端点 `silent:true`。
  - **auth P1-5 落地（`5d16f00f`）**：新增 **`@walnut/request/refresh-policy`**（`refreshWithPolicy` / `RefreshFailureClassifier` / `RefreshGuard`）；三端组合根包装 `refreshAdminAuth`（`shouldRetry: isRotateRaceError` + 60ms + 一次）/ `refreshMiniAppAuth` / `refreshMobileAuth`；auth-sdk **只剩一次 issue + merge + version / 陈旧守卫 / 单飞 / 清理 / 事件 / signMaterial 机制**，删除 `retryRotateRace` / `rotateRetryDelayMs` / `clearOnRefreshFailure` / `classifyRefreshFailure` / `refreshTokenMode` / `requireRefreshTokenOnRefresh` / `isRotateRaceError` 选项与 `refresh:rotate-race` 事件；**40102-rotate 重试 / 失败清态现归 request 外壳**，不再由 SDK 注入码值。签下测试：request 8 / 181、auth-sdk 7 / 73、admin 450、miniapp 610、mobile 390。
  - **请求层 / 审计**：sign P2-1/2/3/6（`8de04de2`）把 body wire 归一、admin `browser-session` 编排、native params 进签名与 nonce TTL 660s 修到 request 三端；auth P1-1~4 + 高优 P2（`d8f25937` / `a2118928`）；四包打包一致化（`ec1c561e`）；storage Web adapter 迁 `@walnut/client`（`af240b4d`）；RSA 去旧装 + 四端覆盖（`479026ec`，**不是四端都 RSA**）；**RSA R1 已落地**（`2d0f8b16`：3 个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；R1b 候选 `/auth/keys`、`/shared/ali/sts`；R2–R4 保留）；35 张截图 + 3 段录屏落页（miniapp 未录）。
  - **最终门禁**：主收口 HEAD `29736f64` 的 `pnpm prepush` 40/40（151.9s）、`types:check` 30/30、`build` 26/26、`lint` 30/30（0 errors / 155 warnings）；**追补 HEAD `aea31caa` 全量 `pnpm test` 40/40**（server 3631 passed / 6 skipped；request 8 / 181；auth-sdk 7 / 73；admin 52 / 450；miniapp 61 / 610；mobile 39 / 390）。**不代表**旧 APK 升级 E2E / 真机 / miniapp 录屏已验。**最终 docs 提交后 `pnpm prepush` 40/40（173.0s）**；最终 HEAD `58804ef8`。证据见 `final-round5-summary.md`、`auth-layer-complete.md`、`rsa-r1-client-type.md`（gitignored）。
- **2026-12-19 · Round6 追记（错误码 P2 / notify 去重 / SessionEndReason / 真实 HTTP 集成）**：
  - **错误码 P2 收口（`ac9ff7a8` 等）**：miniapp / mobile 接 `onAccountLocked` → 独立锁定页（40118）与 `StepUpPort` → step-up 指引页（40119，确认后重放 1 次、不采集验证码）；miniapp 补 `40100 → business`，三端有效策略统一为 `business` / `notify:auto`（canonical 仍 `terminal` / `never`）；`notify-dedupe.ts` 默认 3000ms 短窗口去重（键 = `METHOD + path + code`，文案变化 / 过期放行；例外 40122 / 40118 / 40119 / 40114 / 40115；**单 runtime 内存级，不跨标签**）。`error-code-matrix.md` / `error-codes.md` 已合并 realm 的 40105 / `app:shared:vendor:keys` / 40122 `realm_not_allowed` 更新并保留 40118 / 40119 / 40100 / notify 状态。
  - **会话词表与 refresh 机制**：`SessionEndReason` 唯一真源迁 `@walnut/contract`（request / auth-sdk type-only 共用）；`refresh-policy` 导出 `DEFAULT_REFRESH_TIMEOUT_MS = 15_000`，三端 wrapper 缺省 `timeoutMs`、可传 `AbortSignal`；auth-sdk `restore()` 移除（各端自恢复）、A7 跨实例 refresh 共享（admin BroadcastChannel 纯内存）、signMaterial persist 串行 / clear 失败 best-effort。**真实 `node:http` + 真实 request / auth-sdk 三端 refresh 集成测试 28 条**（并发 / 40101 / 40102 / 40109 / 40122 / 5xx 等）；**真实 Nest / 真实浏览器多标签 / 真机 E2E 未做**。
  - **最终读数（HEAD `fa6d86a3`）**：`pnpm prepush` **40/40（202.9s）**；`pnpm test` **40/40**；request **10 files / 196**、auth-sdk **8 / 77**、admin **56 / 494**、miniapp **66 / 665**、mobile **44 / 447**、server 363 files（3 skipped）/ **3659 passed / 6 skipped**。详见 [Round6 实现摘要](/content/shared/sign) 与 [台账 §15](../plans/auth-module-audit-2026-12-15-ledger.md)。
- **2026-12-20 · Round7 追记（Sign v2 / ticket / 响应签名 / R2-B；`Status` 保持 `Accepted`）**：`@walnut/request` 作为 business 层的职责按设计扩容 —— **wireBody 归一**（`resolveSignV2WireBody`，axios / fetch 发送同一文本）、**`X-Sign-Ticket` 重放编排**（`StepUpPort.verify` 返回 `{ticket, expiresAt}`；prepare 在 signer 前写头；每请求 1 次预算、不循环）、**响应验签 fail-closed**（`responseSign` 端口，`BusinessRequestError(code=40099, kind='response-signature')`，不 refresh / 不清态 / 不重试；白名单路径 `_cache=false`）。旧 admin / miniapp 拦截器与 `USE_LEGACY_INTERCEPTORS` 已删，唯一管线就是本层。逐项见 [Round7 实现摘要](/content/shared/sign)。
- **2026-12-20 · Round7 边界修订（F1）与 reset 端点策略（F2）**：`@walnut/request` 的 `src/response-sign.ts` 直接 import `@walnut/sign-sdk` 纯、无状态 crypto 原语（`base64ToBytes` / `hkdfSha256` / `hmacSha256Bytes` / `sha256Bytes` / `utf8Bytes`）——**显式修订 Decision 2「零 import sign-sdk」**（仅此文件、仅纯原语；边界测试守护；不 import auth / session / transport / 状态）；`@walnut/request` 仍不 import `@walnut/auth-sdk`、请求签名仍走 `SignerPort`。**F2**：miniapp `SIGN_FREE_URLS` 加 `SIGN_RESET`；miniapp / mobile 对 `POST /security/sign/reset` 端点策略 `{sign:'none', signRetry:'none', stepUpRetry:'none'}`（mobile 另 `notify:'none'`）——reset 的 40119 **无 `challengeId`**，不交给通用 step-up 页；40119 只认 fresh-login 或显式内联凭据（admin recovery `resetSignKey({method,credential})`；mobile `resetSigningKey` 无 UI 入口；miniapp 无内联入口，自动 reset 仅 fresh-login 生效）；旧 `sensitive_op` 不读。测试：miniapp-business / mobile policy（fake transport 覆盖不到，补 policy 断言）；**不要写 miniapp 自动 reset 已 E2E 验证**。

## Related

- [ADR 0051 客户端 SDK 的下沉边界](./0051-client-sdk-auth-and-logging-boundaries.md) — 本 ADR 部分取代其 Decision 1 / 2 的落地路径，`Status` 仍 `Proposed`
- [ADR 0053 客户端 SDK 四包落地](./0053-client-sdk-four-packages-and-session-key-policies.md) — 三端接入、四包边界与 40122 / 同端替换 / 密钥迁移的现行策略
- [ADR 0041 `@walnut/http` 上收](./0041-http-uplift-to-platform-any.md) — 机制层边界
- [ADR 0035 platform-any 纯度准入](./0035-platform-any-purity-admission.md) — `platform-any` 的可移植性含义
- [四端客户端 JSSDK 路线图](../roadmap/client-sdk.md) — 认证 / 日志 / 签名与请求层的分工
- [存储 / 加密 / 密钥 SDK 计划](/content/shared/sign) · [行业调研](/content/shared/sign) — 相邻低层 SDK 的调研与分期
- [业务封装层目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/business/README.md) 与 [`@walnut/request` README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/business/request/README.md)
