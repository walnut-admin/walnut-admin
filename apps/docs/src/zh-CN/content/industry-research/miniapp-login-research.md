# 小程序账号登录技术方案调研（2026-12）

> **2026-12-12 方向变更（优先于全文）**：所有者已拍板**不再依赖微信外部登录**。本文推荐的
> 「原生微信一键登录 + 手机号快速验证」已取消；小程序登录改为**账号密码 + 手机/邮箱 OTP**
> （B2–B4 已落地，见 [App realm 登录计划](../plans/auth-app-realm-otp-plan.md) 与
> [无 WASM 密码登录调研](./miniapp-password-login-without-wasm-research.md)）。
> 文内关于 OPAQUE / WXWebAssembly / 微信手机号组件的比较保留为历史技术证据，不再是当前路线。
>
> **2026-12-16 最终追记**：账号密码最终统一为 **OPAQUE（仅 `opaque-v1`）而非 Argon2id**；WXWebAssembly
> 路径经 spike 验证后已**全量上线**（cap `cap-wx` + OPAQUE WASM / glue 构建期抽取，密码登录 / 设置 /
> 修改 UI 落地，CAP 等价例外与 2027 门禁移除）；DevTools 闭环通过，iOS / Android 真机兼容性待人工；
> 见 ADR 0043 / 0044 与 [小程序路线图](../roadmap/miniapp.md)。

> **状态：调研 · 2026-12-10 定版（as-of 快照，不随代码维护）**
>
> **定位**：industry-research 栏目的专项调研——回答「微信小程序端如何完成账号登录、登录后如何通过
> 后端安全链」。配套的选型事实基线见同目录
> [mobile-miniapp-selection-research.md](./mobile-miniapp-selection-research.md)（weapp-vite + wevu
> 形态、端支持矩阵），安全链组件的机制说明见
> [shared/opaque.md](../shared/opaque.md) / [shared/sign.md](../shared/sign.md) /
> [shared/capjs.md](../shared/capjs.md) / [shared/device.md](../shared/device.md)——本篇不重复它们的
> 机制细节，只讨论「小程序侧能不能跑、后端要开哪些口子」。
>
> **读者**：评审小程序登录方案、准备排期的仓库所有者与 agent。
>
> **证据口径**：全部结论来自**读仓库实际代码 + 官方文档 + npm 包产物**（2026-12-10 检索口径），
> 未做微信真机实测的部分一律标注「Node 模拟 / 待真机验证」。官方文档标【官方】，第三方仓库与社区
> 资料标【社区】。本篇是决策输入而非长期事实库，版本号与行号引用前请按链接与文件重核。
>
> **一句话结论**：纯 H5 不是最优解；最佳路线是「原生微信一键登录 + 手机号快速验证为主，账号密码
> 为辅」。OPAQUE 上 WXWebAssembly 技术上「有条件可行」，但工作量和真机风险最高，不建议作为第一版。

## 概述

### 本仓上下文

小程序端 `apps/miniapp` 是 weapp-vite 7 + wevu + Vue 3 骨架，依赖里已经带入
`@serenity-kit/opaque` 与 `@wevu/web-apis`。`apps/miniapp/src/api/auth.ts` 已经**逐字对齐 admin**
实现了 OPAQUE 登录的四个客户端步骤，并加了运行期能力探测：

- `isOpaqueRuntimeSupported()` 要求 `WebAssembly`、`atob`、`crypto.getRandomValues`、
  `crypto.subtle` 同时存在；
- 微信 AppService 里 `typeof WebAssembly === 'undefined'`（只有 `WXWebAssembly`，且
  `instantiate` 只吃代码包路径、不吃 bytes）；`crypto` 也没有原生实现；
- `@wevu/web-apis` 的 crypto fallback 用 `Math.random()`，其 README 明确「不能用于密钥或认证
  令牌」——所以探测用 `subtle` 是否存在来判定「原生随机源」，避免把不安全 fallback 当可用。

账号体系是 OPAQUE：`password` 身份存的是 OPAQUE registration record（
`apps/server/libs/auth/src/modules/opaque/core/opaque.core.service.ts` 注释说明 value 走 AES-GCM 加密），
**服务端没有明文/哈希口令可用来做传统校验**。这是后文「账号密码路线」所有方案共同的前提。

登录之后还有一条全局安全链。`apps/server/apps/api/src/app/app.module.ts` 注册的 APP_GUARD 顺序是：

```text
IP → Security → Device → Risk(pre) → Cap(pre) → JWT → Risk(post) → Cap(post) → MFA → Sign → Lock
```

除显式标注 `@WalnutAdminGuardSignFree()` 的端点外，登录后的所有业务 API 都要过
`WalnutAdminGuardSign`。也就是说：**只解决登录、不解决签名，登录后仍然不能用。**

### 调研问题

1. OPAQUE 的 WASM 能否在微信小程序里跑（WXWebAssembly 是否吃 wasm-bindgen 产物）？
2. 小程序没有 WebCrypto，OPAQUE 需要的密码学安全随机数从哪来？
3. 后端安全链（device / CAP / sign / RT cookie）对小程序要开多大的口子？
4. 微信原生登录（`wx.login` / 手机号快速验证）、web-view H5、账号密码三条路线的成本与风险各是什么？

### 证据口径

- **实测**：Node 里模拟 WXWebAssembly 的 path-only 加载语义、包装 `crypto.getRandomValues` 计数、
  按服务端算法复算 CAP——这些是「模拟实测」，不是微信真机结论。
- **官方**：微信开放文档的能力声明、基础库版本门槛；微信 typings 的 API 形状。
- **仓库**：路径直接指向本仓文件，供评审时点开核对。

## 0. 结论先行

1. **登录不是唯一阻塞，SignGuard 是全站门。** 小程序要么整体移植 RSA 握手 + HMAC + HKDF，要么
   后端为小程序开一条签名通道；只做登录等于没做。
