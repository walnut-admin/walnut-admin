# 小程序 WXWebAssembly 承载标准 CAP / OPAQUE 的可行性 spike（2026-12-16）

> **状态：spike 记录（as-of 2026-12-16）；结论已落地为全量上线（见下方“最终实现”）。**
> 正文保留 spike 时点证据与适配判断，不随代码维护。
>
> **2026-12-16 最终实现（新波次；已随 2026-12-17 收口 26 个本地提交提交，未 push；取代原过渡门禁安排）**：miniapp 已全量接入标准 CAP
> （`capSolver:'cap-wx'`）与统一 OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI + 强度检查）；
> 标准 CAP WASM + OPAQUE WASM / glue 经 `apps/miniapp/scripts/extract-wasm-assets.ts` 抽取到
> `src/assets/wasm`；统一 OPAQUE 登录 / 用户端点接受 miniapp；迁移 `179360`；**CAP 等价例外与
> 2027-12-31 门禁 / env / overrides 已移除（例外登记表为空）**；`auth-request-origin.guard.ts` 对原生
> 载体豁免 `servicewechat.com` Referer。DevTools 闭环验证通过：unit 512/51 files、production build 主包
> 1688.4 KB / 2048.0 KB、automator 既有 e2e 10/10、真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e
> 1/1（cap-wx 能力、CAP token 缓存命中、OTP 登录、OTP 重认证设密、OPAQUE 登录、refresh 轮换、旧口令
> 拒绝、改密、新口令登录；console 0 error）；DevTools 当前构建无 `selectComponent('.page-shell')`，QR
> 入口由能力声明 + 既有 mock 扫码页 automator 覆盖。**仍未验证**：iOS / Android 真机、低版本基础库、
> 真实设备性能 / 内存，人工兼容性检查清单保留（不把 DevTools 结果当作真机通过）。
> **2026-12-17 最终验证**：miniapp unit 530、最终构建主包 1.67 MB（含 `pages/legal` 与资料年龄）、
> 真后端 auth-wasm e2e 1/1（41.46s、0 console errors）、automator 9 截图；隔离 Policy Center 夹具
> `qrcode=1` + `newUserSignup=1`（仅测试数据）；MFA trusted-switch 在当前夹具下不可达（无已绑定 TOTP），
> 边界如实记录并由单测覆盖、未伪造。证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/miniapp/`，
> 逐项见 [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8。
>
> **spike 时点记录（历史）**：原所有者决策曾以本 spike 作为过渡依据（隐藏密码 tab、保持 OTP-only、保留
> CAP 等价门禁至 2027-12-31）。该过渡安排已被上述全量上线取代。
>
> **证据口径**：
>
> - 官方文档：微信开放文档 WXWebAssembly 页（最后编辑于 2026-06-16）、`wx.getRandomValues` 页、
>   多线程 Worker 页；包内类型声明 `miniprogram-api-typings@5.3.1`。
> - 本仓产物：`apps/admin/public/vendor/cap/`、`apps/server/apps/api/src/public/js/cap/`、
>   `node_modules` 中的 `@serenity-kit/opaque@1.1.0`、`weapp-vite@7.13.0`、`@wevu/web-apis@1.6.0`。
> - **DevTools 探针**：临时原生小程序项目（不进仓）+ `@weapp-vite/miniprogram-automator@1.5.8`，
>   SDKVersion `3.18.2`，`platform=devtools`，模拟器 `system=iOS 10.0.1`、微信 `8.0.5`。
> - **Node 模拟**：用临时脚本把 `WXWebAssembly.instantiate(path, imports)` 模拟为只吃代码包路径，
>   并配合 `@wevu/web-apis` 的 TextEncoder/TextDecoder/atob polyfill 跑完整协议。
>
> **未验证**：iOS / Android 真机、低版本基础库、真实后端 HTTP 联调、真机性能/内存压力。
> DevTools 不是真机运行期，结论不能直接当线上验收。

## 0. 结论速查

| 能力                                                   | 结论                             | 关键依据                                                                                                                                                                                                               |
| ------------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| cap.js widget 原样在小程序运行                         | **不可行**                       | widget 依赖 DOM / Custom Elements / Shadow DOM / Blob URL Worker / 多 Worker / `fetch` / `new Function` / `crypto.subtle`；小程序 AppService 无标准 `WebAssembly`、无 `crypto.subtle`，Worker 最多 1 个且不能调 `wx.*` |
| 标准 CAP 协议 + `cap_wasm_bg.wasm` 适配到小程序        | **可行但需适配**                 | DevTools 实测路径加载、externref table `grow/set`、`solve_pow` 与 Node 向量一致；Node 实测完整 `createChallenge → redeemChallenge → validateToken`；服务端 token 传输/响应形态需改（见 §3）                            |
| OPAQUE（`@serenity-kit/opaque@1.1.0`）走 WXWebAssembly | **可行但需适配；真机高风险待验** | DevTools 实测完整注册 + 登录（客户端与服务端函数同页调用，`sessionKey` 一致）；Node 模拟适配 glue + polyfill 跑通；wasm 310 KB + glue 约 22 KB；Argon2 默认 64 MiB，wasm 内存涨到 1043 页（65.2 MiB）                  |

**一句话**：WXWebAssembly 能承载这两个 WASM，但「cap.js 客户端」与「`@serenity-kit/opaque`
原样包」都不能直接跑；要写小程序适配层（路径加载、externref 表初始化、同步随机数池、构建期
提取 wasm / 去内联 base64）。OPAQUE 还要专门验证真机上的 reference-types/externref、
65 MiB 内存增长与 Argon2 耗时。

## 1. 微信运行期事实（官方 + DevTools 探针）

### 1.1 WXWebAssembly 官方能力

来源：<https://developers.weixin.qq.com/miniprogram/dev/framework/performance/wasm.html>
（最后编辑于 2026-06-16）。

- 基础库 **v2.13.0** 起全局可访问 `WXWebAssembly`；**v2.15.0** 起 Worker 内可用；
  **v2.18.1** 起插件支持；**v2.14.0** 起支持 `.wasm.br` 与 `WXWebAssembly.Global`；
  微信 **8.0.25** 起支持 SIMD。
- `WXWebAssembly.instantiate(path, imports)` 与标准 `WebAssembly.instantiate` 类似，差别是
  **第一个参数只接受字符串类型的代码包路径**，指向代码包内 `.wasm` / `.wasm.br` 文件；
  **没有** `compile` / `validate` 的官方声明（`miniprogram-api-typings@5.3.1` 的
  `lib.wx.wasm.d.ts` 也只声明了 `instantiate(path, imports)`）。
- 支持 `WXWebAssembly.Memory` / `Table` / `Global`；export 支持函数、Memory、Table；
  **iOS 平台暂不支持 export `Global`**。
- Worker 内使用时 `.wasm` 必须放在 worker 目录外（worker 目录只打包 `.js`）。
- 官方 Q&A 建议 wasm 体积过大时拆多个 wasm / 用分包加载，或用 brotli 压缩。

官方 docs 没有明确写 reference-types / externref / bulk-memory / `Table.grow/set` 的支持级别；
`miniprogram-api-typings@5.3.1` 的 `lib.wx.wasm.d.ts` 声明了 `Table.get/set/grow`、
`TableKind = 'anyfunc' | 'externref'`、`ValueType` 含 `externref`。

### 1.2 DevTools 实测（不是真机）

临时探针（原生小程序项目，未进仓）在 DevTools SDKVersion `3.18.2` 的 AppService 中实测：

| 探针                                                             | 结果                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `typeof WebAssembly` / `typeof WXWebAssembly`                    | `undefined` / `object`                                                                      |
| `typeof crypto` / `crypto.subtle`                                | `undefined` / 无                                                                            |
| `wx.getRandomValues({ length: 64 })`                             | 成功，返回 64 字节 `ArrayBuffer`                                                            |
| `BigInt` / `TextEncoder` / `TextDecoder` / `atob`                | 均可用                                                                                      |
| `WXWebAssembly.instantiate('/assets/cap_wasm_bg.wasm', imports)` | 成功；返回 `{ module, instance }`（**不是**官方类型声明的直接 `Instance`）                  |
| 同一调用对 `opaque_bg.wasm`                                      | 成功；返回 `{ module, instance }`，`instance` 也不是 `instanceof WXWebAssembly.Instance`    |
| 导出 externref table 的 `grow(4)` + `set` / `get`                | 成功（cap 表 128 → 132；opaque 表 132 → 134，`get` 取回 JS 对象）                           |
| 导出函数参数为 `externref`（`startClientLogin(object)`）         | 成功进入 wasm 并调用 JS imports（随后因探针 stub 返回 `undefined` 触发 wasm `unreachable`） |
| `memory.grow(1026)`（17 页 → 1043 页 = 65.2 MiB）                | 成功                                                                                        |

**重要**：DevTools 返回 `{ module, instance }`，与官方 typings 的 `Promise<Instance>` 不一致；
适配层必须按形状归一化（`result.instance?.exports ? result.instance : result`），不要依赖
`instanceof` 或直接 `result.exports`。

## 2. CAP（cap.js）客户端事实

### 2.1 当前 admin 链路与 widget 依赖

- admin 加载自托管 widget：`widget@0.1.25.js`（14,377 bytes，
  `apps/server/apps/api/src/public/js/cap/widget@0.1.25.js`）；
  `CAP_CUSTOM_WASM_URL` 指向自托管 glue（`apps/admin/public/vendor/cap/cap_wasm.js`），
  求解器 wasm 为 `cap_wasm_bg.wasm`（36,032 bytes，`@cap.js/wasm@0.0.6`）。
- widget 使用：`document` / `createElement` / `customElements.define` / `HTMLElement` /
  `attachShadow` / `Blob` / `URL.createObjectURL` / `new Worker` / `navigator.hardwareConcurrency` /
  `fetch` / `window.open` / `new Function`（on* 属性回调）/ `crypto.subtle.digest`（无
  WebAssembly 时的 fallback）/ 动态 `import(wasmUrl)`。小程序 AppService 没有这些能力，
  **widget 本体不能直接搬**。
- 求解器 `cap_wasm_bg.wasm` 的实际二进制要求：

| 项                 | 值                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| imports            | 只有 1 个：`wbg.__wbindgen_init_externref_table`（函数）                                                                                               |
| exports            | `memory`、`solve_pow(i32,i32,i32,i32) -> i64`、`__wbindgen_export_0`（externref table）、`__wbindgen_malloc`、`__wbindgen_realloc`、`__wbindgen_start` |
| 表 / 内存 / global | funcref 28（fix）；externref 128（无 max）；memory min 17 页（1.06 MiB，无 max）；1 个可变 i32 global                                                  |
| target_features    | `mutable-globals`、`sign-ext`、`reference-types`、`multivalue`（无 SIMD / 无 bulk-memory）                                                             |
| 初始化             | 必须调用 `__wbindgen_start()`，触发 import 里的 `table.grow(4)` + 4 次 `table.set`                                                                     |

- glue `cap_wasm.js`（3,446 bytes）依赖标准 `WebAssembly.instantiate` /
  `instantiateStreaming` / `WebAssembly.Module` / `WebAssembly.Instance` / `Response` / `URL` /
  `fetch` / `TextEncoder` / `BigInt`；必须重写为 `WXWebAssembly.instantiate(path, imports)`，
  并通过 `__wbindgen_malloc` 写入 UTF-8 参数后调用 `solve_pow`，返回值用
  `BigInt.asUintN(64, result)`。
- 最小适配 glue 实测约 755 bytes（不含 UI / 请求 / PRNG）；Node 全协议验证通过，DevTools
  求解向量与 Node 完全一致（`cap-probe-salt01` / target `0000` → `73768`；target `0` → `5`；
  `0123456789abcdef` / `abcd` → `10318`）。

### 2.2 协议与耗时

- 服务端（`@cap.js/server@4.0.5`）：`POST /security/cap/challenge` 返回原始 body
  `{ challenge: { c, s, d }, token, expires }`；客户端按
  `salt = prng(token + i, s)`、`target = prng(token + i + 'd', d)`（d 是十六进制字符数，
  d=4 即 2 字节 / 16 bit 前缀）计算；`POST /security/cap/redeem` body
  `{ token, solutions: number[] }` 返回 `{ success, token, expires }`。
- 当前 seed 配置 `count=10, size=16, difficulty=4, ttl=3600`：10 个 16-bit 挑战期望约
  65 万次 SHA-256。
- 实测（不是手机）：Node 中 wasm 求解整组默认 10 个挑战约 **250–400 ms**；DevTools 单个
  16-bit 向量约 **70 ms**；本仓 `@walnut/crypto-sdk` 的纯 JS HMAC/SHA 实现（原 miniapp 内联版已收编）在
  桌面 Node 上 65,536 次约 **520 ms**（手机 iOS 无 JIT，预计慢数倍）。
- 小程序可用 WXWebAssembly 跑 `cap_wasm_bg.wasm`（优先），或用纯 JS SHA-256 兜底（慢、需真实
  设备评估体验）；不能依赖 widget 的 `crypto.subtle` fallback。

### 2.3 小程序接入标准 CAP 的额外阻塞（不是 WASM 问题）

- 端点已放开 `miniapp`（`SecurityCapController` 的 `@RequireClientType` 含 MINIAPP，
  且 CapFree / DeviceFree / LockFree / SignFree / Public）；但响应用了
  `@WalnutAdminDecoratorFreeResponse()`，body 是 cap.js 原生对象，**不是**统一
  `{ code, msg, data }` 信封；小程序 axios 拦截器目前一律 `unwrapEnvelope`，需要 raw 请求通道。
- `/security/cap/redeem` 只把 token 写进**签名 cookie** `CAPJS_TOKEN`（`signed=true`），响应
  body 里的 `token` 是未签名原值；小程序没有 cookie jar，`CapGuard` 只读
  `req.signedCookies`。需要后端为原生端加 token 传输/验签通道（如 header 桥或原生端显式
  `x-cap-token` 解析），或实现可携带签名 cookie 的桥；现有 `CapGuard` 对 miniapp 的
  `x-device-id` 已有 header 回落。
- `CLIENT_PROFILES[miniapp].cap = null`，且 app realm 默认 `requireCap=false`；要让小程序真的
  要求标准 CAP，需要改 `AuthPolicyService` / 端策略 / 验收测试；CAP 是全局硬门槛，不能只让
  客户端求解而不接 guard。

## 3. OPAQUE 客户端事实

### 3.1 `@serenity-kit/opaque@1.1.0` 二进制与 glue

| 项                 | 值                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESM 单文件         | 434,604 bytes；内联 base64 413,272 字符；解码 wasm **309,954 bytes**；仅 JS glue 约 21,332 bytes                                                                                                                                                                                                                                                                                                     |
| wasm imports       | **46 个函数**，全部来自模块名 `./opaque_bg.js`                                                                                                                                                                                                                                                                                                                                                       |
| wasm exports       | 18 个：`memory`、9 个协议函数（`startClientLogin` / `finishClientLogin` / `startClientRegistration` / `finishClientRegistration` / `startServerLogin` / `finishServerLogin` / `createServerSetup` / `createServerRegistrationResponse` / `getServerPublicKey`）、`__wbindgen_malloc/realloc/free/exn_store`、`__externref_table_alloc/dealloc`、`__wbindgen_externrefs`（table）、`__wbindgen_start` |
| 协议函数 ABI       | 客户端/服务端 5 个步进函数签名均为 `(externref) -> (i32,i32,i32)`（参数是 JS 对象，返回通过 externref 表 + 多返回值）；`getServerPublicKey(i32,i32)` 是字符串指针/长度                                                                                                                                                                                                                               |
| 表 / 内存 / global | funcref 130（fix）；externref 128（无 max）；memory min 17 页（1.06 MiB，无 max）；1 个可变 i32 global                                                                                                                                                                                                                                                                                               |
| target_features    | `bulk-memory`、`bulk-memory-opt`、`call-indirect-overlong`、`multivalue`、`mutable-globals`、`nontrapping-fptoint`、`reference-types`、`sign-ext`（**无 SIMD**）                                                                                                                                                                                                                                     |
| producers          | Rust 1.93 / wasm-bindgen 0.2.108 / walrus 0.24.5                                                                                                                                                                                                                                                                                                                                                     |

glue 依赖与适配点：

- 原包模块求值即调用 `WebAssembly.compile`（内联 base64 解码）→ `WebAssembly.instantiate` /
  `instantiateStreaming` → `instanceof WebAssembly.Instance`；小程序必须改成
  `WXWebAssembly.instantiate(path, imports)`（或 weapp-vite `?init`）并按 `{instance,module}`
  归一化。
- 需要 `TextEncoder` / `TextDecoder`（模块顶层创建 `TextDecoder('utf-8', { ignoreBOM: true,
  fatal: true })`）、`globalThis.crypto.getRandomValues`（同步）、`atob`（原 base64 路径；
  提取 wasm 后可不需要）；`@wevu/web-apis` 的 polyfill 覆盖 TextEncoder/TextDecoder/atob，
  但不提供 `crypto.subtle`，其 `crypto` fallback 是 `Math.random`，**不可用于认证**。
- glue 内定义了 `new Function(...)` 的 wasm-bindgen helper（`__wbg_new_no_args_...`），
  但实测注册/登录流程没有调用它；小程序禁止调用 `new Function`，需在升级/回归时监控。
- wasm 导出的 `externref` 参数、externref 表、bulk-memory 等特性在官方 docs 中未被逐项承诺；
  DevTools 已实测可用，**真机必须单独验证**。

### 3.2 实测数据（Node 模拟 + DevTools 探针）

- **Node 模拟（无标准 WebAssembly、使用 `@wevu/web-apis` polyfill）**：把 glue 的内联 wasm
  剥离（`435 KB → 约 21.9 KB`），用 `{instance,module}` 路径加载；完整注册 + 登录成功，
  客户端与服务端 `sessionKey` 相等；wasm 内存从 17 页涨到 **1043 页（65.2 MiB）**，
  `finishRegistration` / `finishLogin` 各约 **0.4–0.55 s**（桌面 Node/V8）。
- **DevTools 探针（SDK 3.18.2）**：同一份剥离后的 glue（CommonJS 包装）在小程序 AppService 中：
  - `WXWebAssembly.instantiate('/assets/opaque_bg.wasm', imports)` 成功，`__wbindgen_start`
    触发 externref table 初始化（128 → 132），`memory.grow(1026)` 成功（17 → 1043 页 =
    68,354,048 bytes）；
  - 完整 `startRegistration → finishRegistration → startLogin → finishLogin` 在页面内与
    服务端 wasm 函数同页调用通过，`sessionKeysEqual: true`；`finishRegistration` 404 ms、
    `finishLogin` 431 ms；
  - 同步随机数由 8 KiB `wx.getRandomValues` 预取池提供；整个（客户端+服务端同页）流程
    12 次调用 / 576 bytes；客户端单独一次登录约 3 次 / 128 bytes（`startLogin`），
    `finishLogin` 0 次；注册约 2 次 / 96 bytes。4 KiB 池足够几十次操作，但必须异步预取、
    耗尽 fail-closed。
- **注意**：DevTools 探针中的服务端 wasm 函数与客户端同页调用，不是真实 HTTP/后端
  联调；真实服务端使用同一个 npm 包，协议已由 Node 侧验证。

### 3.3 包体影响（实测主包 1284.8 KiB / 2048 KiB）

- 当前 `apps/miniapp` 主包 1284.8 KiB（1.25 MB），余量 **763.2 KiB**（781,536 bytes）。
- CAP：`cap_wasm_bg.wasm` 36,032 bytes + 最小适配 glue 约 0.75–2 KB；brotli 后 wasm 13,661
  bytes。
- OPAQUE：`opaque_bg.wasm` 309,954 bytes + 剥离内联 base64 后的 glue 约 21.9 KB；brotli 后
  wasm 90,230 bytes。**必须剥离原包 413,272 字符的内联 base64**，否则内联 + 独立 wasm 双重
  计费，主包会逼近/超过 2 MB。
- 两者都进主包估算约 1.65 MB（余约 400 KiB），未超 2 MB；若需腾余量可把 wasm 放独立分包
  （官方建议拆 wasm/分包；weapp-vite 7.13.0 的 `?init` 支持主包/独立分包/Worker 各自的包内
  路径），或用 `.wasm.br`（基础库 ≥ 2.14.0）。

### 3.4 构建集成线索

- `weapp-vite@7.13.0` 内置 `import init from './x.wasm?init'`：构建期发射非内联 wasm 资产，
  运行时调用 `WXWebAssembly.instantiate(path, imports)` 并归一化返回值；限制：
  不支持 `publicDir`、插件项目、lib mode、`?raw/?url/?inline` 组合、stateful bundledDev；
  不生成 wasm-bindgen/Emscripten glue，也不扩展微信运行时指令/Global/SIMD/import 支持
  （来源：`weapp-vite/dist/docs/vite-plugin.md` 与 `dist` 源码）。
- CAP 可直接用 `?init` + 自写小 glue；OPAQUE 需要构建期脚本把 `@serenity-kit/opaque` 的
  内联 base64 抽成 `.wasm` 资产并替换 loader（或 vendor 一份 22 KB 的 patched glue），并加
  升级/哈希/产物测试。

### 3.5 服务端与产品前置阻塞

- `/auth/opaque/user/login/start|finish` 目前 `@RequireRealm('admin')` +
  `@RequireClientType(ADMIN_WEB, ADMIN_DESKTOP)`；miniapp 属于 app realm / 原生载体，会 40122。
- app realm 现有账号密码是 Argon2 verifier（B4 无 WASM 路线），不是 OPAQUE registration
  record；切到 OPAQUE 需账号域/凭据迁移与产品/安全决策（不是单改客户端）。
- OPAQUE 登录入口同样受全局 CAP / Device / Sign 链约束；miniapp 的 CAP 策略
  （`CLIENT_PROFILES[miniapp].cap` / `requireCap`）与 cookie 传输问题见 §2.3；登录后 sign 通道、
  RT body 传输、会话绑定等需按现有 miniapp 通道核对。

## 4. 明确判定

### 4.1 标准 CAP 上小程序

- **cap.js widget 原样**：**不可行**（浏览器 DOM / Custom Element / Worker / Blob URL /
  `crypto.subtle`，小程序无这些 API）。
- **标准 CAP 协议 + 适配客户端**（WXWebAssembly 跑 `cap_wasm_bg.wasm`，或纯 JS SHA-256）：
  **可行但需适配**。WASM 求解器在 DevTools 已实测正确，Node 已跑通 challenge/redeem/validate；
  需要写小适配层、raw 响应通道、CAP token 的 cookie/header 桥、CAP policy 调整。
  真机性能/低版本基础库待验证；纯 JS fallback 预计明显更慢，不建议作为主路径。
- **建议下一步**：先做「CAP 适配客户端 + 后端 token/guard 桥」的最小端到端原型（不改登录
  账号模型），再在 iOS/Android 真机测 10 个 16-bit 挑战耗时与失败率。

### 4.2 OPAQUE 上小程序

- **可行但需适配；真机高风险待验**。
  - 已验证（DevTools + Node 模拟）：WASM 二进制特性、externref table/参数、路径加载、
    65.2 MiB 内存增长、完整注册/登录协议与同步随机池都能工作。
  - 适配项：提取 wasm/剥离内联 base64、路径加载 + `{instance,module}` 归一化、随机数池、
    `TextEncoder/TextDecoder`/atob 来源、构建产物与体积门禁；约 1–3 天前端胶水/构建，
    3–5 天真机回归（不含后端账号域/协议改造）。
  - **硬风险**：真机 iOS/Android 上 `reference-types`/externref 参数与 64 MiB Argon2 内存
    是否稳定；iOS JSC 无 JIT 下 Argon2 耗时与 ANR/内存回收；`new Function` helper 路径是否
    被触发；`@serenity-kit/opaque` 升级后 glue/内联布局变化。
  - 若真机任一项失败：不要硬推 OPAQUE 小程序原生；回到既有「app realm 传统口令」或 H5
    web-view 方案（既有调研已列）。
- **建议下一步（验收清单）**：
  1. 在真机（iOS + Android，各测最新与最低支持基础库）跑同一探针：路径加载返回形状、
     externref table/参数、CAP 求解向量、OPAQUE 注册/登录 `sessionKey`、`memory.grow` 到
     1043 页、Argon2 耗时与内存峰值。
  2. 测 `wx.getRandomValues` 池耗尽/冷启动/前后台切换的 fail-closed 与恢复；覆盖 Worker
     （只允许 1 个；wasm 放 worker 目录外）方案。
  3. 做真实后端联调：OPAQUE 端白名单/realm、CAP token 传输与 CapGuard、设备/sign/RT 通道。
  4. 构建期自动化：wasm 抽取、sha256、内联 base64 禁止回潮、主包体积门禁、升级回归向量。

## 5. 关键证据路径

- 小程序当前构建/体积门禁：`apps/miniapp/weapp-vite.config.ts`、
  `apps/miniapp/scripts/check-main-package-size.ts`、`apps/miniapp/package.json`。
- CAP 资产与接口：`apps/admin/public/vendor/cap/cap_wasm.js`、
  `apps/admin/public/vendor/cap/cap_wasm_bg.wasm`、
  `apps/server/apps/api/src/public/js/cap/widget@0.1.25.js`、
  `apps/server/apps/api/src/modules/security/cap/cap.controller.ts`、
  `apps/server/libs/security/src/cap/cap.service.ts`、
  `apps/server/libs/guards/src/guards/cap.guard.ts`。
- OPAQUE 包与接入：`node_modules/.pnpm/@serenity-kit+opaque@1.1.0/node_modules/@serenity-kit/opaque/esm/index.js`、
  `apps/server/libs/auth/src/modules/opaque/core/opaque.core.service.ts`、
  `apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts`。
- 运行期限制基线：
  `apps/docs/src/zh-CN/content/industry-research/miniapp-login-research.md`、
  `apps/docs/src/zh-CN/content/industry-research/miniapp-password-login-without-wasm-research.md`、
  `apps/miniapp/AGENTS.md`。
- 官方文档：
  <https://developers.weixin.qq.com/miniprogram/dev/framework/performance/wasm.html>、
  <https://developers.weixin.qq.com/miniprogram/dev/api/device/crypto/wx.getRandomValues.html>、
  <https://developers.weixin.qq.com/miniprogram/dev/framework/workers.html>。
