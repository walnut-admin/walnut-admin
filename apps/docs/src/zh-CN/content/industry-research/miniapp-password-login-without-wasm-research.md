# 小程序账号密码登录（无标准 WebAssembly）调研（2026-12）

> **状态：调研 · 2026-12-12 定版（as-of 快照，不随代码维护）。**
>
> **2026-12-16 现状追记（优先于下文）**：WXWebAssembly 路径已验证并**全量上线**——miniapp 采用
> 标准 CAP（`capSolver:'cap-wx'`）+ 统一 OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI +
> 强度检查），构建期抽取 cap/opaque WASM 与 glue（`apps/miniapp/scripts/extract-wasm-assets.ts`）；
> 原「传统口令 + Argon2id」与纯 JS OPAQUE 路线均未采用；CAP 等价例外 / 2027 门禁已移除（例外登记表
> 为空）；DevTools 闭环通过（unit 512/51 files、build 主包 1688.4 KB/2048.0 KB、automator 10/10、
> 真实后端 auth-wasm e2e 1/1），iOS / Android 真机兼容性待人工。全文保留调研时点判断与威胁模型。
>
> **范围**：小程序运行期没有标准 `WebAssembly` 的前提下，如何落地「账号密码 + 手机验证码 +
> 邮箱验证码」登录；重点评估**纯 JS OPAQUE**、**SRP/PAKE**、**传统口令 over TLS**、
> **OTP 优先**四条路线，并回答「是否值得为小程序做纯 JS OPAQUE」。
>
> **前置阅读**：
> [小程序账号登录方案调研](./miniapp-login-research.md)（WXWebAssembly 承载 OPAQUE 的实测与
> 工作量排序）、[微信小程序快捷登录最新调研](./wechat-miniapp-login-latest-research.md)
> （已作废的微信链路，仅作历史参照）、
> [App 登录计划](../plans/auth-app-otp-login-plan.md)（B2–B4 的批次与接口草案）。
>
> **与计划的关系**：计划 §9 已经给出「传统口令 + Argon2id」的方向与 B4 接口草案；本篇不替代
> 计划，只补三样计划里没有展开的东西：微信运行期的**官方事实与边界**、四条路线的**证据化对比**
> （尤其是纯 JS OPAQUE 为什么不做）、以及**威胁模型 / 安全参数 / 与现有表的接缝**。
>
> **证据口径**：微信能力以 `developers.weixin.qq.com` 官方页为准（逐条标注「最后编辑于」）；
> 库事实来自本仓 `node_modules` 与 npm registry / GitHub 源码；仓库接缝来自本仓实际代码。
> 官方文档更新频繁，落地前请按 Sources 重核。
>
> **一句话结论**：**推荐方案 C —— app 旧账号隔离维度 使用「传统口令 over TLS + 服务端 Argon2id +
> 严格限流 + 设备绑定 + 敏感操作 OTP step-up」；不为小程序做纯 JS OPAQUE，也不引入 SRP。**
> admin 旧账号隔离维度 继续用现有 OPAQUE，两个 旧账号隔离维度 的账号与口令**不是同一套**（当前设计也不允许
> 跨 旧账号隔离维度 登录），因此不存在「两套密码真源」；若未来要同一人跨端，那是独立的身份互联项目，
> 不能靠在同一行同时写 OPAQUE 与 Argon2 verifier 来解决。

## 所有者裁决与实施口径（2026-12-12）

以下口径与[实施计划](../plans/self-built-qr-device-login-plan.md)及
[App 登录计划](../plans/auth-app-otp-login-plan.md)一致；与后文冲突时以计划为准：

1. **小程序登录 = 账号密码（手机/邮箱标识）+ 手机/邮箱 OTP**；微信 legacy 默认关闭、只保留不扩展。
2. **小程序是 app 旧账号隔离维度（`app-user`），不扫 admin-web**；扫码登录由
   [QR 调研](./self-built-qr-login-research.md)与实施计划接管，确认端当时记为 `admin-mobile`
   （历史值：K7c 已完全删除；现为 `miniapp` / `mobile-app` 的 admin 会话）。
3. **路由以 B4 的 `/auth/app/password/*` 为基线**：`login` / `set` / `change` /
   `reauth/otp/send` / `reauth/otp/verify`。**forget / reset 不在 B4**，列为 P1（需要时另立批次）；
   本篇不再把 `/auth/password/*` 当现行契约。
4. **实施批次与顺序以 `auth-app-otp-login-plan.md` 的 B2/B3/B4 为准**；本篇只给成本拆分与验收，
   **不承诺「1–2 周」总工期**。
5. **安全项独立验收**：Argon2 原生依赖、HIBP、pepper、新设备 step-up、渗透测试各自有单独判据，
   不合并进「P0 完成」。

## 0. 结论速查

| 方案                                                             | 结论         | 关键理由                                                                                                                                                |
| ---------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. 纯 JS OPAQUE（无 WASM），与服务端 `@serenity-kit/opaque` 互通 | **不采用**   | 没有找到可用的纯 JS RFC 9807/opaque-ke 实现；自研等于重写 OPRF + 3DH + envelope + opaque-ke 序列化；客户端 Argon2id 在 iOS 无 JIT 的 JSC 上慢到不可接受 |
| A2. `WXWebAssembly` 承载 OPAQUE（仍是 WASM，只是换加载方式）     | **暂不采用** | 本仓已有 Node 模拟通过，但真机 `Table.set/grow`、path-only 加载、iOS 差异未验；工作量 8–12 人日起且失败即止损                                           |
| B. SRP / PAKE 纯 JS                                              | **不采用**   | RFC 5054 是 2007 年 Informational、SHA-1 与 1024/1536 位群；verifier 泄漏可冒充服务端并离线猜；维护中的 JS 库几乎没有                                   |
| C. 传统口令 over TLS + 服务端 Argon2id + 限流/设备/step-up       | **主方案**   | 小程序零密码学依赖；与 app 旧账号隔离维度 现状（用户没有 OPAQUE 记录）吻合；工程与运维成熟；风险可被限流、pepper、HIBP、设备绑定与 OTP step-up 压住     |
| D. 小程序不输密码，OTP 为主，密码只在 admin Web                  | **降级方案** | 安全性最好、实现最省，但不满足「账号密码登录」的产品要求；作为 owner 不接受 C 时的兜底                                                                  |

**三个必须先记住的结论：**

1. **微信小程序没有标准 `WebAssembly` 全局对象**（本仓实测与社区一致口径；官方只提供
   `WXWebAssembly`），后者只提供 `instantiate(path, imports)`，不提供 `compile`/`validate`，
   且 wasm 必须在代码包内。`@serenity-kit/opaque` 的 glue 依赖 `WebAssembly.compile` +
   内联 base64，不能直接跑。
2. **OPAQUE 的 registration record 不能反推出传统口令哈希**。想在同一个账号上同时支持
   OPAQUE 登录与传统口令登录，必须在**写口令时**同时拿到明文并写两份 verifier；只在 admin
   浏览器里跑 OPAQUE 是拿不到 Argon2 verifier 的。这是「两套密码真源」问题的根。
3. **OPAQUE 不防在线猜测**（RFC 9807 明说 online guessing 仍可能）。即使上 OPAQUE，也仍然
   需要限流、锁定、设备绑定与审计；这些工作与传统口令方案完全重叠。

## 1. 微信小程序 2026 年的运行期事实

### 1.1 JS 引擎：iOS 无 JIT，Android 是 V8

【官方】[运行环境](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/env.html)
（最后编辑于 2026-08-10）给出的事实：

| 运行环境             | 逻辑层引擎       | 视图层引擎                   |
| -------------------- | ---------------- | ---------------------------- |
| iOS / iPadOS / macOS | JavaScriptCore   | WKWebView                    |
| Android              | V8               | 微信 XWeb（Mobile Chromium） |
| Windows              | Chromium 内核    | Chromium 内核                |
| 开发者工具           | NWJS 或 Electron | Chrome WebView               |

官方原文：**「JavaScriptCore 无法开启 JIT 编译 (Just-In-Time Compiler)，同等条件下的运行性能
低于其他平台。」** 这句话对纯 JS 密码学是致命的：Argon2id、ristretto255 标量乘、SHA-512
在 iOS 上都会比 Android 慢一个档位，且不能靠 Worker 完全绕开（见 1.4）。

### 1.2 动态执行与标准库：没有 eval / new Function

【官方】[JavaScript 支持情况](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/js-support.html)
（最后编辑于 2026-08-10）：

- 不支持 `eval` 执行 JS；
- 不支持 `new Function` 创建函数（`new Function('return this')` 除外）；
- 基础库内置 `core-js` Polyfill，但**语法差异**（如 `async/await`）要靠构建期转译；
- iOS 15 及以下的 `Promise` 是 `setTimeout` 模拟的 Polyfill，时序与标准不同。

这意味着「把某个纯 JS 密码学库原样塞进小程序」不是配置问题：库不能依赖动态求值、不能依赖
`window`/`document`、不能假设微任务时序。

### 1.3 WebAssembly：只有 `WXWebAssembly`，且不是完整标准实现