2. **服务端没有「明文口令校验」备份通道。** 想走「RSA 加密密码 + 现有公钥」必须先新增一个
   verifier，不是加一个端点就完事。
3. **`@wevu/web-apis` 不是万能兼容层。** 它提供 `atob`/`btoa`/`TextEncoder`/`TextDecoder`/
   `fetch`/XHR/URL/streams，但没有标准 `WebAssembly`，`crypto` fallback 也不可用于认证。
4. **WXWebAssembly 承载 OPAQUE「有条件可行」**：glue 只依赖 `compile` / `instantiate` /
   `Instance` 三个入口，Node 模拟已跑通注册 + 登录；但 `Table.set/grow` 对 externref 的支持必须
   真机验证，失败则应放弃这条路（止损判据见 §1.6）。
5. **微信一键登录与手机号快速验证是投入产出比最高的部分**：`wx.login` 无主体门槛、免费；手机号
   组件要求非个人主体 + 认证，0.03 元/次（1000 次体验额度）。两者都不依赖 OPAQUE。
6. **web-view H5 是「保留同一套 OPAQUE 口令」的最低风险桥**，但个人主体不可用、只能解决登录，
   登录后原生页面调受 sign 保护的 API 仍需小程序通道策略。
7. **推荐第 1 名是「原生混合」**：微信一键 + 手机号 + 小程序独立密码（微信安全键盘 SM2 + 服务端
   Argon2id）+ cookie 桥 + 小程序签名通道，约 3-4 周；第 2 名是「原生微信/手机 + H5 账号密码桥」，
   约 2-3 周。

## 1. WXWebAssembly 可行性

### 1.1 结论

**有条件可行**：技术上可跑通，但必须先做 1-2 天真机 spike，且失败就要止损。

### 1.2 opaque 产物事实

`@serenity-kit/opaque@1.1.0` 是单文件 ESM，WASM 以 base64 内联在 `esm/index.js`。以下数值是
该版本的实测口径（升级后必须重测）：

| 事实            | 数值 / 位置                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| ESM 文件大小    | 434,604 bytes                                                                                           |
| 内联 base64     | 413,272 字符                                                                                            |
| 解码后 wasm     | 309,954 bytes                                                                                           |
| WASM 导入       | 46 个，全部来自 `./opaque_bg.js` 下的函数                                                               |
| WASM 导出       | 18 个：`memory` + 9 个协议函数 + wasm-bindgen helpers + `__wbindgen_externrefs` table                   |
| 内存            | min 17 pages（约 1.06 MiB），无 max                                                                     |
| 表              | `anyfunc` 130（fixed）+ `externref` 128（无 max）                                                       |
| target_features | bulk-memory、multivalue、mutable-globals、nontrapping-fptoint、reference-types、sign-ext（**无 SIMD**） |
| 生成器          | Rust 1.93 / wasm-bindgen 0.2.108（producers section）                                                   |

加载器（`esm/index.js`）的依赖点：

- `WebAssembly.compile` 解码后的 bytes；
- `globalThis.atob` 解内联 base64；
- `__wbg_getRandomValues` 同步调用 `crypto.getRandomValues`；
- `__wbindgen_init_externref_table` 执行 `table.grow(4)` + `table.set(...)`；
- `new TextDecoder(..., { ignoreBOM, fatal })` / `new TextEncoder()`；
- `WebAssembly.instantiate` / `instantiateStreaming` / `instanceof WebAssembly.Instance`；
- 模块求值时就调用 `__wbg_init(...)`，`ready` 是全局 Promise。

### 1.3 WXWebAssembly 官方能力与社区证据

【官方】<https://developers.weixin.qq.com/miniprogram/dev/framework/performance/wasm.html>：

- `WXWebAssembly.instantiate(path, imports)` 与标准 `WebAssembly.instantiate` 类似，差别是第一个
  参数只接受**代码包内 `.wasm` 文件的字符串路径**；
- 支持 `WXWebAssembly.Memory` / `Table` / `Global`；导出支持函数、Memory、Table，**iOS 暂不支持
  导出 Global**；
- 基础库 v2.13.0 起全局可用；v2.14.0 起支持 `.wasm.br`。

官方 typings（`miniprogram-api-typings@5.3.1` 的 `lib.wx.wasm.d.ts`）声明了 `Table.get/set/grow`、
`Memory.grow`、`Module`/`Instance`，但 `instantiate` 只接受 `path: string`；类型标注返回
`Promise<Instance>`，社区实测多返回 `{ instance, module }`，需要 shim 归一化。

真机 wasm-bindgen 适配有先例【社区】：`pppkin/bevy_wechat`（wasm-bindgen 0.2.129，微信小游戏）
把 `WebAssembly.instantiate` 改写为 `WXWebAssembly.instantiate(path, imports)`，并处理
`document.currentScript`、`window`、`queueMicrotask`、iOS 的 async/await；其文档未提
`Table.set/grow` 需要改写，说明该目标环境可用。

### 1.4 可行性验证（Node 模拟，非微信实测）

用 path-only shim 跑通了 opaque 的完整「注册 + 登录」：

- `WebAssembly.compile(bytes)` 返回一个非 plain-object 的 marker；
- `WebAssembly.instantiate(marker, imports)` 转调 `WXWebAssembly.instantiate(path, imports)`，
  兼容 `{ instance, module }` 与直接 `Instance` 两种返回；
- `WebAssembly.Instance` 给 dummy 构造器，让 `instanceof` 不抛错；
- 结果：`ready` 成功，注册/登录完成，客户端与服务端 `sessionKey` 一致。

这说明 **glue 只依赖 compile / instantiate / Instance 三个入口**，其余都是标准 JS；
`atob` / TextEncoder 可由 `@wevu/web-apis` 提供，`crypto.getRandomValues` 可由随机池提供。