【官方】[WXWebAssembly](https://developers.weixin.qq.com/miniprogram/dev/framework/performance/wasm.html)
（最后编辑于 2026-06-16）的原文要点：

- 「WXWebAssembly 类似于 Web 标准 WebAssembly」——**类似，不是同一个全局对象**；
- 基础库 **v2.13.0** 起可在小程序全局访问 `WXWebAssembly`；
- 基础库 **v2.15.0** 起可在 Worker 内使用；
- 基础库 **v2.18.1** 起插件支持；
- `WXWebAssembly.instantiate(path, imports)` 与标准 `instantiate` 类似，差别是**第一个参数
  只接受字符串类型的代码包路径**，指向代码包内 `.wasm` 文件（支持 `.wasm` 与 `.wasm.br`）；
- 支持 `WXWebAssembly.Memory` / `Table` / `Global`；
- **export 支持函数、Memory、Table；iOS 平台暂不支持 export `Global`**；
- 基础库 v2.14.0 起支持 `.wasm.br` 与 `WXWebAssembly.Global`；
- 微信 8.0.25 起支持 SIMD；
- Worker 内使用时 `.wasm` 必须放在 worker 目录外（worker 目录只打包 `.js`）。

本仓 `miniprogram-api-typings@5.3.1` 的 `lib.wx.wasm.d.ts` 与官方口径一致：`WXWebAssembly`
命名空间只声明了 `instantiate(path: string, imports?)`，没有 `compile` / `validate`；
`Exports` 的类型是 `Function | Memory | Table`，不含 `Global`。

**标准 `WebAssembly` 不存在**这一点，官方页面没有正面承诺，但生态实践一致：wasm-pack /
emscripten 产物在小程序里会报 `WebAssembly is not defined`，通用做法是把 glue 里的
`WebAssembly` 替换为 `WXWebAssembly` 并改写 `instantiateArrayBuffer`。本仓
`apps/miniapp/src/api/auth.ts` 的运行期探测也把「标准 `WebAssembly`」列为 OPAQUE 的硬前提，
真机/DevTools 均为 `undefined`。这条属于**社区/本仓实测口径**，落地前仍应真机复核。

补充一条社区证据（**不代表微信官方实现**）：dimina 的 `WXWebAssembly` 文档明确列出其原生
实现不支持「非函数 import、`Table.set/grow`、streaming、shared memory、WASI」等；它用的是
WAMR 解释器，不能直接推导微信行为，但说明「`Table.set/grow` 必须真机验证」不是杞人忧天。
同目录 [miniapp-login-research.md](./miniapp-login-research.md) 已把这条列为 spike 的第一
止损判据。

### 1.4 `wx.createWorker`：只能一个、不能调 `wx.*`、不能共享内存

【官方】[多线程 Worker](https://developers.weixin.qq.com/miniprogram/dev/framework/workers.html)
（最后编辑于 2026-08-21）：

- Worker 运行在单独的全局上下文与线程，**不能直接调用主线程的方法**；
- 主线程与 Worker 用 `postMessage` / `onMessage` 通信，数据是**复制**不是共享；
- **Worker 最大并发数量为 1 个**，创建下一个前必须 `Worker.terminate()`；
- **Worker 内不支持 `wx` 系列的 API**；
- Worker 内代码只能 `require` 指定 Worker 路径内的文件；
- Worker 目录内只支持 JS 文件，其他静态文件必须放在目录外；
- 基础库 v2.27.3 起可把 worker 代码打成**分包**，用 `wx.preDownloadSubpackage` 预下载。

`wx.createWorker` 页面另有一条对 iOS 很关键：`useExperimentalWorker: true` 时 iOS 下 Worker
的 JS 运行效率比非实验 Worker 提升数倍，但「存在极小概率会在系统资源紧张时被系统回收」，
需要配合 `worker.onProcessKilled` 重建。

对密码方案的直接影响：**Worker 可以把 Argon2id/纯 JS PAKE 从 UI 线程挪走，但不能消除总耗时，
也不能让 Worker 调 `wx.getRandomValues`**（它不属于 `wx` API 白名单）；随机数必须在主线程预取
后传进去，或使用纯 JS 的 CSPRNG 兜底（后者不应作为密码学随机源）。

### 1.5 WXS：视图层的受限脚本，不是密码学运行期

【官方】[WXS](https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxs/index.html)
（最后编辑于 2026-08-10）：「WXS（WeiXin Script）是内联在 WXML 中的脚本段……从语法上看，
WXS 类似于有少量限制的 JavaScript。」

WXS 运行在视图层，用于模板内的少量数据处理与事件响应；它不是通用 JS 运行时，没有
`WebAssembly`，也不适合承载 OPRF/Argon2 这类计算。**不要把它当成「绕过 AppService 限制」的
密码学载体。**

### 1.6 安全随机数与存储

【官方】[wx.getRandomValues](https://developers.weixin.qq.com/miniprogram/dev/api/device/crypto/wx.getRandomValues.html)：

- 基础库 **2.15.0** 起支持；
- 功能描述原文是「获取**密码学安全随机数**」；
- Promise 风格调用；`length` 为字节数，最大 1048576；
- 成功回调返回 `randomValues: ArrayBuffer`。

但小程序**没有标准 WebCrypto**：官方 API 面只有 `wx.getRandomValues` 这一条密码学随机数接口，
没有 `crypto.subtle` 的等价物；`@wevu/web-apis` 也不注入 WebCrypto。本仓因此在小程序侧手写了
`apps/miniapp/src/utils/hmac-sha256.ts`（纯 JS SHA-256/HMAC，仅依赖 `Uint8Array`/`DataView`），
并在 `旧 wechat-sign 兼容模块（Round7 已删除）` 用它做 per-session 签名。这是「纯 JS 密码学在小程序
可行」的先例，但 HMAC-SHA256 的复杂度与 PAKE 完全不是一个量级。

存储方面：`wx.setStorage` 是应用沙箱内的本地存储，**不是加密存储**，也没有 Keychain 等价物。
现有小程序把 RT jti、signKey 放在 storage；密码登录方案**不得**把明文口令落 storage，
「记住我」最多存标识（现有 `setRememberedUserName` 已经是这个口径）。

### 1.7 代码包预算

【官方】[分包加载](https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages.html)：
主包 / 单个分包不超过 **2MB**，所有分包合计不超过 **30MB**（服务商代开发另有 20MB 口径）。
本仓 `apps/miniapp/scripts/check-main-package-size.ts` 把主包上限钉在 2MB，并在构建后检查。
任何「把密码学库塞进主包」的方案都必须先过这道门禁。

### 1.8 对 OPAQUE 的含义

`@serenity-kit/opaque@1.1.0` 的 ESM 产物是**单文件 434,604 字节**，WASM 以 base64 内联
（解码后约 310KB），模块求值时就调用 `WebAssembly.compile` / `instantiate`。在小程序里：

- 标准 `WebAssembly` 不存在 → 必须换 `WXWebAssembly`；
- `WXWebAssembly.instantiate` 只吃**代码包路径**，不能吃 `ArrayBuffer` → 必须把 base64 提取成
  真实 `.wasm` 资产并保证构建产物保留；
- glue 里还有 `instanceof WebAssembly.Instance`、`TextDecoder`、`atob` 等依赖 → 需要 shim；
- 真机 `Table.set/grow` 对 externref 的支持**未验证**，而 wasm-bindgen 的
  `__wbindgen_init_externref_table` 会直接用到它；
- iOS 不支持 export `Global`，若某个 wasm 模块依赖 Global 导出会直接失败。

同目录 [miniapp-login-research.md](./miniapp-login-research.md) 已用 Node 模拟跑通 path-only
shim + 注册/登录，但明确标注「真机 `Table.set/grow` 未验证，spike 必做，失败即止损」。本篇
不重复那套实验，只把它作为 A2 路线的成本基线：**8–12 人日（仅 OPAQUE）＋真机回归**。

## 2. 现有 OPAQUE 实现与客户端原语

### 2.1 服务端栈

- 依赖：`apps/server/package.json` 的 `@serenity-kit/opaque`（catalog 钉 **1.1.0**）；
  `apps/admin`、`apps/miniapp`、`apps/e2e` 也各自声明了同一版本。
- 协议：包 README 明确写「A JavaScript implementation of the OPAQUE protocol based on
  [opaque-ke](https://github.com/facebook/opaque-ke)」，链接到 **RFC 9807**；并附
  7ASecurity 的渗透测试/白盒评审报告。
- 底层：`serenity-kit/opaque` 的 `Cargo.toml` 依赖 `opaque-ke = "4.0.0"`（features 含
  `argon2`）、`wasm-bindgen`、`argon2 0.5`、`base64 0.22`、`serde`。
- 序列化：`src/lib.rs` 里所有 wire 消息都是 `BASE64.encode(...serialize())` /
  `base64_decode(...deserialize())`；也就是说，**互操作要求逐字节复刻 opaque-ke 的 serde
  布局**，不是「按 RFC 写一遍就算」。
- 默认套件：README 写默认用 **ristretto255** 做 OPRF 与 group；对应 RFC 9807 的
  `ristretto255-SHA512` 配置（HKDF-SHA-512 / HMAC-SHA-512 / SHA-512 / Argon2id）。
  另有 `@serenity-kit/opaque-p256` 的 P-256 变体，但服务端当前没有用。
- 密钥拉伸：`client.startLogin/startRegistration` 的 `keyStretching` 默认是
  `"memory-constrained"`，即 **Argon2id m=2^16（64MiB）、t=3、p=4**；README 注明 M1 上约 1 秒。
  RFC 推荐档是 m=2^21-1、t=1、p=4（README 说 2^21 在浏览器会崩，所以减 1），M1 上约 13 秒。
- 服务端 setup：`AUTH_OPAQUE_SECRET`（`jwt.opaque.secret`），应用名 `app.name` 作为
  `identifiers.server`，客户端 identifier 是 `userName`。改动 setup / identifiers 会让所有
  已存 registration record 失效（`opaque.core.service.ts` 的失败分类已经覆盖这类情况）。
- 登录状态：`SERVER_STATE` 写 Redis（30s TTL），finish 时读；scope 分 `login` / `unlock` /
  `reauth`；失败统一 40103，并对不存在的用户走等时假计算（`opaque.core.service.ts`）。

### 2.2 端点与准入

`apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts`：

- `login/start|finish`、`login/client-error`、`register/start|finish`、
  `change-password/start|finish`、`reauth/start|finish|otp/send|otp/verify`、
  `password/forget/send|start|finish`。
- `finishLogin` 显式 `assertEndpointClientAllowed(clientContext, [ADMIN_WEB, ADMIN_DESKTOP])`；
  也就是说**小程序即使能跑 OPAQUE，也会被 40122 拒绝**。这是当前的有意边界，不是遗漏。
- `register` / `change-password` 都要求一次性 reauth ticket（旧口令 OPAQUE 或已验证身份的
  OTP），ticket 300s、Redis 只存 SHA-256、GETDEL 单次消费；忘记口令走匿名 OTP → OPAQUE reset。
- 口令身份落在 `sys_user_identity`：`type='password'`、`purpose='login'`、`value` 是
  AES-256-GCM 密文（AAD `sys_user_identity`）、`valueHash` 是盐化 HMAC、`maskedValue='********'`。
  实体见 `apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts`，
  唯一索引 `(user_id, type, purpose)`。

### 2.3 客户端到底需要哪些原语

按默认 `ristretto255-SHA512` 套件与 RFC 9807 §6.4 / §6.5：

| 原语                                                                      | 用途                                               | 默认套件是否需要 |
| ------------------------------------------------------------------------- | -------------------------------------------------- | ---------------- |
| ristretto255 群运算（hash-to-group、标量乘、encode/decode、常量时间比较） | OPRF 盲化/解盲、3DH 的 DH                          | **需要**         |
| SHA-512                                                                   | Hash / 派生                                        | **需要**         |
| HKDF-SHA-512                                                              | key schedule（`DeriveKeys` / `Store` / `Recover`） | **需要**         |
| HMAC-SHA-512                                                              | 3DH 的 MAC                                         | **需要**         |
| Argon2id                                                                  | 客户端 KSF（默认 64MiB/t=3/p=4）                   | **需要**         |
| CSPRNG                                                                    | blind、标量、密钥                                  | **需要**         |
| X25519 / Curve25519                                                       | 仅 RFC 9807 的可选 `3DH Curve25519` 实例           | 默认不需要       |
| HPKE                                                                      | **不在 RFC 9807 的 3DH 套件里**                    | 不需要           |

> 任务描述里提到「Curve25519/HKDF/HMAC/HPKE」；按本仓实际实现纠正：默认套件是
> **ristretto255 群 + SHA-512 家族 + Argon2id**，3DH 用的是 ristretto255 群上的 DH，
> 不是 X25519；HPKE 不参与。若换 P-256 套件，则是 P-256 + SHA-256 家族。这个纠正很重要：
> 纯 JS 客户端要复刻的是 **ristretto255 OPRF + 3DH**，而不是「X25519 + HPKE」。

### 2.4 是否已有纯 JS 实现 / JS 端口能互通

| 库                                          | 协议/套件                           | 运行期                                             | 能否与服务端互通                 | 结论                   |
| ------------------------------------------- | ----------------------------------- | -------------------------------------------------- | -------------------------------- | ---------------------- |
| `@serenity-kit/opaque@1.1.0`                | RFC 9807，opaque-ke 4，ristretto255 | WASM（wasm-bindgen，内联 base64）                  | 能（服务端就是它）               | 小程序跑不了           |
| `@cloudflare/opaque-ts@0.7.5`（repo 0.9.0） | **draft-07**，非 RFC 9807           | 纯 TS，但用 **WebCrypto** + `@cloudflare/voprf-ts` | **不能**（draft 与 wire 都不同） | 排除                   |
| `@nthparty/opaque@0.3.0`（2021）            | 旧草案                              | `libsodium-wrappers-sumo`（WASM）+ `oprf`          | 不能                             | 排除                   |
| `@structured-id/opaque@2.2.2`（2026-12）    | RFC 9807，但 **Pallas 曲线**        | 纯 JS（`@noble/curves` + `@noble/hashes`）         | **不能**（群不同，序列化不同）   | 新、未见审计声明，排除 |
| 自研纯 JS 端口                              | RFC 9807 + opaque-ke 4 serde        | 纯 JS                                              | 理论可，但需逐字节复刻           | 不划算                 |

关键事实：

- `@serenity-kit/opaque` 的 npm `files` 只有 `index.d.ts` / `esm/index.js` / `cjs/index.js`，
  **没有纯 JS build**；ESM 里是内联 WASM。
- `@cloudflare/opaque-ts` 的 README 明确写「IETF Draft: OPAQUE v07」，依赖
  `@cloudflare/voprf-ts` 与 WebCrypto；它既不是 RFC 9807，也不能在无 `crypto.subtle` 的
  小程序里跑。
- 2026 年出现了个别「RFC 9807 + noble」的实验实现（例如 `@structured-id/opaque` 的 Pallas
  版本），但没有一个声称与 opaque-ke 的 base64 serde 互通，也没有看到审计与测试向量背书。
  把它们接进生产登录链，风险高于收益。
- 即使自研，还要处理 **KSF 参数一致性**：OPAQUE 的 registration record 不携带 Argon2id
  参数；注册与每次登录必须使用同一组 `keyStretching`，否则派生口令不同、登录必然失败。
  这意味着「admin 用 64MiB/t=3/p=4、小程序用低参数」是行不通的，除非全端统一改参数并重新
  注册所有口令。

**结论：不存在「拿来即用」的纯 JS OPAQUE 客户端；A 不是选库，是自研密码学协议栈。**

## 3. 备选方案对比

### 3.1 方案 A：纯 JS OPAQUE（无 WASM）

**要做什么**：用 `@noble/curves` 的 ristretto255 + `@noble/hashes` 的 SHA-512/HKDF/HMAC/
Argon2id，按 RFC 9807 实现 OPRF、envelope store/recover、3DH AKE、key schedule，并复刻
opaque-ke 4 的 serde 布局与 base64 包装；还要与现有 `AUTH_OPAQUE_SECRET`、identifiers、
server static public key 对齐。

**评估**：

| 维度     | 结论                                                                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 库成熟度 | 没有维护中的、与 opaque-ke 互通的纯 JS 实现；`@structured-id/opaque` 是 Pallas 且 2026-12 才发布                                                                            |
| 包体     | `@noble/curves` unpacked 约 1.64MB、`@noble/hashes` 约 0.93MB；tree-shake 后虽小，但 ristretto255 + SHA-512 + HKDF + HMAC + Argon2 的组合在主包 2MB 预算下必须分包/按需加载 |
| 性能     | noble 官方 README 警告「Argon2 can't be fast in JS……比原生慢 5 倍」；iOS 逻辑层 JSC 无 JIT；默认 KSF 64MiB 在纯 JS 下是数秒到十几秒量级（需真机实测），登录体验不可接受     |
| 维护     | opaque-ke 升级会改 serde / 协议细节；自研端口要跟着升级并重跑互通向量                                                                                                       |
| 安全     | 自研密码学、JS 常量时间难保证、随机数要跨 `wx.getRandomValues` 异步池；没有第三方审计                                                                                       |
| 互操作   | 必须逐字节匹配 opaque-ke 4 的序列化与套件；RFC 只保证协议一致，不保证 wire 一致                                                                                             |

**结论：不采用。** 只有当「已有审计过的、与 opaque-ke 互通的纯 JS 实现 + 真机性能达标 +
包体达标」三条同时满足时，才值得重新评估。

#### A2：`WXWebAssembly` 承载 OPAQUE（对照项）

这不是「纯 JS」，但它是「继续用 OPAQUE」的唯一现实路径：把内联 base64 提取成 `.wasm` 资产，
用 `WXWebAssembly.instantiate(path, imports)` 替换标准 `WebAssembly`，补 `Instance` /
`TextDecoder` / `atob` / 随机池 shim。本仓已做 Node 模拟，但真机 `Table.set/grow` 未验；
工作量 8–12 人日（仅 OPAQUE），失败即止损。**不建议在 P0/P1 投入**；若 owner 坚持 OPAQUE，
先做 1–2 天真机 spike，只验证 path 加载、`Table.set/grow`、iOS/Android 差异三件事。

### 3.2 方案 B：SRP / PAKE 纯 JS

**事实**：

- RFC 5054（2007-11）是 **Informational**，描述 SRP-6 作为 TLS 认证方法；用 SHA-1 计算
  `x`/`u`/`k`，推荐 1024/1536 位附录 A 群，2048–8192 位可选。
- RFC 5054 自己写明的风险：verifier 被窃取可**冒充服务端**并对口令做离线字典攻击；在线猜测
  要靠限流；用户名明文传输；群参数必须可信（防 trapdoor prime）。
- 与 OPAQUE 相比，SRP 没有 OPRF 的预计算抵抗，verifier 泄漏的后果更重；它也不是 RFC 9807
  那种「服务器全程不见口令」的协议。

**JS 库现状**：

| 包                       | 版本/时间       | 问题                                             |
| ------------------------ | --------------- | ------------------------------------------------ |
| `srp`                    | 0.2.0 / 2013    | 依赖 `bignum`（原生 addon），小程序不可用        |
| `secure-remote-password` | 0.3.1 / 2018    | 纯 JS（jsbn），但多年未维护，API/安全细节需自审  |
| `fast-srp-hap`           | 2.0.5 / 2026-11 | HAP 专用，Node `crypto` 口径，不保证小程序运行期 |

用 `@noble/hashes` + BigInt 自组 SRP-6a 在技术上可行（小程序有 BigInt，模幂比 Argon2 轻），
但等于自研协议 + 自选/校验群参数 + 自己处理 `A % N = 0` / `B % N = 0` / 时序等细节；审计面
不比纯 JS OPAQUE 小，收益却更低。

**结论：不采用。** 它需要服务端新增一套 verifier 与协议，不能复用 OPAQUE 记录；安全性不优于
传统口令 + Argon2id + 限流，却多了一套自研/半自研协议与群参数风险。

### 3.3 方案 C：传统口令 over TLS + 服务端 Argon2id

**怎么做**：小程序把口令放在 HTTPS body 里提交；服务端用 Argon2id（+ pepper）校验，
配合限流、锁定、设备绑定、审计与敏感操作 step-up。客户端不做任何本地哈希/加密。

**威胁模型**（详见 §4.1）：

| 威胁               | 说明                                   | 处置                                                              |
| ------------------ | -------------------------------------- | ----------------------------------------------------------------- |
| 网络窃听/中间人    | TLS 终止点之前是密文；终止点之后是明文 | HTTPS only、TLS 1.2+、HSTS、受控反代、关闭 ingress body 日志      |
| 服务端可观测口令   | 应用服务器在登录瞬间拿到明文           | 不落日志/不埋点/不进 crash；内存 best-effort 清理；最小权限；审计 |
| 数据库拖库         | Argon2id + pepper，攻击者仍需逐口令猜  | 内存硬 KDF、pepper 放 KMS/env、HIBP 阻断常见口令、监控            |
| 撞库/凭证填充      | 用户复用其他站点的口令                 | HIBP、限流、设备绑定、新设备 OTP step-up、异常告警                |
| KDF CPU DoS        | 每次尝试都吃 46–64MiB 内存             | 限流在 KDF 之前、并发信号量、队列超时、42901                      |
| 内部人/日志        | 请求体日志、APM、错误上报              | 统一脱敏、auth 路径不记 body、测试断言                            |
| 客户端恶意/被 root | storage 可读、RT 可偷                  | 不存口令；RT 短 TTL + reuse detection；敏感操作 step-up           |
| 钓鱼               | 小程序内难以仿冒，但可诱导用户         | 官方入口、OTP step-up、用户教育                                   |

**优点**：零客户端密码学依赖；与 app 旧账号隔离维度 现状吻合（app 用户没有 OPAQUE 记录）；工程/运维
成熟；Argon2id 参数可版本化、可渐进升级；与 OTP 登录共用设备/限流/审计/令牌链路。

**缺点**：服务端在 TLS 终止点与每次小程序登录都能看到明文；口令复用/撞库风险真实存在；
Argon2 内存成本需要容量规划；需要补一套传统口令的安全运营（HIBP、锁定、告警）。

**结论：主方案。**

### 3.4 方案 D：小程序不输密码，OTP 为主

**做法**：小程序只提供手机 OTP / 邮箱 OTP；密码登录只在 admin Web 保留（继续 OPAQUE）。
小程序 UI 用 capabilities 隐藏密码 tab。

**评估**：安全性最好（没有小程序侧口令面），实现最省；但**不满足「账号密码登录」的产品要求**。
如果 owner 不能接受「服务端可见口令」，D 是唯一诚实的降级；不要用「本地密码只做解锁」之类
的伪实现来糊弄需求。

### 3.5 横向对比

| 维度                 | A 纯 JS OPAQUE       | A2 WXWebAssembly | B SRP                 | C 传统口令              | D OTP 优先 |
| -------------------- | -------------------- | ---------------- | --------------------- | ----------------------- | ---------- |
| 小程序运行期         | 纯 JS 可跑但慢       | 需真机 spike     | 纯 JS 可跑            | 原生 HTTPS              | 原生 HTTPS |
| 客户端密码学         | 自研整套             | WASM + shim      | 自研 SRP              | 无                      | 无         |
| 服务端改动           | 与现有记录互通或迁移 | 基本不动         | 新协议/新 verifier    | 新 KDF/校验/限流        | 小         |
| 与 admin OPAQUE 关系 | 同一记录             | 同一记录         | 无关                  | **不同账号**            | 不同账号   |
| 安全增益             | 服务器不见口令       | 同左             | 比明文好，弱于 OPAQUE | 服务器可见口令，但可控  | 无口令面   |
| 主要风险             | 自研密码学/性能/包体 | 真机兼容/维护    | 群参数/库腐烂         | 撞库/KDF DoS/日志       | 不满足需求 |
| 工作量               | 数周–数月 + 审计     | 8–12 人日 + 真机 | 2–4 周                | 按 B2/B3/B4 拆（中-高） | 低         |
| 结论                 | 不做                 | 暂不做           | 不做                  | **主方案**              | 降级       |

### 3.6 是否值得为小程序做纯 JS OPAQUE

**结论：现在不值得。** 四个理由：

1. **没有可复用的实现**：不是引入一个库，而是自研 RFC 9807 + opaque-ke 序列化 + ristretto255
   OPRF + 3DH；审计成本远高于收益。
2. **性能不可接受**：默认 KSF 是 64MiB Argon2id；纯 JS 比原生慢约 5 倍，iOS 逻辑层还无 JIT。
   登录是高频路径，几秒以上的等待会直接毁掉产品体验。
3. **包体与运行期限制**：主包 2MB；`WXWebAssembly` 只吃代码包路径；Worker 只能一个且不能调
   `wx.*`；随机数 API 是异步的，而 OPAQUE 客户端 API 是同步的。
4. **收益被高估**：OPAQUE 不防在线猜测；小程序侧仍然要限流/设备/审计。它真正防的是
   「服务端拖库后的预计算」，而 app 旧账号隔离维度 的用户本来就没有 OPAQUE 记录，没有存量收益。

**重新评估的触发条件**（满足任一才开 P2）：

- 出现**维护中、经过审计、与 opaque-ke 4 互通**的纯 JS RFC 9807 实现，且带官方测试向量；
- 或微信小程序提供标准 `WebAssembly` + `crypto.subtle`（此时 A2 的 shim 成本大幅下降）；
- 或产品决定把 admin 与 app 合并为同一账号，且愿意为此重构口令真源（见 §6.2）。

## 4. 安全设计（方案 C）

### 4.1 威胁边界

```mermaid
flowchart LR
  subgraph Client["小程序沙箱（不可信）"]
    UI["口令输入"]
    ST["wx storage（非加密）"]
    JS["JS 运行期：无标准 WebAssembly / 无 crypto.subtle"]
  end

  subgraph Edge["传输与边缘"]
    TLS["HTTPS / TLS 终止"]
    PROXY["反代 / 网关（可能记录 body）"]
  end

  subgraph Server["应用服务器（受控）"]
    AUTH["口令校验 / Argon2id"]
    PEP["pepper（KMS / env）"]
    TOK["AT / RT / signKey 签发"]
    LOG["日志 / 审计 / APM"]
  end

  subgraph Data["数据层"]
    PG["PostgreSQL：identity 哈希 / 会话"]
    RD["Redis：限流 / 会话 / 票据"]
  end

  subgraph Third["第三方"]
    HIBP["HIBP k-anonymity"]
    SMS["短信 / 邮件通道"]
  end

  UI -->|"口令（TLS 内）"| TLS
  TLS --> PROXY
  PROXY --> AUTH
  AUTH --> PEP
  AUTH --> PG
  AUTH --> RD
  AUTH --> TOK
  AUTH -.->|"脱敏后"| LOG
  AUTH -->|"仅 SHA-1 前缀"| HIBP
  SMS -->|"OTP"| UI
  ST -.->|"RT jti / signKey 泄漏面"| JS

  classDef risky fill:#fff1f0,stroke:#cf1322;
  class UI,ST,PROXY risky
```

**边界说明：**

- 小程序沙箱内的口令、storage、JS 运行期都不可信；不要在其中做「安全」决策。
- TLS 终止点是明文口令第一次出现的地方；如果反代/网关记录 body，等同泄漏。必须在 ingress
  层关闭 `/auth/*` 的 body 日志，或只记字段名。
- 应用服务器是**唯一**允许看到明文口令的地方；它必须在同一个请求内完成校验并丢弃，不写任何
  持久化/日志/队列。
- PostgreSQL 只存 Argon2id verifier（加密列）+ 身份哈希；Redis 只存计数/会话/票据；两者都不
  应出现明文。
- HIBP 只收 SHA-1 前缀（k-anonymity），不收完整口令/完整哈希；SMS/邮件通道只收 OTP，不收口令。

### 4.2 登录时序（方案 C）

```mermaid
sequenceDiagram
  autonumber
  participant MP as 小程序 AppService
  participant GW as TLS 终止 / 网关
  participant API as Nest API
  participant ID as sys_user / sys_user_identity
  participant RD as Redis
  participant PG as PostgreSQL

  MP->>GW: POST /auth/app/password/login（identifier, password）over HTTPS
  GW->>API: 明文口令（仅内存）
  API->>ID: 按 phone/email 的 valueHash 找身份，读 用户旧隔离列/status
  alt 账号不存在 / 无口令行 / 格式不符
    API->>API: 固定参数 dummy Argon2id（等时）
    API->>PG: 写 sys_log_auth（失败，identifier 摘要）
    API-->>MP: 40103（统一文案）
  else 账号存在
    API->>API: Argon2id verify + pepper + timingSafeEqual
    alt 口令错误
      API->>RD: INCR 失败计数（identifier / IP / device）
      API->>PG: 写 sys_log_auth（失败）
      API-->>MP: 40103
    else 口令正确
      API->>RD: 读 auth_client_policy(miniapp) / 设备信任
      API->>API: generateAuthTokens(clientType=miniapp)
      API->>PG: 写会话 / RT 行
      API->>RD: 写 session
      API-->>MP: AT + RT(jti) + sessionKey
      MP->>API: POST /security/sign/miniapp/key（带 AT）
      API-->>MP: signKey
    end
  end
```

### 4.3 口令哈希参数

| 项        | 推荐                                                             | 说明                                                                       |
| --------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 算法      | **Argon2id v=19**                                                | RFC 9106；OWASP 当前首选                                                   |
| 内存 `m`  | **46 MiB**（OWASP 基线）或 **64 MiB**（RFC 第二推荐 / 计划取值） | 按生产硬件 bench，单次 verify 目标 250–500ms                               |
| 迭代 `t`  | 46MiB 配 **1**；64MiB 配 **3**                                   | 与 `m` 联动，保持总成本                                                    |
| 并行 `p`  | **1**                                                            | 提高 `p` 不等于更难猜；还增加并发内存                                      |
| salt      | **16 字节 CSPRNG**                                               | 每口令独立；存 PHC/JSON                                                    |
| hash 长度 | **32 字节**                                                      | 足够                                                                       |
| pepper    | **32 字节**，KMS / env，带 `pepperVersion`                       | 库支持 `secret` 就用 Argon2 secret；否则 `HMAC-SHA256(pepper, argon2Hash)` |
| 比较      | `timingSafeEqual`                                                | 不要用 `===`                                                               |
| 存储      | PHC 字符串或 JSON（计划用 JSON）                                 | 参数随哈希存，支持登录时透明升级                                           |
| 升级      | 登录成功且参数过期 → 重算并覆盖                                  | 不需要用户改密                                                             |

> 计划 §9.2 取 **64MiB / t=3 / p=1**，与 RFC 9106 第二推荐一致；OWASP 当前基线是
> **46MiB / t=1 / p=1**（内存受限档 19MiB / t=2，OWASP 认为二者等价）。64MiB/t=3 更强、
> 也更吃内存；无论选哪档，都要在目标硬件上把单次 verify 调到 250–500ms，并按并发峰值核算内存。

**并发与 DoS**：Argon2 的内存是**每次校验独立占用**的。64MiB × 8 并发 ≈ 512MiB；容器内存
小的话会 OOM。必须：

- 在 KDF **之前**做 IP/标识限流；
- 用信号量/工作池把并发压到 `min(CPU 核数, 内存预算 / m)`；
- 队列有超时，超时返回 42901，不要无限排队；
- 监控 `verify` 耗时与内存峰值；登录风暴时优先保护服务可用性。

**scrypt 回退**（owner 不接受 `@node-rs/argon2` 新原生依赖时）：`node:crypto.scrypt`，
`N=2^17, r=8, p=1`（OWASP 128MiB）或内存更紧的 `N=2^15`（计划取值）；参数同样入哈希串。
bcrypt 只用于遗留（72 字节限制、非内存硬），不作为新方案。

**为什么不用 bcryptjs**：`bcryptjs` 是纯 JS、非内存硬、72 字节截断，抗 GPU 能力弱；它适合
锁屏口令这种低价值场景，不适合作为登录口令的唯一 verifier。

### 4.4 口令泄漏检查（HIBP k-anonymity）

- 端点：`GET https://api.pwnedpasswords.com/range/{SHA-1 前 5 位}`；只发前缀，服务端返回同前缀
  的 suffix + 计数；客户端（我们的服务端）在本地比对完整 SHA-1。
- 加 `Add-Padding: true`，响应固定 800–1000 条，避免响应大小泄露前缀；填充项计数为 0，丢弃。
- 免费、无 API key、官方声明**无速率限制**；仍应缓存前缀结果，避免每次登录都打外网。
- **在用户完成输入后（提交时）再查**，不要逐键查；只在服务端查，不把用户口令/完整哈希发给
  第三方；不要把「前缀 + 账号」一起写日志。
- 失败策略：HIBP 不可用时**fail-open + 告警**（可用性优先），或对高风险操作 fail-closed；
  NIST 要求「与 blocklist 比较」，HIBP 只是来源之一，建议同时内置本地 top-N 弱口令与
  上下文词（应用名、邮箱 local part）。
- 命中后：拒绝并要求换一个，提示原因（NIST 要求告知拒绝原因），不要静默通过。

### 4.5 口令策略

NIST SP 800-63B-4（2025-08 页面）的关键要求：

- 单因子口令**最少 15 字符**；仅作为 MFA 一部分时可短于 15，但不少于 8；
- 最大长度**至少允许 64 字符**；接受所有可打印 ASCII、空格与 Unicode；按 code point 计数；
- **不得**施加字符类别组合规则；不得强制定期改密；不得使用知识库/安全问题；
- 必须与 blocklist（泄漏库、字典、上下文词）比较，且比较**整个口令**，不是子串；
- 必须限流，连续失败上限不超过 100 次；
- 允许密码管理器/粘贴；不得截断口令。

对本仓的落点：

- 计划里的「8–128 字符」低于 NIST 单因子 15 字符的建议。**建议至少 12，最好 15**；
  如果产品坚持 8，则必须把「新设备 OTP step-up」当成默认（让口令实际处于 MFA 语境），
  否则 8 字符单因子在撞库面前太薄。
- 归一化：NFKC；不 trim 内部空格；不截断；拒绝与标识相同/包含标识的口令。
- 不要求定期改密；只在疑似泄漏/用户主动时强制改。
- 不提供口令提示/安全问题。

### 4.6 登录失败限流与锁定

| 层                          | 建议阈值（起点，按数据调）   | 动作                                |
| --------------------------- | ---------------------------- | ----------------------------------- |
| IP                          | 30 次/分钟；300 次/小时      | 42901；边缘限流                     |
| 标识（规范化后的手机/邮箱） | 10 次失败/15 分钟            | 锁定 15 分钟；指数退避（1s/2s/4s…） |
| 设备                        | 20 次失败/小时               | 42901；要求 OTP step-up             |
| 全局/账号                   | 连续失败 100 次（NIST 上限） | 禁用该认证器，走 OTP 解锁           |
| 成功                        | 清零失败计数                 | —                                   |

实现要点：

- Redis 原子 `INCR` + `EXPIRE`；键含 `identifierHash`（不要用明文手机/邮箱做键名）、IP、device；
- **先限流再 Argon2**，否则攻击者用 KDF 打爆内存；
- 锁定不要永久：优先「指数退避 + OTP 解锁」，避免把账号锁死成 DoS；
- 锁定状态**不要在口令校验前**返回 40118（会泄露账号存在）；统一 40103，校验通过后再按
  账号状态返回 40104/40118/42901；
- 监控：失败率、锁定数、KDF 耗时、429 比例；异常突增告警；
- P0 不引入图形验证码：小程序没有 WASM，`@cap.js/server` 的纯 JS 求解在手机上要数秒到十几秒，
  体验差；用「设备 + OTP step-up + 限流」替代。P1 若仍需要，再评估服务端下发轻量 challenge。

### 4.7 设备绑定与 step-up

- `deviceId` 由服务端 `POST /system/device/initial` 签发（随机、非指纹），小程序存 storage，
  之后所有请求带 `x-device-id`；`auth_client_policy` 的 miniapp 默认 `requireDevice=true`。
- 设备指纹（UA/屏幕/硬件信息）只作风控特征，**不参与身份派生**；本仓已有这条纪律
  （`apps/miniapp/src/api/device.ts` 与 `user_device` 注释）。
- 新设备（`sys_user_device` 无记录或 `trusted=false`）：
  - P0：口令通过后记录审计，不阻断；
  - P1：口令通过后先发短 TTL `stepUpTicket`，要求 OTP 验证后再发 AT/RT；或发受限 AT，敏感
    操作强制 step-up。
- 可信设备：`sys_user_device.trusted` + `trustedExpiredAt`（建议 30 天）；用户可在「设备管理」
  撤销；改密/重置后全部设备失效。
- 敏感操作 step-up：改密、换手机/邮箱、解绑设备、删除账号、查看恢复码。复用
  `AuthPasswordService` 的一次性 ticket（300s、单次消费、绑定 userId+deviceId+sid+operation）：
  - 口令用户：旧口令（Argon2 verify）或 OTP；
  - 无口令/忘记：OTP；
  - 票据消费成功才允许写敏感数据；失败统一 40103/40119。
- MFA：app 旧账号隔离维度 P0 不强制；P1 可让高风险用户开 TOTP/WebAuthn（`sys_user_mfa` 已有），
  不作为登录默认门槛。
- 风控信号（只做风险打分，不做身份）：IP/ASN/地理位置、UA、设备型号与系统版本、登录时间段、
  近期失败次数、是否新设备、是否刚改密。高分时要求 OTP step-up 或人工审核；不要仅凭指纹
  自动封号（误伤 + 可伪造）。指纹不参与任何身份/密钥派生（本仓已有这条纪律）。

### 4.8 错误码与账号枚举

| 场景                                  | 返回                  | 说明                                    |
| ------------------------------------- | --------------------- | --------------------------------------- |
| 未知账号 / 口令错 / 无口令行 / 格式坏 | **40103**             | 统一文案；都跑一次 dummy Argon2         |
| 端不允许（如 miniapp 调 OPAQUE）      | 40122                 | 现有语义                                |
| 跨 旧账号隔离维度                     | **40137**（计划新增） | 验证码/口令已验证后才返回，发送端不泄露 |
| 账号被封禁                            | 40104                 | **口令验证通过后**才返回                |
| 账号锁定                              | 40118 / 42901         | 同上；优先 42901 表达「稍后再试」       |
| 注册关闭                              | 40108                 | 仅 OTP 建号路径                         |
| 限流                                  | 42901                 | 不要用 40103 掩盖限流，否则用户无法行动 |

- 发送 OTP 恒 `200 true`（现有口径），不暴露「这个手机号是否注册」；
- 「该账号未设置密码」不能作为独立错误；统一 40103，UI 用 capabilities 引导「先去设置」；
- dummy Argon2：未知账号也跑一次同参数校验，避免时序差；但要在限流之后，防止被用来打 KDF。

### 4.9 审计与日志红线

**必须记录**（`sys_log_auth` + `AuthAuditService`）：

- 认证类型：新增 `password`（contract 的 `WalnutAdminConstDecoratorLogAuthType`）；
- `identifier` 只记**摘要**（`digestLogIdentifier`：长度 + SHA-256 前缀），不记明文手机/邮箱；
- `deviceId`、IP、UA、结果、原因枚举、请求 id；
- 登录成功/失败、锁定、step-up、改密/重置、全端下线；
- 指标：成功/失败计数、KDF 耗时、429、锁定数。

**绝对不记录**：

- 口令、口令哈希、salt、pepper、OPAQUE record、sessionKey、AT/RT/jti、signKey、OTP code；
- 请求体原文（尤其 `/auth/*`）；错误对象里的 DTO；`class-validator` 的 `value`；
- 埋点/分析 SDK 的字段（不得把整个登录表单一次性上报）；小程序端 `console.log` / 错误上报里的
  登录 payload。

**现有基础**：

- `apps/server/apps/api/src/middleware/src/logger.middleware.ts` 的
  `maskRequestLogPayload` 会对 query/params/body 脱敏；`maskSensitiveFields` 的默认键已含
  `password` / `token` / `secret` / `email` / `phone` 等。
- 但**脱敏不是豁免**：建议对 `/auth/*` 直接不记 body（只记字段名/长度），并在单测/集成测试里
  断言日志中不出现口令原文与哈希。
- `AuthAuditService` 的注释已经写明「只记 id 与枚举原因，不记 token/验证码/口令/PII」；新链路
  必须沿用，不能新增 `meta.password` 之类的字段。

### 4.10 传输与部署

- 小程序 `wx.request` 只允许 HTTPS + 已配置的 request 合法域名；服务端强制 HTTPS、HSTS、
  TLS 1.2+，禁用弱套件。
- **TLS 终止点**必须在受控反代/网关；关闭 `/auth/*` 的 body 访问日志；`X-Forwarded-For` 只
  信任受控代理；不要把请求体转发到第三方 WAF/APM。
- 口令只在应用内存中存在一个请求生命周期；Node 字符串不可变，做不到严格 zeroize，但应：
  - 不把 DTO 存到 request 上下文/闭包之外；
  - 不把 DTO 传给队列/事件/审计；
  - 校验后尽快让引用离开作用域；避免 heap dump/core dump（生产关闭或加密）。
- 证书/域名变更要同步小程序后台配置；不要把「证书固定」当成小程序可用的能力（没有通用 pinning）。

### 4.11 口令生命周期

```mermaid
stateDiagram-v2
  [*] --> NoPassword
  NoPassword --> HasPassword: OTP 登录 + 设置口令
  HasPassword --> HasPassword: 改密（reauth：旧口令或 OTP）
  HasPassword --> ResetPending: 忘记口令（OTP 验证通过）
  ResetPending --> HasPassword: 重置成功 + 全端下线
  HasPassword --> NoPassword: 管理员清密 / 账号删除
```

- **设置**：登录态 + reauth ticket + 策略 + HIBP；写 verifier；首次设置不强制下线当前会话，
  但 bump 授权版本。
- **修改**：reauth 旧口令或 OTP；写新 verifier；撤销其他会话（或全端）+ bump 版本 + 审计。
- **忘记（P1，不在 B4）**：向已验证的手机/邮箱发 OTP；验证通过发一次性 reset token（600s）；提交新口令；
  全端下线 + bump 版本 + 审计 + 通知。
- **不强制定期改密**；疑似泄漏/用户主动时强制。
- **清密/删号**：管理员清密或用户删号 → 撤销全部会话、删 identity、审计；删号要满足合规
  （小程序类目要求可注销账号）。

## 5. 与 Walnut 现状的接缝

### 5.1 账号模型：两个 旧账号隔离维度，不是同一套账号

`packages/platform-any/contract/src/client.ts` 与 `apps/server/libs/identity/src/user/entity/user.entity.ts`：

- `旧账号隔离维度` 是账号 / 权限域：`admin`（后台）/ `app`（C 端）；
- `clientType` 是客户端形态：`admin-web` / `admin-desktop` / `miniapp` / `mobile-app`；
- `按端反推旧隔离维度的函数(miniapp) = app`；
- `generateAuthTokens` 在 `旧准入强制开关` 开启时对 旧账号隔离维度 不一致抛 40121；计划再在身份
  解析点加 40137，早于 token 签发；
- app 用户由 OTP 自动建号时 `userName` 是 `user_<随机>`（`user.shared.service.ts`），
  **不适合作为用户输入的账号**；手机号/邮箱才是自然标识。

| 维度              | admin 旧账号隔离维度                             | app 旧账号隔离维度                                           |
| ----------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| 账号              | `sys_user.user_name`（唯一；admin 账号用它登录） | 手机号 / 邮箱（`sys_user_identity` 的 login 身份，全局唯一） |
| 口令协议          | OPAQUE RFC 9807（现网）                          | 传统口令 + Argon2id（本方案）                                |
| 口令存储          | OPAQUE registration record                       | Argon2id verifier JSON                                       |
| 登录入口          | admin-web / admin-desktop                        | miniapp / mobile-app                                         |
| 跨 旧账号隔离维度 | 拒绝（40121/40137）                              | 拒绝（40121/40137）                                          |
| 是否同一口令      | **否**（账号不同）                               | **否**                                                       |

**结论：在当前设计下，admin 与 app 是两套账号；小程序账号密码不是「admin OPAQUE 口令的另一种
登录方式」，而是 app 用户的新凭据。因此不存在两套密码真源，也不需要把 OPAQUE record 与
Argon2 verifier 写在同一行。**

### 5.2 可复用与需新增

| 对象                                                                                      | 复用 / 新增          | 说明                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sys_user`                                                                                | 复用                 | `旧账号隔离维度` / `status` / `user_name`；app 用户 `user_name` 自动生成                                                                                                                                                             |
| `sys_user_identity`                                                                       | **复用行，新增格式** | `type='password'`、`purpose='login'`；admin 行是 OPAQUE record，app 行是 Argon2 verifier JSON，靠 `metadata.format` 区分                                                                                                             |
| `sys_user_identity` 手机/邮箱行                                                           | 复用                 | 标识解析 + OTP 验证；`uq_identity_login_hash` 保证 login 手机/邮箱全局唯一                                                                                                                                                           |
| `sys_device` / `sys_user_device`                                                          | 复用                 | 设备签发、信任、踢下线                                                                                                                                                                                                               |
| `auth_client_policy`                                                                      | 复用                 | miniapp 行：`requireDevice=true`、`requireSign=true`、`requireCap=false`、`requireMfa=false`、绝对 TTL 30 天、`maxSessions`/`onNewLogin` 按产品定                                                                                    |
| `sys_log_auth`                                                                            | 复用 + 新枚举        | 新增 `authType=password`；同步 `sys_auth_type` 字典/CHECK                                                                                                                                                                            |
| `sys_user_mfa`                                                                            | 复用（P1）           | 高风险用户可选 TOTP/WebAuthn；不作为 P0 门槛                                                                                                                                                                                         |
| `AuthSharedService.generateAuthTokens`                                                    | 复用                 | 传 `clientContext=miniapp`；`sessionKey` 省略时自动随机                                                                                                                                                                              |
| `AuthSessionService.createAuthSession`                                                    | 复用                 | 写 clientType/绝对上限；sessionKey 只回一次                                                                                                                                                                                          |
| `AuthRefreshSharedService` / refresh 轮换                                                 | 复用                 | RT 行 `client_type=miniapp`；body 回 jti                                                                                                                                                                                             |
| `AuthSignoutService`                                                                      | 复用                 | 改密/重置/清密全端下线                                                                                                                                                                                                               |
| `AuthPasswordService` 的 reauth ticket                                                    | **复用 + 扩操作**    | `issueReauthTicket` / `assertReauthTicket` / `consumeReauthTicket`；新增 `SET_PASSWORD` / `RESET_PASSWORD` / `SENSITIVE_OP`                                                                                                          |
| `OtpService` / `OtpSharedService` / `OtpSettingService`                                   | 复用 + 开白名单      | `otp.controller.ts` 与 `otp.strategy.ts` 当前只允许 admin-web/desktop；计划 D1 加 miniapp                                                                                                                                            |
| `resolveClientContext` / `assertEndpointClientAllowed` / `shouldExposeRefreshTokenInBody` | 复用                 | 端上下文、入口白名单、RT body 口径                                                                                                                                                                                                   |
| `WalnutAdminDecoratorThrottle` + `ThrottlerGuard`                                         | 复用                 | 登录/OTP 限流；新增按标识/设备的计数服务                                                                                                                                                                                             |
| `MiniAppSignService` / `AuthMiniAppSignKeyResponseDTO`                                    | 复用                 | 登录后 `POST /security/sign/miniapp/key` 发 per-session signKey                                                                                                                                                                      |
| `AuthAuditService` / `logAuthSharedService.recordAuth`                                    | 复用                 | 登录成功/失败/step-up/改密审计                                                                                                                                                                                                       |
| `userIdentitySharedService.encryptValue/decryptValue/generateValueHash`                   | 复用                 | `value` AES-GCM；`valueHash` 只做查找/唯一，不做口令哈希                                                                                                                                                                             |
| 新端点                                                                                    | **新增**             | `/auth/app/password/login`、`/auth/app/password/set`、`/auth/app/password/change`、`/auth/app/password/reauth/otp/send`、`/auth/app/password/reauth/otp/verify`、`GET /auth/app/capabilities`；**forget / reset 不在 B4**（P1 另立） |
| 新服务                                                                                    | **新增**             | `AppPasswordService`（Argon2 + pepper + HIBP + 策略）、`PasswordThrottleService`（标识/IP/设备计数）、`PasswordVerifierCodec`（JSON 格式）                                                                                           |
| 新 contract                                                                               | **新增**             | `AuthRoutes` 常量、`PasswordIdentifierType`（phone/email）、40137、audit `password`、capabilities DTO                                                                                                                                |
| 新设置                                                                                    | **新增**             | `app.auth.password.authEnable`（默认 0）、策略/限流/pepper 版本；沿用 `app.auth.phone` / `app.auth.email` 的通道开关                                                                                                                 |
| 迁移                                                                                      | **小**               | `sys_log_auth` / `sys_auth_type` 的 `password` 枚举；不需要新表；`sys_user_identity` 结构不变                                                                                                                                        |

### 5.3 `sys_user_identity` 的存储格式

沿用计划 §9.3 的 JSON（`value` 仍是 AES-GCM 密文，解密后）：

```jsonc
{
  "v": 1,
  "algo": "argon2id",
  "params": { "m": 65536, "t": 3, "p": 1 },
  "salt": "<base64>",
  "hash": "<base64>",
  "pepperVersion": 1,
}
```

- `type='password'`、`purpose='login'`、`verified=true`、`maskedValue='********'`；
- `metadata = { format: 'app-password-v1' }`；admin OPAQUE 行**没有**这个 format；
- `valueHash` **不得**是 `generateValueHash(password)`（快哈希会削弱口令）；用
  `generateValueHash('app-password:' + userId)` 或随机值，只用于非空/唯一约束；
- 解析时 `format` 不匹配 → 统一 40103 + 服务端 warn（带 userId 摘要），不要尝试跨格式兼容；
- 登录时若参数弱于当前策略 → 透明重算并覆盖（rehash），不需要用户改密。

### 5.4 OPAQUE 端点保持不变

- `/auth/opaque/user/*` 继续只允许 admin-web/admin-desktop；小程序调用继续 40122；
- admin 的 OPAQUE 注册/改密/忘记口令链路不动；
- **正常链路下 app 用户没有 OPAQUE record**：OTP/微信建号不会写 password 身份；管理端
  OPAQUE 改密虽然按 `userId` 操作（`AuthOpaqueAdminService` 当前没有 旧账号隔离维度 断言），但不应
  给 app 用户写 OPAQUE 行 —— 落地时必须补「目标用户 `旧账号隔离维度='admin'`」的断言，或明确
  app 用户的 OPAQUE 行一律不读、不迁移；
- **不要**把 app 的 Argon2 verifier 写进 OPAQUE 的 `value`，也不要把 OPAQUE record 当 Argon2
  哈希校验；两种格式靠 `metadata.format` 硬隔离；
- 如果未来某用户 旧账号隔离维度 从 app 改成 admin（或反向），必须**强制重置口令**，不能自动转换。

### 5.5 OTP 通道

- 扩展现有 `/auth/otp/send`、`/auth/otp/verify` 的 `assertEndpointClientAllowed`，加
  `ClientType.MINIAPP`；同时补 `40137` 的 旧账号隔离维度 检查（在验证码/口令已验证之后）；
- 发送端：`OtpDecoratorSendFunctionalGuard` + `OtpDecoratorThrottle`，并加「标识 + IP + 设备 +
  全标识 + 通道日预算」多层限流与 60s 冷却；
- 验证端：5 次失败锁码；app 旧账号隔离维度 额外做每标识小时级失败锁；`purpose` 绑定
  （`AUTH_OTP_PURPOSE.LOGIN` / `REAUTH` / `PASSWORD_RESET`）防跨用途重放；
- OTP 登录成功后自动建 app 用户（若允许），授予 `app-user` 默认角色；不写微信 openid；
- 邮箱/短信 provider 沿用现有配置（`app.auth.email` / `app.auth.phone`），不新增供应商；
- OTP 登录成功同样走 `generateAuthTokens(clientType=miniapp)` + signKey；与密码登录共用
  设备/限流/审计。

### 5.6 client policy（`clientType=miniapp`）

`createDefaultClientPolicy('miniapp')` 当前默认：

- `allowConcurrent: true`、`maxSessions: 5`、`onNewLogin: 'reject'`、`replaceScope: 'same_client'`；
- `absoluteTtlSeconds: null` → 按 旧账号隔离维度 默认 30 天；
- `requireDevice: true`、`requireSign: true`、`requireCap: false`、`requireMfa: false`。

落地时要确认：

- `onNewLogin: 'reject'` 对 app 用户是否合适（多设备用户会被 40109 拒绝）；产品若要多设备，
  改成 `replace` 或 `allow`；
- `requireSign=true` 要求登录端点必须 `@WalnutAdminGuardSignFree()`（否则小程序在拿到 AT 前
  没有 signKey，会 40112）；业务请求登录后拿 signKey；
- `requireCap=false` 是好事：小程序没有 WASM，cap.js 求解慢；P0 不引入 CAP；
- `requireMfa=false` 表示登录不强制第二因子；用新设备 OTP step-up 补风险，而不是全局 MFA。

### 5.7 MFA / step-up 接缝

- 复用 `AuthPasswordService` 的 ticket：`issueReauthTicket` → 明文只回一次、Redis 存 SHA-256、
  TTL 300s、键含 `userId:deviceId:sid:operation:tokenHash`、GETDEL 单次消费；
- 现有操作只有 `register` / `change-password`；新增 `set-password` / `reset-password` /
  `sensitive-op`，并在 `assertTicketMatches` 里按操作精确命中；
- OTP reauth 现有 `reauth/otp/send|verify` 挂在 OPAQUE 的 functional guard（`app.auth.opaque`）
  下；app 用户不应被 OPAQUE 开关绑架 → 建议抽到中性的 `/auth/reauth/otp/*`（或 app 专用
  controller），复用 `AUTH_OTP_PURPOSE.REAUTH` 与同一 ticket 服务；
- 敏感操作矩阵：

| 操作                        | 因子                    | ticket TTL       | 会话影响                  |
| --------------------------- | ----------------------- | ---------------- | ------------------------- |
| 首次设置口令                | OTP（登录态）           | 300s             | 不下线当前会话；bump 版本 |
| 修改口令                    | 旧口令 Argon2 或 OTP    | 300s             | 撤销其他/全部会话 + bump  |
| 忘记口令重置（P1，不在 B4） | 手机/邮箱 OTP           | 600s reset token | 全端下线 + bump           |
| 换手机/邮箱                 | 旧标识 OTP + 新标识 OTP | 300s             | 全端下线 + 重签           |
| 解绑设备                    | OTP                     | 300s             | 撤销该设备                |
| 删除账号                    | OTP + 二次确认          | 300s             | 全端下线 + 删号/匿名化    |

### 5.8 AT / RT / signKey 签发

- 登录成功调用 `generateAuthTokens(payload, deviceId, em, undefined, clientContext)`：
  - `旧令牌隔离字段` 必须是 `app`；`clientContext.clientType=miniapp`；
  - `sessionKey` 省略 → `createAuthSession` 用 `randomBytes(32)` 生成；
  - AT claim `ct=miniapp`、`sid`、`av`；RT 行 `client_type=miniapp`；
  - `shouldExposeRefreshTokenInBody(miniapp)=true` → 响应体带 `refreshToken`（jti）；
  - 绝对 TTL 30 天（app 旧账号隔离维度 默认）；`onNewLogin` / `maxSessions` 按 policy；
- signKey：登录后客户端调 `POST /security/sign/miniapp/key`（带 AT），服务端签发 per-session
  signKey（TTL = min(refresh TTL, 会话绝对上限)）；业务请求带 `X-Sign-*`；40112 时重签一次；
- RT 存 `wx.setStorage`（非加密）：按 bearer 对待，短 TTL + 轮换 + reuse detection；不要存
  口令；不要存 signKey 到日志。

### 5.9 需要新增的端点（草案）

| 方法 | 路径                                   | 守卫                                                | 说明                                                                      |
| ---- | -------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------- |
| POST | `/auth/app/password/login`             | JwtFree + SignFreeNative + CapFreeNative + Throttle | body：`type`（phone/email）、`identifier`、`password`；clientType=miniapp |
| POST | `/auth/app/password/set`               | JWT + Device + Sign + reauth ticket                 | 首次设置；写 verifier；bump 版本                                          |
| POST | `/auth/app/password/change`            | JWT + Device + Sign + reauth ticket                 | 改密；撤销会话                                                            |
| POST | `/auth/app/password/reauth/otp/send`   | JWT + Device + Sign + throttle（fail-open）         | 向本人已验证身份发码，purpose 固定 `reauth`                               |
| POST | `/auth/app/password/reauth/otp/verify` | JWT + Device + Sign + throttle（fail-close）        | `{ type, verifyCode }` → `{ reauthToken, expiresIn }`                     |
| GET  | `/auth/app/capabilities`               | JwtFree（公开，fail-open）                          | 暴露 password/email/sms 是否可用；UI 隐藏/禁用                            |

> **forget / reset 不在 B4**：如需「忘记口令」，另立 P1 批次并重新设计 reset token 的 TTL、限流、
> 全端下线与通知；不要把 OPAQUE 的 `password/forget/*` 直接平移到 app 旧账号隔离维度。
> 路由命名与守卫接线以 `auth-app-otp-login-plan.md` 的 B4 为准；本篇只给语义边界。
> 若沿用 `AuthRoutes` 常量，需同步 `packages/generated/api-types` 与 contract 快照。

## 6. 推荐

### 6.1 主方案：C（app 旧账号隔离维度 传统口令 + Argon2id）

**推荐理由**（按权重）：

1. **与现状匹配**：app 旧账号隔离维度 用户由 OTP/微信建号，没有 OPAQUE record；小程序密码是新凭据，
   不需要与 admin 的 OPAQUE 记录互操作。
2. **运行期可行**：小程序零密码学依赖，HTTPS + JSON 即可；不碰 `WXWebAssembly`、不碰
   `crypto.subtle`、不碰 2MB 包体红线。
3. **风险可运营**：Argon2id + pepper + HIBP + 限流 + 设备绑定 + OTP step-up + 审计，是一套
   成熟、可监控、可迭代的控制面；出问题能定位、能降级。
4. **成本最低（相对 A/A2/B）**：小程序零密码学依赖；工程量按 B2/B3/B4 拆，不含「协议自研 +
   真机 WASM spike」这类高不确定项。

**必须同时做的**（否则 C 不成立）：

- 口令只走 HTTPS；`/auth/*` 不记 body；日志/APM/崩溃上报脱敏；
- Argon2id 参数按生产硬件 bench，配并发信号量；
- 每标识/IP/设备限流 + 锁定/退避；KDF 之前限流；
- 新设备 OTP step-up（P1；P0 至少审计）；
- 改密/重置/清密全端下线 + bump 授权版本；
- HIBP 或等价 blocklist（P1 必须）。

### 6.2 「与 admin OPAQUE 是否同一套口令」

**不是同一套，也不应该是。** 分三层回答：

1. **账号层**：`旧账号隔离列` 把 admin 与 app 分开；`clientType=miniapp` 映射到 app 旧账号隔离维度；
   跨 旧账号隔离维度 登录被 40121/40137 拒绝。admin 用户与 app 用户是不同账号。
2. **口令层**：admin 的 `password` 身份存 OPAQUE record；app 的 `password` 身份存 Argon2
   verifier。两者都叫 `type='password'`，但 `metadata.format` 不同、协议不同、入口不同。
3. **真源层**：每个账号只有**一个**口令值、**一个** verifier。不存在「同一账号两套哈希」；
   也不存在「admin 改密后小程序密码悄悄漂移」。

**如果未来产品要求「同一个人用同一口令登录 admin 与小程序」**：

- 这是**身份互联/账号合并**项目，不是本方案的延伸；
- 不能靠「在 admin OPAQUE 改密时顺手写一份 Argon2」实现：OPAQUE 的 registration record 不含
  明文，服务端无法从中算出 Argon2 verifier；
- 可行但代价高的做法只有：所有口令**写入**都走「服务端可见明文」的路径（admin 改密 UI 也改成
  TLS 表单），由服务端同时生成 OPAQUE record 与 Argon2 verifier；这等于放弃 admin「设置口令
  时服务端不见明文」的属性，需要单独的安全评审；
- 在 owner 拍板前，**不要**在同一行 dual-write，也不要用「客户端算 Argon2 哈希当密码」的
  捷径（哈希成为 pass-the-hash 凭据）。

### 6.3 降级方案：D（OTP 优先）

触发条件（任一）：

- owner 不接受「服务端在登录瞬间可见口令」；
- 合规/客户要求小程序不得采集口令；
- P0 排期不足，先上 OTP，密码延后。

做法：小程序只保留手机/邮箱 OTP；密码 tab 由 capabilities 隐藏；admin Web 继续 OPAQUE。
这不是「账号密码登录」，要在产品文案上明确，不能假装满足。

### 6.4 不要做的事

- 不要为小程序自研纯 JS OPAQUE（除非 §3.6 的触发条件满足）；
- 不要引入 SRP（除非有审计过的库 + 明确的互通需求）；
- 不要把客户端 Argon2 哈希当口令提交（pass-the-hash）；
- 不要把明文口令存 storage / 日志 / 埋点 / 崩溃上报；
- 不要用「本地密码只解锁缓存 RT」冒充账号密码登录；
- 不要在 OPAQUE 与 Argon2 之间做隐式格式兼容/自动迁移。

## 7. 分阶段建议

> 只给阶段目标与验收判据，不写详细实施计划；实施批次由 Plan Agent 在
> [auth-app-otp-login-plan.md](../plans/auth-app-otp-login-plan.md) 的 B2–B4 展开。

### 成本拆分（按 B2 / B3 / B4，不承诺总工期）

> 估算只给相对成本与依赖，不给「几周」承诺；实际排期由
> [auth-app-otp-login-plan.md](../plans/auth-app-otp-login-plan.md) 的批次与验收决定。

| 批次   | 内容                                                                                                                                                       | 相对成本 | 主要风险                                                |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------- |
| **B2** | 后端 OTP app 旧账号隔离维度：`/auth/otp/*` 白名单、原生预认证通道（Risk/CAP/Sign）、旧账号隔离维度 隔离（40137）、标识规范化、限流、审计脱敏、capabilities | 中-高    | admin OTP 回归；无 cookie 原生通道；40137 五层同步      |
| **B3** | 小程序 OTP UI + legacy 微信默认关闭：登录页重写、密码 tab 占位、capabilities 降级、`SIGN_FREE_URLS`/`Accept-Language`/设备登记                             | 中       | 主包 2MB；登录前签名/设备握手顺序；i18n 走 `sys_locale` |
| **B4** | app 账号密码：`/auth/app/password/*`、Argon2id + pepper、reauth ticket、identity JSON、迁移/种子/生成物                                                    | 高       | KDF 原生依赖与构建；账密枚举/时序；reauth 并发          |

**与 Auth 内核重构（§3.13）的衔接**：B2/B4 里的 `SignFreeNative` / `CapFreeNative` / Risk 条目 /
`validateIdentity` 的 旧账号隔离维度 比较，都是
[`auth-app-otp-login-plan.md` §3.13](../plans/auth-app-otp-login-plan.md) 定义的**过渡形态**。
若 `AuthContext` + `@Auth` + `AdmissionGuard` 先落地，必须先 rebase：入口白名单、签名/CAP 豁免、
旧账号隔离维度 判定统一收口，**不得在旧接缝上新增第三处 旧账号隔离维度 比较**；40137 的产生点上移到 `AdmissionGuard`，
`generateAuthTokens` 的 40121 仍作第二道防线。

### 独立验收项（不与 B4「完成」捆绑）

| 项              | 验收判据                                                                                      | 不通过时                                                          |
| --------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Argon2 原生依赖 | `@node-rs/argon2` 在 `node:24-bookworm-slim` 可构建；`audit:check` 通过；server 单测/集成通过 | 回退 `node:crypto.scrypt`（N=2^17 或 2^15），参数入哈希串，并登记 |
| HIBP            | `Add-Padding` + 本地缓存；只发 SHA-1 前 5 位；不可用时 fail-open + 告警；命中拒绝并告知原因   | 降级为本地弱口令表，但必须登记                                    |
| pepper          | 版本化（`pepperVersion`）存 KMS/env；轮换预案可演练；换 pepper 后旧哈希仍需可验               | 不启用 pepper，或只对新口令启用并登记                             |
| 新设备 step-up  | 新设备/高风险登录要求 OTP；可信设备 30 天；敏感操作（改密/换绑/删号）必须 step-up             | 降级为「记录审计 + 告警」，不静默放行                             |
| 渗透测试        | 覆盖枚举、时序、限流绕过、日志泄漏、RT 重放、step-up 绕过；问题有修复/登记                    | 不宣布 B4 可上线                                                  |

**B2 / B3 / B4 的功能验收**：

- B2：无 cookie 原生客户端只用 `x-client-type: miniapp` + `x-device-id` 全链通过；admin OTP
  回归全绿；40137 在跨 旧账号隔离维度 场景可复现；`openapi:check` 零 diff。
- B3：登录页无微信入口、无 OPAQUE 表单；OTP 闭环；主包 ≤ 2MB；admin 端不受影响。
- B4：OTP 建号 → 设置口令 → 退出 → 口令登录成功；错误口令统一 40103；未知/已知账号响应时间
  同量级；日志 grep 不到口令/哈希；`/auth/app/password/*` 守卫矩阵与 §3.13 过渡形态一致。

### P1：独立批次（不并入 B4）

- 忘记口令 / reset：**不在 B4**；需要时另立批次（reset token TTL、限流、全端下线、通知）。
- HIBP、pepper 轮换、新设备 step-up、渗透测试：按上表单独验收，不因「B4 合入」自动算完成。
- 可信设备 30 天、设备管理页、改密/重置全端下线 + 授权版本。
- 文档：错误码、登录账号、Token 会话、运维手册。

### P2：纯 JS PAKE 评估（不承诺，最多 2–3 天 spike）

**只在 §3.6 的触发条件满足时启动。** 评估门禁：

1. 是否有**维护中、审计过、与 opaque-ke 4 互通**的纯 JS RFC 9807 实现？没有则停止；
2. 真机（iOS/Android 中端机）登录耗时是否 ≤ 2s（含 KSF）？否则停止；
3. 产物是否能在 2MB 分包预算内？否则停止；
4. 是否有测试向量/互通测试/安全评审预算？没有则停止。

替代 spike：若只是「想继续用 OPAQUE」，优先做 A2 的 1–2 天真机 `WXWebAssembly` 探针
（path 加载、`Table.set/grow`、iOS/Android 差异），失败即止损；不要在纯 JS 端口上先投入。

## 8. 需要所有者拍板的点

| #   | 决策                                                                        | 建议                                                  | 备选/代价                                                           |
| --- | --------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| Q1  | admin 与 app 是否保持两个账号（小程序口令是 app 新凭据）                    | **保持**（现状）；小程序账号=手机/邮箱                | 若要求同一人跨端：独立身份互联项目，需重构口令真源，不能 dual-write |
| Q2  | KDF：Argon2id 46MiB/t=1 还是 64MiB/t=3；是否接受 `@node-rs/argon2` 原生依赖 | **46MiB/t=1 或 64MiB/t=3 按 bench 定；优先 Argon2id** | 不接受新依赖 → `node:crypto.scrypt`（N=2^17 或 2^15）               |
| Q3  | 口令最短长度：NIST 15 字符 vs 计划 8 字符                                   | **12–15**；若坚持 8，则新设备 OTP step-up 必须默认    | 8 字符 + 无限流 = 撞库高危                                          |
| Q4  | HIBP 外部查询 vs 纯本地 blocklist                                           | **HIBP + 本地表**；HIBP 故障 fail-open + 告警         | 纯本地：隐私更好，但覆盖不足；纯 HIBP：外网依赖                     |
| Q5  | 是否为纯 JS OPAQUE / WXWebAssembly 投入 P2                                  | **不投入**；只保留触发条件与 1–2 天真机 spike 预算    | 投入 = 数周–数月 + 密码学评审；收益仅「服务端不见口令」             |

## 9. 开放问题

1. app 用户是否允许「先 OTP 登录、后设置口令」？还是注册时必须设口令？（建议前者，降低门槛）
2. app 用户是否允许多设备同时在线？`onNewLogin=reject` 是否要改？
3. 手机号与邮箱是否视为两个独立账号（计划 Q5：B2 接受，B5 互联）？口令是否跟随标识？
4. 口令重置后是否通知用户（短信/邮件/站内信）？通知内容不能含临时口令。
5. 是否需要「登录设备管理」页面（列表/踢下线/信任）？现有 `sys_user_device` 已具备数据面。
6. 小程序隐私协议/类目是否要求「账号注销」与「个人信息导出」？删号流程要同步。

## 10. Sources

### 微信官方文档

- [WXWebAssembly](https://developers.weixin.qq.com/miniprogram/dev/framework/performance/wasm.html)（最后编辑于 2026-06-16）
- [运行环境](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/env.html)（2026-08-10）
- [JavaScript 支持情况](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/js-support.html)（2026-08-10）
- [多线程 Worker](https://developers.weixin.qq.com/miniprogram/dev/framework/workers.html)（2026-08-21）
- [wx.createWorker](https://developers.weixin.qq.com/miniprogram/dev/api/worker/wx.createWorker.html)
- [WXS](https://developers.weixin.qq.com/miniprogram/dev/framework/view/wxs/index.html)（2026-08-10）
- [wx.getRandomValues](https://developers.weixin.qq.com/miniprogram/dev/api/device/crypto/wx.getRandomValues.html)
- [分包加载](https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages.html)
- [代码包体积优化](https://developers.weixin.qq.com/miniprogram/dev/framework/performance/tips/start_optimizeA.html)

### 微信社区（非官方实现，仅作交叉证据）

- [didi/dimina WXWebAssembly 文档](https://github.com/didi/dimina/blob/main/docs/WXWebAssembly.md)（WAMR 实现的能力边界，不代表微信）
- [本仓 WXWebAssembly 实测与工作量](./miniapp-login-research.md)

### OPAQUE / PAKE

- [RFC 9807: The OPAQUE Asymmetric PAKE Protocol](https://www.rfc-editor.org/rfc/rfc9807.html)（2025-07，Informational）
- [RFC 5054: Using the Secure Remote Password (SRP) Protocol for TLS Authentication](https://www.rfc-editor.org/rfc/rfc5054.html)（2007-11，Informational）
- [RFC 9106: Argon2 Memory-Hard Function](https://www.rfc-editor.org/rfc/rfc9106.html)
- [RFC 9496: The ristretto255 and decaf448 Groups](https://www.rfc-editor.org/rfc/rfc9496.html)
- [serenity-kit/opaque](https://github.com/serenity-kit/opaque)
- [serenity-kit/opaque Cargo.toml（opaque-ke 4.0.0）](https://github.com/serenity-kit/opaque/blob/main/Cargo.toml)
- [serenity-kit/opaque src/lib.rs（base64 + serde）](https://github.com/serenity-kit/opaque/blob/main/src/lib.rs)
- [meta/opaque-ke](https://github.com/facebook/opaque-ke)
- [@cloudflare/opaque-ts](https://github.com/cloudflare/opaque-ts)（draft-07，WebCrypto）
- [@serenity-kit/opaque on npm](https://www.npmjs.com/package/@serenity-kit/opaque)
- [@cloudflare/opaque-ts on npm](https://www.npmjs.com/package/@cloudflare/opaque-ts)
- [@nthparty/opaque on npm](https://www.npmjs.com/package/@nthparty/opaque)
- [@structured-id/opaque on npm](https://www.npmjs.com/package/@structured-id/opaque)（Pallas，2026-12）

### 口令安全

- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- [NIST SP 800-63B-4（Digital Identity Guidelines: Authentication and Lifecycle Management）](https://pages.nist.gov/800-63-4/sp800-63b.html)
- [Have I Been Pwned: Pwned Passwords API](https://haveibeenpwned.com/API/v3#PwnedPasswords)
- [@noble/hashes README（Argon2 in JS 警告）](https://github.com/paulmillr/noble-hashes)
- [@noble/curves README（ristretto255）](https://github.com/paulmillr/noble-curves)

### SRP 库

- [srp on npm](https://www.npmjs.com/package/srp)（0.2.0 / 2013，`bignum` 原生依赖）
- [secure-remote-password on npm](https://www.npmjs.com/package/secure-remote-password)（0.3.1 / 2018）
- [fast-srp-hap on npm](https://www.npmjs.com/package/fast-srp-hap)（2.0.5 / 2026-11）

### 仓库内证据

- `apps/server/libs/auth/src/modules/opaque/core/opaque.core.service.ts`（startLogin/finishLogin/register/change/forget、40103、等时假计算）
- `apps/server/libs/auth/src/modules/opaque/admin/opaque.admin.service.ts`（管理端改密/清密）
- `apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts`（端点、reauth ticket、admin 白名单）
- `apps/server/apps/api/src/modules/auth/modules/otp/otp.controller.ts`（OTP 端点、admin 白名单）
- `apps/server/libs/auth/src/modules/otp/otp.service.ts`（OTP 建号、身份查找）
- `apps/server/libs/auth/src/modules/password/auth-password.service.ts`（reauth ticket、忘记口令）
- `apps/server/libs/auth/src/modules/password/reauth.setting.service.ts`（reauth 限流 4/60s）
- `apps/server/libs/auth/src/modules/client/client-context.ts`（端上下文、入口白名单、RT body）
- `apps/server/libs/auth/src/modules/client/client-policy.env.ts`（`AUTH_CLIENT_*` 兜底）
- `packages/platform-any/contract/src/client.ts`（clientType/默认策略）
- `packages/platform-any/contract/src/identity.ts`（身份类型/OTP 通道/OPAQUE 客户端错误）
- `apps/server/libs/identity/src/user_identity/entity/user-identity.entity.ts`（password 身份行）
- `apps/server/libs/identity/src/user/entity/user.entity.ts`（`旧账号隔离维度` / `user_name`）
- `apps/server/libs/identity/src/user/shared/user.shared.service.ts`（app 用户 `user_<随机>`）
- `apps/server/apps/api/migrations/1793490000000-AuthWechatMiniapp.ts`（`uq_identity_login_hash`）
- `apps/server/libs/auth/src/modules/shared/shared.service.ts`（`generateAuthTokens`）
- `apps/server/libs/auth/src/modules/session/session.service.ts`（`createAuthSession` 随机 sessionKey）
- `apps/server/libs/auth/src/modules/audit/auth-audit.service.ts`（审计事件与隐私边界）
- `apps/server/apps/api/src/middleware/src/logger.middleware.ts`（请求日志脱敏）
- `apps/server/libs/utils/src/mask.ts`（`password` 默认敏感键）
- `apps/miniapp/src/api/auth.ts`（OPAQUE 运行期探测、登录流程、记住我只存用户名）
- `apps/miniapp/src/utils/hmac-sha256.ts`（纯 JS HMAC 先例）
- `apps/miniapp/src/api/device.ts`（设备登记）
- `旧 wechat-sign 兼容模块（Round7 已删除）`（per-session signKey）
- `apps/miniapp/scripts/check-main-package-size.ts`（主包 2MB 门禁）
- `apps/docs/src/zh-CN/content/industry-research/miniapp-login-research.md`（WXWebAssembly 实测与工作量）
- `apps/docs/src/zh-CN/content/plans/auth-app-otp-login-plan.md`（B2–B4 计划、§9 密码方案）