证据汇总：

| 探针                                                              | 环境                                        | 结果                                                 |
| ----------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------- |
| path-only shim + `WebAssembly.compile` marker + `Instance` 构造器 | Node 模拟                                   | 通过：注册/登录完成，client/server `sessionKey` 一致 |
| `atob` 解内联 base64                                              | Node 模拟（`@wevu/web-apis` 提供 polyfill） | 通过：完整注册/登录链路跑通                          |
| `Table.set/grow` 对 externref 的支持                              | 微信真机                                    | **未验证**：spike 必做，失败即止损                   |

### 1.5 主要风险（按严重度排序）

| 风险                                 | 说明                                                                                                                                                                                                                                              | 处置                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `Table.set/grow` 对 externref 的支持 | 官方 typings 说支持，但第三方运行时 dimina 的文档明确写「不支持 Table 的 set / grow」【社区】。dimina 是它自己的 WAMR 实现，不等于微信，但这是必须真机验证的信号。若微信真机不支持，`__wbindgen_init_externref_table` 会直接失败，opaque 无法运行 | 1-2 天真机 spike 先验证；失败即止损 |
| 路径与打包                           | wasm 必须在代码包内；需要构建期从 base64 提取为 `dist/assets/opaque_bg.wasm`，并确认 weapp-vite 保留该资产                                                                                                                                        | 构建期提取 + 资产存在性测试         |
| iOS / DevTools 差异                  | DevTools 的 AppService 与真机不是同一套 WASM 实现                                                                                                                                                                                                 | iOS / Android 真机分别回归          |
| 包体积                               | 当前小程序主包约 1.38 MB / 2 MB，`dist/esm.js` 已含 413 KB base64；提取为 310 KB `.wasm` 后净省约 100 KB。若保留内联再叠加密钥学库，主包会逼近上限                                                                                                | 构建期提取 + 体积门禁               |
| 维护                                 | opaque 升级后 base64 布局、glue 入口可能变化                                                                                                                                                                                                      | 版本钉 + 提取测试                   |

### 1.6 工作量

| 事项                                                            |          人日 |
| --------------------------------------------------------------- | ------------: |
| 真机 spike（最小 externref table wasm + `Table.set/grow` 探针） |           1-2 |
| 构建期提取 wasm + 资产校验 + 体积门禁                           |             1 |
| WXWebAssembly shim + 随机池 + atob/TextEncoder 顺序             |           1-2 |
| opaque 四步流程接入 + 错误映射                                  |             1 |
| 真机 e2e（iOS / Android / DevTools）                            |           3-5 |
| **小计（仅 OPAQUE）**                                           |      **8-12** |
| 若叠加完整 sign 栈（RSA keygen + OAEP + HMAC + HKDF）           |          +4-7 |
| 若叠加 CAP + 设备 cookie + RT 通道                              |          +4-6 |
| **全原生 OPAQUE 路线合计**                                      | **约 3-5 周** |

**止损判据**：spike 只验证 `Table.set/grow` + externref + path 加载三项；任一项失败，不再投入
OPAQUE 移植。这个判据也解释了为什么它排在第 4 名——不是技术不可能，而是**验证成本前置且结论可能
是否定的**。

## 2. 安全随机源

### 2.1 结论

**可行**：`wx.getRandomValues` + 启动预取池是正解。

### 2.2 官方能力

【官方】<https://developers.weixin.qq.com/miniprogram/dev/api/device/crypto/wx.getRandomValues.html>：

- 基础库 **2.15.0** 起支持；
- 文档原话是获取「**密码学安全随机数**」；
- 异步回调（支持 Promise 风格），`length` 为字节数，最大 1048576；
- 成功返回 `randomValues: ArrayBuffer`；
- 文档未写调用频率限制。

### 2.3 opaque 实际需要多少随机字节（Node 实测）

包一层 `crypto.getRandomValues` 计数后跑完整注册/登录：

| 操作                 | 调用次数 |  字节数 | 单次大小 |
| -------------------- | -------: | ------: | -------- |
| `startRegistration`  |        4 |     256 | 64       |
| `finishRegistration` |        1 |      32 | 32       |
| `startLogin`         |        3 |     128 | 64/32    |
| `finishLogin`        |        4 |     160 | 64/32    |
| **一次完整登录**     |    **7** | **288** | 最大 64  |
| 完整注册 + 登录      |       15 |     704 | 最大 64  |

所以 **4 KiB 池足够几十次登录**；低于 1 KiB 时异步补池即可。池耗尽必须 fail-closed，**绝不降级
`Math.random`**——`@wevu/web-apis` 的 fallback 已明确不可用于认证。

### 2.4 实现要点与工作量

- 在 `import('@serenity-kit/opaque')` **之前** `await` 预取；
- 覆盖 `globalThis.crypto` 为 `{ getRandomValues }`（不要 `subtle`）；
- 每次填充后异步补池；同步调用只从池里拷贝；
- `isOpaqueRuntimeSupported()` 改为检查「池已就绪 + 至少 N 字节」，不再检查 `crypto.subtle`。

**工作量：0.5-1 人日。**

## 3. atob / btoa

### 3.1 结论

**已具备**，不需要自己写。

- `@wevu/web-apis` 自带标准 `atobPolyfill` / `btoaPolyfill`（`dist/base64-0QIxgEN4.mjs`），实现是
  标准 base64（含非法字符/长度校验），随 `appPrelude.webRuntime` 注入。
- 官方 `wx.base64ToArrayBuffer` 可用，但文档标注「从基础库 2.4.0 开始，本接口停止维护」，不建议
  依赖。
- 若构建期把 opaque 的内联 base64 替换为空串，`atob('')` 仍会被调用一次，成本可忽略。若不想依赖
  `atob`，可把 `wasmData()` 改成返回 marker（需处理 `__wbg_init` 对 plain object 的 destructure，
  建议用 class 实例）。

**工作量：0.25 人日（主要是确认注入顺序）。**

## 4. 后端安全链适配面

### 4.1 现状：一条全局链，cookie 是主通道

`apps/server/apps/api/src/app/app.module.ts` 的 APP_GUARD 顺序见「概述」；关键读取点如下：

| 组件                   | 读什么                                                                    | 位置                                                                       |
| ---------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| DeviceGuard            | `DEVICE_ID` 签名 cookie                                                   | `apps/server/libs/guards/src/guards/device.guard.ts`                       |
| CapGuard               | `CAPJS_TOKEN` + `DEVICE_ID` cookie                                        | `apps/server/libs/guards/src/guards/cap.guard.ts`                          |
| SignGuard              | `X-Sign` / `X-Nonce` / `X-Timestamp` + `DEVICE_ID` / `SIGN_TICKET` cookie | `apps/server/libs/guards/src/guards/sign.guard.ts`                         |
| 响应加密拦截器         | `DEVICE_ID` cookie                                                        | `apps/server/libs/guards/src/interceptors/response/encrypt.interceptor.ts` |
| OPAQUE finish strategy | `DEVICE_ID` cookie                                                        | `apps/server/libs/auth/src/modules/opaque/user/opaque.user.strategy.ts`    |
| 刷新                   | `RT_JTI` cookie                                                           | `apps/server/libs/auth/src/modules/cookie/cookie.service.ts`               |

- `DEVICE_ID` 由 `POST /system/device/initial` 下发（
  `apps/server/apps/api/src/modules/system/device/device.controller.ts`），签名 cookie、30 天滑动
  续期（`apps/server/libs/const/src/app/cookie.ts`）。
- 登录端点（`/auth/opaque/user/login/start|finish`）只标了 `@WalnutAdminGuardJwtFree()`，
  **没有** `SignFree` / `CapFree`（
  `apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts`）。
- CAP token 缺失时，即使 `shouldChallenge=false` 也抛 40117（`cap.guard.ts`）——**CAP token 是硬
  门槛，不是「有风险才要」**。

小程序没有浏览器 cookie jar，这一组 cookie 通道就是第一层要补的东西。

### 4.2 桌面端是怎么被放行的（不能照搬到小程序）

桌面端只放行了 **Security guard 的 OS/浏览器白名单**，不是整套安全链：

- `security.guard.ts` 定义 `@walnut/desktop/<semver>` UA token；命中后直接 `return true`，跳过
  OS/browser 白名单。
- `apps/desktop/src/main/index.ts` 只是把 Electron 默认 UA 里的 `Electron/<ver>` 去掉，保留
  `@walnut/desktop/<version>`；Electron 里跑的仍是 admin SPA，**device/CAP/sign 全部照旧**。
- 这个 token 是客户端自报 UA，**不是认证边界**（任何客户端都能伪造）。微信小程序的 UA 由平台
  固定，且默认浏览器白名单已含 `WeChat`（`apps/server/libs/cache/src/service/appSettings.cache.ts`），
  所以小程序不需要 UA 豁免。

| 维度                | 桌面端                               | 小程序                         |
| ------------------- | ------------------------------------ | ------------------------------ |
| 豁免的东西          | 仅 Security guard 的 OS/浏览器白名单 | 无（UA 白名单天然命中 WeChat） |
| device / CAP / sign | 全部照旧                             | 全部需要单独适配               |
| cookie jar          | Chromium 原生具备                    | **没有**，需 D1 cookie 桥      |
| UA 可信度           | 客户端自报，可伪造                   | 平台固定，但不构成认证         |
| 结论                | 先例不可复用                         | 必须做安全链适配               |

### 4.3 CAP：纯 JS 可解，但要注意耗时

- 服务端算法是纯 JS：`prng`（FNV-1a + xorshift）+ `sha256`（`@cap.js/server` 的实现）。
- 默认配置 `count=10, size=16, difficulty=4`（`appSettings.cache.ts`）。
- 按服务端算法实现客户端求解并调用 `redeemChallenge`，**成功**：540,975 次 SHA-256，Node 约 1.5 s。
- 手机纯 JS 预计 3-15 s；两个务实选项：
  - 给小程序通道用 `difficulty=3`（约 4 万次哈希，手机 0.5-2 s；随机通过概率仍极低）；
  - 或用 WXWebAssembly 跑一个**无 glue 的 SHA-256 小模块**（约 1-2 KB），速度接近原生。
- admin 端用的是 `cap_wasm.js`（wasm-bindgen glue，
  `apps/admin/src/store/modules/component/comp-capjs.ts`），不能直接搬到小程序；但 PoW 本身不依赖它。

**CAP 求解工作量：2-3 人日**（含难度策略与联调）。

### 4.4 签名栈：最大的隐藏成本

- 客户端生成 RSA-2048-OAEP-SHA256 密钥对 → `POST /security/sign/initial` 登记公钥 →
  `POST /security/sign/aes-key` 拿 RSA 加密的 AES key → 本地私钥解密 → 单因子
  `HMAC-SHA256(raw, aesKey)`；登录后双因子 `HKDF-SHA256(sessionKeyHash, aesKey, info)`
  （`apps/admin/src/store/modules/app/app-security.ts`、
  `packages/platform-web/client/src/browser/crypto/derive/api-sign-key.ts`）。
- 服务端 `sign.guard.ts` 校验 RSA 公钥缓存、时间戳、nonce、SIGN_TICKET、AES key、HMAC。
- 小程序端没有 WebCrypto；纯 JS 实现 RSA **keygen** 很慢（2048 位在手机上可能 3-30 s），且
  `buildSignRaw` 含 `ua`——小程序能否拿到与 `wx.request` 完全一致的 UA 仍是未验证点
  （`wx.getRendererUserAgent()` 只保证「WebView 的 UA」，不保证等于网络层 UA）。

### 4.5 适配选项

| 方案                           | 做法                                                                                                                                                                                                                                  | 后端人日 | 客户端人日 | 风险 / 评价                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------: | ---------: | ------------------------------------------------------------------------------------- |
| **D1 cookie 桥**               | 在 `CookieParserMiddleware`（`apps/server/apps/api/src/middleware/middleware.module.ts`）**之前**加中间件：把 `X-MiniApp-Cookie` 请求头写回 `req.headers.cookie`；客户端用 `res.cookies` / `res.header['set-cookie']` 维护 cookie jar |    0.5-1 |          1 | 签名 cookie 仍由 cookie-parser 验签；device/CAP/RT/SIGN_TICKET 全部复用；**推荐先做** |
| **D2 完整移植 sign 栈**        | 纯 JS RSA-OAEP 解密 + HMAC + HKDF；keygen 可用 JS 库或服务端代生成                                                                                                                                                                    |        0 |        4-7 | 复杂、包体积、UA 一致性风险；可做但性价比低                                           |
| **D3 小程序专用签名模式**      | 服务端在 device initial / 登录时下发 per-device secret；小程序用 HMAC(secret) 代替 RSA 握手                                                                                                                                           |      2-3 |        1-2 | 安全模型变化，需 owner 拍板；比移植简单                                               |
| **D4 小程序通道 SignFree**     | 新增 `X-Client-Channel: miniapp`，SignGuard 对该通道跳过；靠 JWT + device + CAP + risk + TLS                                                                                                                                          |      1-2 |          0 | 最省事，但放弃 sign 纵深；需安全评审                                                  |
| **D5 服务端代生成 RSA 密钥对** | 新端点生成 keypair，公钥进缓存、私钥经 TLS 返给客户端                                                                                                                                                                                 |        1 |          1 | 服务端知道私钥，弱化「客户端持有服务端不知道的秘密」；需 owner 拍板                   |

**D 的推荐**：先做 **D1 cookie 桥**（解决 device/CAP/RT 的传输），再单独决策 sign：

- 若小程序只是轻量伴生应用：D4 或 D3；
- 若要保留完整纵深且接受成本：D2（配合 D5 可省 keygen）；
- **不要**因为桌面端有 UA 豁免就认为小程序可以「可信放行」——那是两回事。

**D 的工作量**：cookie 桥 1.5-2 人日；CAP JS 求解 2-3 人日；sign 方案按上表 2-7 人日。

## 5. 微信一键登录与手机号快捷登录

### 5.1 `wx.login` → code → code2Session

【官方】<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html>：

1. `wx.login()` 拿临时 `code`；
2. 服务端调 `auth.code2Session`：
   `GET https://api.weixin.qq.com/sns/jscode2session?appid=APPID&secret=SECRET&js_code=JS_CODE&grant_type=authorization_code`；
3. 返回 `openid` / `session_key` / `unionid`（绑定开放平台时）；
4. `code` 只能使用一次；`session_key` **不得下发到小程序**。

错误码：-1 / 40029 / 40226 / 45011，见
<https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html>。
`wx.login` 不要求企业认证，是更稳的第一条腿。

### 5.2 手机号快速验证

【官方】<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html>：

- `button open-type="getPhoneNumber"` → `bindgetphonenumber` 拿 `code`；
- 服务端 `POST https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=...`，
  body `{ code }`，返回 `phone_info.phoneNumber/purePhoneNumber/countryCode`；
- **code 5 分钟有效、只能消费一次**；与 `wx.login` 的 code **不能混用**；
- 前置条件：**非个人主体 + 已完成认证**；
- 收费：2023-08-28 起每次成功 **0.03 元**，每个小程序 1000 次体验额度；政府/非营利/事业单位/
  公立医疗/学历教育等符合条件免费。

### 5.3 现有后端可复用的部分

| 能力                     | 现状                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 手机号身份               | `sys_user_identity` 已有 `phoneNumber` 类型（`packages/platform-any/contract/src/identity.ts`）                                                     |
| 手机号 OTP 登录/自动注册 | 已有 `OtpService.validateIdentity`（`apps/server/libs/auth/src/modules/otp/otp.service.ts`），按 phone/email 查找身份、自动注册、返回 token payload |
| 短信                     | 已有阿里云 PNVS（`apps/server/libs/sms/src/aliyun/aliyun.sms.service.ts`），但微信手机号组件不走短信                                                |
| 微信 / openid            | **完全没有**：无配置、无模块、无表、无身份类型（全仓 grep 仅 UA 白名单里的 `WeChat`）                                                               |

### 5.4 后端改动清单

**微信一键登录：**

1. `apps/server/libs/config/src/validation.ts` + `apps/server/env-encrypted/*`：新增
   `WECHAT_MP_APPID`、`WECHAT_MP_SECRET`。
2. 新模块 `apps/server/libs/auth/src/modules/wechat/`：
   - `wechat.api.service.ts`：`code2Session`、`getAccessToken`（`cgi-bin/token`，Redis 缓存
     `expires_in-300`）、`getPhoneNumber`；
   - `wechat.user.service.ts`：按 `appid+openid` 查绑定；未绑定返回 `bindTicket`；已绑定签发 token；
   - `wechat.controller.ts`：`POST /auth/wechat/login`、`POST /auth/wechat/phone-login`、
     `POST /auth/wechat/bind`；
   - DTO + 错误映射 + auth log 类型（新增 `WECHAT`）。
3. 新表 `sys_user_wechat`（推荐独立表，而不是改 `ck_user_identity_type`）：
   - `id uuid`、`user_id uuid FK`、`app_id varchar`、`openid varchar`、`unionid varchar null`、
     `nickname/avatar null`、时间戳；
   - 唯一索引 `(app_id, openid)`；`unionid` 普通索引；
   - migration + entity + repo + service。
4. Token 签发：复用 `AuthSharedService.generateAuthTokens`；小程序通道需要把 RT 以 body/header
   形式返回（或 D1 cookie 桥复用 RT cookie）；AT 加 `ch=mp` claim（若走 D3/D4）。
5. 契约：`AuthRoutes.WECHAT_*`、DTO、`packages/generated/api-types` 重新生成。
6. 风控/限流：`@WalnutAdminDecoratorThrottle`、失败登录 risk、设备绑定；CAP 策略（建议保留）。
7. 测试：单测 mock 微信 HTTP、集成测试（真实 PG）、小程序 e2e（真实 appid）。

**手机号登录：**

- 复用 `OtpService.validateIdentity('sms', phone, language, deviceId)` + `generateAuthTokens`；
- 新增 `getPhoneNumber` 调用与 access_token 缓存；
- 手机号已绑定其他用户时走「换绑/合并」策略；
- 新用户自动注册受 `OtpSettingService.getNewUserSignup('sms')` 控制。

**工作量**：微信登录后端 3-4 人日 + 手机号 2-3 人日 + 契约/测试/文档 2-3 人日；客户端 2-3 人日。
合计约 **8-12 人日**。

**前置条件**：手机号组件要求非个人主体 + 认证；当前 `apps/miniapp/project.config.json` 的 appid 是
`wx9028775f9f42e6aa`，主体资质需确认。

## 6. web-view H5 方案

### 6.1 结论

**有条件可行**：适合「保留 OPAQUE 同口令」的桥，不适合做主登录。

### 6.2 官方约束

【官方】<https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html>：

- 「**个人类型的小程序暂不支持使用**」；
- 其它网页需在小程序管理后台配置**业务域名**；
- `bind:message`「会在以下特定时机触发并收到消息：小程序后退、组件销毁、分享、复制链接
  （2.31.1）」——**不能实时通信**；
- 「web-view 网页与小程序之间不支持除 JSSDK 提供的接口之外的通信」；
- 每个页面只能有一个 web-view，自动铺满全屏；插件不支持。

### 6.3 现实约束

- admin 是桌面布局；需要做**移动 H5 登录页**（可复用 `apps/admin/src/views/auth` 的 OPAQUE/CAP
  组件，但布局要移动化）。
- H5 是真实浏览器环境，**OPAQUE / CAP wasm / WebCrypto / cookie / sign 栈全部原生可用**，无需移植。
- H5 与 API 同站时 cookie 正常；跨站需要 `SameSite=None; Secure` 与 CORS 配置。

### 6.4 Token 传递（建议流程）

1. 小程序生成高熵 `state`，并先 `POST /system/device/initial` 拿 `deviceId`；
2. 打开登录页：

```text
https://<h5-domain>/auth/mobile?mp_state=<state>&mp_device=<deviceId>
```

3. H5 完成 OPAQUE 登录后，调新增 `POST /auth/mp/handoff`（H5 已登录，带 AT/RT）→ 服务端生成
   **一次性 handoff code**（Redis，TTL 60s，绑定 userId + deviceId + state）；
4. H5 调 `wx.miniProgram.navigateBack()` 或 `postMessage({ code })`；小程序在 `bindmessage`
   收到后，或轮询 `GET /auth/mp/handoff?state=...`；
5. 小程序调 `POST /auth/mp/handoff/exchange`（code + deviceId）换自己的 AT/RT。

**安全要点**：不要把 AT/RT 放 URL；handoff code 一次性、短 TTL、绑定 device + state；H5 域名必须
在业务域名白名单；state 必须高熵。

### 6.5 关键限制

- **H5 只解决「登录」**：登录后小程序原生页面调业务 API 仍然要过 SignGuard。若小程序只是 H5 壳、
  所有业务都在 web-view 里，则没问题；若原生页面也要调 API，仍需 D3/D4 的小程序通道策略。
- 个人主体直接不可用；业务域名 / ICP / 备案是硬前置。

**工作量：移动 H5 登录页 2-3 人日 + handoff 端点 2-3 人日 + web-view 页/轮询 1-2 人日 +
联调 1-2 人日 = 6-10 人日**（不含主体/域名审批）。

## 7. 业界对照

### 7.1 微信官方安全键盘（SM2）

【官方】<https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/safe-password.html>：

- 用 `input type="safe-password"`；证书由腾讯签名、绑定业务 SM2 公钥；
- 密文格式大致为
  `V02_ + sm2(header + timestamp + '\0' + pbkdf_hmac_hex(password, salt) + '\0' + nonce + '\0' + 随机数)`；
- 后台用 SM2 私钥解密，得到密码 hash，与库中保存的 hash 比对；
- 官方明确「后台只能得到脱敏后的密码 hash，无法得到明文」。

### 7.2 银行 / 金融类小程序

公开资料与专利显示，常见组合是 SM2 + 服务端 hash + 设备指纹 + 短信/人脸兜底。Authing 的小程序
SDK 也同时提供 RSA 与 SM2 两种密码加密方式（`@authing/miniapp-jsencrypt` /
`@authing/miniapp-sm2encrypt`）【社区】。

### 7.3 通用小程序

手机号快速验证 > `wx.login` openid > 账号密码兜底 + 短信验证码。**账号密码通常不是主路径**——
这一点与本仓「账号密码是桌面端主路径」的现状相反，也是推荐方案里微信/手机号排在前面的原因。

### 7.4 本仓的现实：没有「传统公钥加密密码」的备份通道

- 全仓 grep：只有 OPAQUE、OTP、OAuth、Google，没有 `passport-local` 的明文/哈希密码策略；
  `password` 身份存的是 OPAQUE registration record，服务端**无法**校验明文口令。
- `POST /security/rsa/public-key` 和请求解密拦截器确实存在（
  `apps/server/libs/guards/src/interceptors/request/decrypt.interceptor.ts`），可以复用「服务端 RSA
  公钥 + AES-GCM 信封」来加密**新口令**；但它不能用来校验现有 OPAQUE 口令。
- 因此，「放弃 OPAQUE、小程序走 RSA 加密密码 + 短信/微信绑定」**不是改一个端点**，而是要新增一个
  verifier 体系。

### 7.5 三条账号密码路线对比

| 路线                                  | 同口令                   | 服务端看到明文                                  | 新凭证 / 迁移                 | 工作量                        | 风险                                                               |
| ------------------------------------- | ------------------------ | ----------------------------------------------- | ----------------------------- | ----------------------------- | ------------------------------------------------------------------ |
| **G1 安全键盘 + 服务端 hash**         | 否（需在小程序首次设置） | 否（只看到 PBKDF2 hash，建议服务端再 Argon2id） | 新 verifier；存量用户首次设置 | 9-13 人日 + 证书申请 1-3 人日 | 证书/主体资格、hash 算法细节需实测；pass-the-hash 需服务端二次哈希 |
| **G2 RSA 加密密码 + 服务端 Argon2id** | 否（同上）               | 否（TLS + RSA 信封）                            | 新 verifier                   | 6-9 人日                      | 客户端需 RSA-OAEP 加密库；同 G1 的迁移问题                         |
| **G3 H5 web-view 保留 OPAQUE**        | **是**                   | 否                                              | 无                            | 6-10 人日                     | 个人主体不可用；UX 是网页；handoff 安全                            |

### 7.6 OPAQUE 的社区支持

- `serenity-kit/opaque` 的 GitHub issues 搜索 `miniprogram` / `wechat` 结果为 0；没有官方小程序
  适配，也没有社区方案。必须自己改 glue / 加载器。
- 官方 FAQ 明确它是「内联 WASM」设计，正是为了免打包器配置；这也意味着它假设标准 `WebAssembly`。

## 8. 推荐组合方案排序

> 假设：一名熟悉前后端与小程序的安全工程师；人日为粗略估算，不含代码评审、发版、微信审核等待。

### 8.1 排序总表

| 排名 | 方案                               | 组成                                                                  | 报告估算总工期                              | 主要代价                                                      |
| ---: | ---------------------------------- | --------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------- |
|    1 | **原生混合**                       | 微信一键 + 手机号 + 小程序独立密码（安全键盘）+ cookie 桥 + sign 通道 | 约 3-4 周                                   | 小程序密码是第二套凭证，需产品接受「首次设置」                |
|    2 | **原生微信/手机 + H5 账号密码桥**  | 微信一键 + 手机号原生；账号密码走 web-view H5，handoff 回小程序       | 约 2-3 周                                   | 个人主体不可用；账号密码是网页体验；登录后原生 API 仍要 D3/D4 |
|    3 | **纯 H5**                          | 所有登录走 web-view                                                   | 6-10 人日（仅登录）                         | 个人主体不可用；原生页面仍不能调受 sign 保护的 API            |
|    4 | **OPAQUE-on-WXWebAssembly 全原生** | 移植 OPAQUE + sign + CAP                                              | 约 3-5 周（仅 OPAQUE 8-12 人日，sign 另计） | Table.set/grow 真机风险；opaque 升级维护                      |

### 8.2 第 1 名（产品最优）：原生混合

- **组成**：
  - `wx.login` → openid 绑定/登录（免费、无主体门槛）；
  - 手机号快速验证（非个人 + 认证主体；0.03 元/次，1000 次免费）；
  - 账号密码：微信安全键盘（SM2）+ 服务端 Argon2id verifier，首次登录后设置「小程序登录密码」；
  - D1 cookie 桥 + D3/D4 小程序签名通道。
- **工作量拆分**：

| 工作项                           |          人日 |
| -------------------------------- | ------------: |
| 后端：微信 / 手机号              |          8-12 |
| 后端：密码通道                   |           5-8 |
| 后端：cookie 桥 + sign 通道      |           3-5 |
| 客户端：微信 / 手机号            |           2-3 |
| 客户端：安全键盘                 |           2-3 |
| 客户端：cookie jar / CAP         |           3-4 |
| **报告估算总工期（前后端并行）** | **约 3-4 周** |

- **优点**：原生体验最好；不移植 OPAQUE；账号密码有官方加密组件；微信/手机号是行业主路径。
- **代价**：小程序密码是**第二套凭证**，与 web OPAQUE 密码不自动同步；需要产品接受「首次设置」。

### 8.3 第 2 名（保留 OPAQUE 同口令的最低风险）：原生微信/手机 + H5 账号密码桥

- **组成**：微信一键 + 手机号原生；账号密码走 web-view H5（复用 admin OPAQUE/CAP/sign），
  handoff 回小程序。
- **工作量拆分**：

| 工作项                             |          人日 |
| ---------------------------------- | ------------: |
| 后端：微信 / 手机号                |          8-12 |
| 后端：handoff 端点                 |           2-3 |
| 后端：D3/D4 通道                   |           2-5 |
| 客户端 / H5：移动登录页            |           2-3 |
| 客户端 / H5：web-view 页 / handoff |           2-3 |
| **报告估算总工期（前后端并行）**   | **约 2-3 周** |

- **优点**：**不需要移植 OPAQUE/sign**；同一套账号密码；H5 里 CAP/OPAQUE 都是原生浏览器能力。
- **代价**：个人主体不可用；账号密码是网页体验；登录后原生 API 仍要 D3/D4。

### 8.4 第 3 名（不推荐）：纯 H5

所有登录都走 web-view。问题：个人主体直接不可用；`postMessage` 时机受限；要重建移动 H5 登录/
会话；小程序原生页面仍不能调受 sign 保护的 API（除非整个业务都 H5 化）。只适合「存量 H5 复用/
活动页」，不适合作为主业务载体——同目录
[mobile-miniapp-selection-research.md](./mobile-miniapp-selection-research.md) 对「原生 + web-view」
的判定与此一致。

### 8.5 第 4 名（技术最激进）：OPAQUE-on-WXWebAssembly 全原生

- **优点**：同口令、零知识、原生体验、无需新 verifier。
- **代价**：3-5 周；`Table.set/grow` 真机风险；sign 栈仍需移植或开通道；opaque 升级维护。
- **适用**：零知识是硬性要求，且团队接受 1-2 天 spike 可能得出「不可行」的结论。

## 9. 落地顺序建议（最小风险路径）

1. **第 1 周：两个并行 spike**
   - WXWebAssembly：最小 externref table wasm，验证 `Table.set/grow`、path 加载、iOS/Android/
     DevTools；失败则排除 OPAQUE 原生路线。
   - 后端：D1 cookie 桥 + 小程序 UA/设备初始化/CAP 求解联调；确认 `res.cookies` /
     `x-miniapp-cookie` 可用。
2. **第 2-3 周：微信一键 + 手机号登录**
   - 后端 `code2Session` / `getPhoneNumber` / openid 绑定表 / token 签发；客户端按钮与绑定页。
   - 这是投入产出比最高的部分，且不依赖 OPAQUE。
3. **第 3-4 周：账号密码路线拍板**
   - 能接受「小程序独立密码」→ 安全键盘 + Argon2id（第 1 名）。
   - 必须同口令且主体非个人 → H5 桥（第 2 名）。
   - 零知识硬要求 → 继续 OPAQUE spike（第 4 名）。
4. **最后：sign 通道策略**（D3/D4）与全链路 e2e；不要把 sign 移植留到最后才发现。

## 相关文档

- [mobile-app / miniapp 跨端选型调研](./mobile-miniapp-selection-research.md)——weapp-vite + wevu
  形态与端支持矩阵的事实基线
- [OPAQUE 协议](../shared/opaque.md) / [接口签名](../shared/sign.md) /
  [CAP 人机校验](../shared/capjs.md) / [设备标识](../shared/device.md)——安全链各组件的机制说明

## 参考来源

### 微信官方

| 主题                         | 链接                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| WXWebAssembly                | <https://developers.weixin.qq.com/miniprogram/dev/framework/performance/wasm.html>                           |
| `wx.getRandomValues`         | <https://developers.weixin.qq.com/miniprogram/dev/api/device/crypto/wx.getRandomValues.html>                 |
| `wx.base64ToArrayBuffer`     | <https://developers.weixin.qq.com/miniprogram/dev/api/base/wx.base64ToArrayBuffer.html>                      |
| `wx.request`                 | <https://developers.weixin.qq.com/miniprogram/dev/api/network/request/wx.request.html>                       |
| 小程序登录流程               | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/login.html>                         |
| `auth.code2Session`          | <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html>               |
| 手机号快速验证组件           | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/getPhoneNumber.html>                |
| `phonenumber.getPhoneNumber` | <https://developers.weixin.qq.com/miniprogram/dev/server/API/user-info/phone-number/api_getphonenumber.html> |
| web-view 组件                | <https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html>                                   |
| 安全键盘（SM2）              | <https://developers.weixin.qq.com/miniprogram/dev/framework/open-ability/safe-password.html>                 |
| `wx.login`                   | <https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html>                          |
| `wx.getRendererUserAgent`    | <https://developers.weixin.qq.com/miniprogram/dev/api/base/system/wx.getRendererUserAgent.html>              |

### 第三方 / 社区

| 主题                                           | 链接                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| dimina WXWebAssembly 文档（Table 限制说明）    | <https://github.com/didi/dimina/blob/main/docs/WXWebAssembly.md>   |
| bevy_wechat（wasm-bindgen 微信小游戏适配先例） | <https://github.com/pppkin/bevy_wechat>                            |
| Authing 小程序 SDK（RSA/SM2 密码加密参考）     | <https://docs.authing.cn/v2/reference/sdk-for-weixin-miniapp.html> |

### 仓库内证据文件

- `@serenity-kit/opaque@1.1.0` 的 `esm/index.js`（内联 WASM、`WebAssembly.compile`、`atob`、
  `getRandomValues`、externref table、`ready` 初始化）
- `apps/miniapp/src/api/auth.ts`（OPAQUE 四步流程 + 运行期能力探测）
- `apps/server/apps/api/src/app/app.module.ts`（APP_GUARD 顺序）
- `apps/server/apps/api/src/middleware/middleware.module.ts`（cookieParser 挂载点）
- `apps/server/libs/guards/src/guards/security.guard.ts`（桌面 UA 白名单）
- `apps/server/libs/guards/src/guards/device.guard.ts` / `cap.guard.ts` / `sign.guard.ts`
- `apps/server/libs/guards/src/interceptors/response/encrypt.interceptor.ts`
- `apps/server/apps/api/src/modules/auth/modules/opaque/user/opaque.user.controller.ts`
- `apps/server/libs/auth/src/modules/opaque/user/opaque.user.strategy.ts`
- `apps/server/apps/api/src/modules/system/device/device.controller.ts`
- `apps/server/libs/const/src/app/cookie.ts`
- `apps/server/libs/cache/src/service/appSettings.cache.ts`
- `apps/server/libs/auth/src/modules/otp/otp.service.ts`
- `apps/server/libs/sms/src/aliyun/aliyun.sms.service.ts`
- `apps/desktop/src/main/index.ts`（Electron UA 改写）
- `apps/admin/src/store/modules/app/app-security.ts`（sign 栈客户端实现）
- `packages/platform-any/contract/src/identity.ts`（身份类型契约）
- `apps/miniapp/project.config.json`（appid 与主体信息）
- `@wevu/web-apis` 的 `dist/crypto-*.mjs` 与 README（`Math.random` fallback 的禁用声明）
