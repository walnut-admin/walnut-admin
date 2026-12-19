# Round6 实现摘要：native RSA / exportKey / realm 复用 / storage 升级 / error P2

> **定位**：2026-12-19 Round6 的实现级摘要 —— **native 四端 browser-only 签名、`exportKey` 统一为客户端加密根、R1b realm 同 controller 复用、R2 PoP、R4 严格信封、auth P2 / RT、storage 加固与旧 APK 升级 E2E、error P2、签名调研 / ADR 0054**。
> **口径**：最终本地 main **HEAD `fa6d86a3`**（clean；未 push）。`pnpm prepush` **40/40（202.9s）**；`pnpm test` **40/40**；`openapi:check` 通过；`auth:manifest` 最新；`format:check` / `lint` / `types:check` / `build` 随 prepush 通过。
> 逐项证据在 gitignored `verification-artifacts/2026-12-19-round6/reports/`（本文不复述密钥 / 凭据 / 攻击细节）；**「40/40 全绿」只证明本地门禁 / 单测 / 构建，不等于真实 DevTools / 真机 / 真后端 E2E 验收**。
> 与 Round5 的关系：正文仍是 Round5 时点的 [Round5 四 SDK 独立审计](./sdk-audit-round5.md) 与 [四端覆盖矩阵](../shared/sign-four-end-coverage.md) 的「未做 / 未实现」清单，按本页与各 ADR 的 Round6 追记更新；**不再把 native 写成「没有设备 RSA」或「走 `signKey`」**。

> **2026-12-20 Round7 追记（本文是 Round6 时点快照）**：本文中「v2 / ticket / 响应签名 / R2-B / 旧签名退役 未做」已被 Round7 取代 ——
> 已落地 **Sign v2**（canonical 10 字段含 **UA** / `ticketId`；wire body SHA-256；默认 `dual`）、**一次性 step-up ticket**（旧 15 分钟 `sensitive_op:*` 下线）、
> **响应签名 `X-Response-Sign`**、**R2-B**（旧钥 proof / reset）与**旧签名退役**（`/security/sign/miniapp/key` 40400；旧拦截器 / `SIGN_CREDENTIALS` 删除）。
> 文中「去掉 UA」「`POST /security/sign/ticket`」「R2-B reset 读旧授权」等设计措辞已被 Round7 实现修正。**现状以 [Round7 实现摘要](./round7-signing-hardening.md) 为准**；
> ADR 0054 已转 `Accepted`。

## 1. 一页结论

| 主题         | Round6 最终状态                                                                                                                                                                                                                                    | 主要落点                                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exportKey`  | **所有认证方式都在客户端获得**；服务端登录响应 / SSE / OpenAPI **无该字段**（旧 `sessionDataKey` / `sessionExportKey` 已移除）；`sessionKey` 仍为签名根                                                                                            | `@walnut/sign-sdk` `export-key.ts`；四端 `exportKey` 内存 / Keystore 槽                                                                                                                                              |
| native RSA   | crypto-sdk `RsaProvider`（WebCrypto 优先）+ `@walnut/crypto-sdk/rsa-purejs`（`node-rsa@2.1.0` 纯 JS 兜底，失败不降级）；miniapp / mobile 均有设备 RSA                                                                                              | `packages/platform-any/sdk/crypto`、`apps/miniapp/src/**/device-rsa*`、`apps/mobile-app/src/crypto/**`                                                                                                               |
| 四端签名     | **四端统一 browser-style**：`X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`；native 登录后设备 RSA + PoP + `/aes-key` + 双因子 HKDF；旧 native `signKey` 退役（40112）；`/sign/miniapp/key` 恒 40122                                                | `sign.guard.ts`、`sign.controller.ts`、`sign-four-end-coverage.md`                                                                                                                                                   |
| R2 PoP       | `POST /security/sign/challenge` → `/initial`：首次登记与 `force` 覆盖都要新私钥 PoP；challenge 120s / `GETDEL` 一次性；`/system/device/initial` 对 header 复用者不再签签名 cookie                                                                  | `sign-pop.ts`、`sign.service.ts`、`device.controller.ts`                                                                                                                                                             |
| R1b realm    | 不复制 controller：`/shared/ali/sts`、`/shared/area/*` → `RequireRealm(admin, app)`；`/auth/keys` 改独立权限 `app:shared:vendor:keys`（`40105`，原角色门 `40106` 退役）；app realm 默认不授；seed 加 4 个隐藏可授予菜单                            | `realm-shared-review.md`、`backend/permissions/authorization.md`                                                                                                                                                     |
| R4           | 3 个锁屏口令端点 strict 信封：非空非信封 → 40011；缺省 / `null` / `''` 放行；`PATCH /lock` 无 `lockPwdHash` 不挂；admin / desktop 自动加密                                                                                                         | `backend/modules/system-account.md`                                                                                                                                                                                  |
| auth P2 / RT | A7 跨实例 refresh 共享（BroadcastChannel，纯内存、不落盘 AT）；`restore()` 移出 SDK；`SessionEndReason` 统一到 contract；miniapp MFA 需轮换 RT；mobile 失败清态走 SDK；refresh 超时 / abort 15s；signMaterial persist 串行                         | `packages/platform-any/sdk/auth`、`packages/business/request`                                                                                                                                                        |
| storage      | `.bak`（last-known-good）自动恢复 + `.anchor` 单调检测；miniapp 30 天 rotate → reencryptAll → retire；`onHide` 零化；Web rotate / retire / close；`sealRecordSync` / `openRecordSync` 同步记录层；**旧 v0.2.8 APK → 新桥接真实 AVD 升级 E2E PASS** | `packages/platform-any/sdk/storage`、`plans/storage-crypto-sdk-plan.md`                                                                                                                                              |
| error P2     | 40118 native 锁定页；40119 native `StepUpPort` 指引页；40100 三端统一 `business` override；notify 3s 短窗口去重（5 个例外码）                                                                                                                      | [错误码矩阵](../backend/permissions/error-code-matrix.md)、`error-codes.md`                                                                                                                                          |
| 签名方向     | 调研 + 计划 + **ADR 0054（Proposed，仅方案）**：P0 最高 ROI = 一次性高风险 ticket；Sign v2 canonical + raw body hash + 版本双读；80% 简化版 13–20 人日；**未实施**                                                                                 | [计划](../plans/request-signing-hardening-plan.md)、[ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)、[行业调研](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md) |

## 2. `exportKey` 统一为客户端加密根（`48e50c47`）

**用户最终拍板**：所有认证方式的 `exportKey` 都在客户端获得，**服务端不签发 / 不返回 / 不参与**。完整口径见 [Auth 路线图 §2.9](../roadmap/auth.md)。

- **来源**：OPAQUE 复用客户端 `finishOpaqueLogin().exportKey`（64B base64url / 86 字符，账号 + 口令稳定）；OTP / Google / GitHub / Gitee / 微信 / QR exchange / 桌面 device claim 登录成功后由**客户端本地 CSPRNG** 生成 64B（每次登录随机）。
- **服务端零接触**：`AuthSuccessDTO`、各登录 controller、SSE、`generateAuthTokens` 均无该字段；OpenAPI / `@walnut/api-types` 中 `exportKey|sessionDataKey|sessionExportKey` 为 0；不落库、不写日志、不参与签名。旧 `sessionDataKey` / `sessionExportKey` 与 `deriveOpaque*` / `deriveStorageKek` 已撤掉，**不存在 OPAQUE 专用 vault / 未来 E2E 路线**。
- **四端统一状态**：admin `app-security` 内存态；miniapp 内存 `getExportKey()`；mobile Keystore 独立槽 `EXPORT_KEY`。refresh / rotate / MFA **保留**，登出 / 清会话清空；不写 localStorage / sessionStorage / cookie / 日志。`sessionKey`（签名根）语义不变，refresh 仍不重发。
- **通用 helper**（`@walnut/sign-sdk`，无 OPAQUE 特化）：`generateExportKey()`（CSPRNG，可注入随机源；不回落 `Math.random`，不可用 fail-closed）、`isExportKey()`、`deriveExportKeySubkey(exportKey, { purpose, sessionId?, realm?, userId?, deviceId? })`（HKDF-SHA256，32B base64url）。OPAQUE 与本地随机根共用同一 helper / 同一公式。
- **未做**：业务端消费 `exportKey` / 子密钥做会话内加密；本地持久 vault 的消费与接管。高价值 vault 若需要用户秘密，统一采用 **app 级解锁**（本地 PIN / 生物识别门禁，冷启动或超时后解锁一次）或设备根，**不按登录方式分叉**（OPAQUE 跨登录稳定、其他登录本地随机只是来源差异）；当前未接。

## 3. native RSA 与四端 browser-only 签名

### 3.1 依赖底座：`RsaProvider` + 纯 JS fallback（`f5f0fd1d`）

- `@walnut/crypto-sdk` 主入口新增 `createRsaProvider({ prefer?, crypto?, fallback? })` / `detectWebCryptoRsa` 与 `RsaProvider` 类型族（keygen / PEM / OAEP / PSS）；**WebCrypto 优先**，运行期操作失败返回 typed error，**不降级**；无 fallback 时 `unsupported`。
- `@walnut/crypto-sdk/rsa-purejs`（`node-rsa@2.1.0`，MIT，精确钉版）是唯一 import `node-rsa` 的源文件；主入口 / 主 IIFE 不加载、不内联。显式算法：RSA-OAEP-SHA256、PEM 仅 SPKI / PKCS#8、2048 / e=65537、预卡 190B 明文 / 256B 密文、PSS 仅 pure-js（salt 32）。
- 包读数：crypto-sdk **7 files / 91 tests**；admin dist 不出现 node-rsa / pure-js（+68 B）。小程序的 RNG 必须来自 `wx.getRandomValues` 预取池（256 KiB；keygen 约需 50–65 KiB）；不足 fail-closed，绝不 `Math.random`。
- 详见 [crypto README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/crypto/README.md) 与 `rsa-provider-impl.md`（gitignored）。

### 3.2 服务端：四端同一 browser-style 通道（`674037e5`）

- `/security/sign/challenge|initial|aes-key` 与 `/security/rsa/public-key` **四端开放**；sign 三端点 `@Public({ auth: 'optional' })` + `@RequireClientType` 四端。
- **登录前** native 无 `aesKey` / `sessionKey`：登录 / refresh / OTP / OPAQUE / 忘记口令等 `@NativePreAuth` 继续免签。**登录后** native 必须带有效 AT + `x-device-id`（与服务端会话键绑定；匿名 / 错配拒绝，不回落 cookie）；admin / desktop 仍匿名 PoP + 签名 `DEVICE_ID` cookie。
- `SignGuard` 四端同一浏览器分支：`X-Sign` 裸 64 hex + `X-Timestamp` + `X-Nonce`；native 的 raw UA 固定 `MINIAPP_SIGN_UA='walnut-miniapp'`、跳过 signTicket、无 cookie；已登录双因子 `HKDF-SHA256(SHA256(base64(sessionKey)), aesKey, hkdfInfo)` 与 admin 同一实现。
- **旧 native signKey 彻底拒绝**：`X-Sign: v1.<kid>.<hmac>` / `X-Sign-Key-Id` / `X-Sign-Mode`、跳过握手的 native 请求 → 40112（不解析、不回落、不消费 nonce）；`/security/sign/miniapp/key` 保留路由但恒 40122；`CLIENT_CAPABILITIES` 四端 `sign:'browser'`。`@NativePreAuth` 保留但判据改为「原生载体」。
- 未做：旧 APK / 旧小程序强制升级窗口；native 字段加密 v1 未打标使用；加密响应端点消费仍主要是 Web / Desktop。

### 3.3 miniapp（`544fd985` + `24cca678`）

- 设备 RSA：纯 JS `node-rsa`（静态注入 `@walnut/crypto-sdk/rsa-purejs`），PKCS#8 用 storage-sdk v2 AES-256-GCM + AAD 包裹（`WALNUT_MINI_DEVICE_RSA_KEY`）；30 天 TTL、损坏 / 过期重建、登出不清；`onHide` 丢内存引用。**同沙箱包裹是 best-effort，不是 OS Keystore**。
- 登录后 `challenge {force:true}` → 私钥 OAEP 解 nonce → `initial` → `/aes-key` 解 v1 响应信封（RSA 60B blob + 纯 JS AES-GCM）→ 内存 `aesKey`；每请求浏览器式签名（纯 JS HKDF / HMAC）。
- `sessionKey` 随 `ACCESS` 记录整体加密落盘（冷启动恢复；登出 / 清态删除）；`exportKey` 独立内存态；旧 `signKey` 存储 / 签发 / 自愈 / 回滚拦截器移除。
- 构建：`--minify` 后主包 **1357.7 / 2048 KB**（未 minify 会超限约 91 KB）；单测 **66 files / 665 tests**；`test:runtime` 4/7 files / 15/25（MCPCore 缺 `wx.getRandomValues` + 旧 mock；非门禁）。
- **未做**：真实微信开发者工具 / 真机 / 真实后端全链 E2E；字段加密 v1 通用 transform 未接（仅 `/aes-key` 信封）。

### 3.4 mobile-app（`52d2c34f`）

- AVD Android 15 WebView 实测：`https://localhost` 与 `http://localhost` 均为 secureContext + `crypto.subtle` 可用；RSA-2048 keygen 90 ms；WebView 生成的 RSA 私钥可解 Node `publicEncrypt` 封的 challenge；AES-GCM / HKDF / HMAC 与 Node 向量一致。证据为 AVD 探针 JSON / 截图（无真实后端登录全链）。
- WebCrypto 优先 + 纯 JS fallback（动态 chunk）；设备 RSA PKCS#8 存 Keystore AES 包裹槽 `WALNUT_MOBILE_APP_DEVICE_RSA_KEY`（M1，规范 AAD；**API 35+ 真 Keystore RSA 未做**）；登录后握手 / 浏览器式签名；旧 `signKey` 退役（常量 / 槽保留只作升级兼容，不再读写）。`exportKey` 在 Keystore 独立槽。
- 单测 **44 files / 447 tests**；`MOBILE_UNSIGNED_PATHS` 去掉 signKey 端点、加入 sign 握手端点。
- **未做**：真机 / 真实后端全链；字段加密 v1 请求 / 响应 transform；pure-js fallback 在 AVD 实际运行（WebCrypto 可用未走）。

### 3.5 R2 PoP（`8a158302` / `2400137d`）

- 修复前：任何知道 `deviceId` 的匿名方可用自己的公钥 `force` 覆盖 `SECURITY:RSA:PUB_KEY:<deviceId>`，再取走被攻击者公钥包裹的 `aesKey`（High：设备签名通道被匿名接管，不是直接账号接管）；`/system/device/initial` 对 header 复用者还会签签名 cookie（放大器）。
- 现在：`POST /security/sign/challenge` 用提交的公钥 RSA-OAEP-SHA256 加密随机 nonce；记录绑定 `deviceId + 公钥指纹 + force`，**TTL 120s、`GETDEL` 一次性**；`initial` 首次登记与 force 覆盖都必须回传 `challengeId + nonce`；缺 / 错 / 过期 / 重放 / 绑定不符 → 40099（不新增错误码）；同钥 force 幂等；覆盖成功清旧 `aesKey` + sign ticket；`/system/device/initial` 的 `reuseExistingRow` 不再签 cookie。
- **残留（R2-B）**：能拿到设备签名 cookie 的一方仍可用自己的 keypair 完成 PoP 并 force 覆盖（需旧公钥 proof / 设备绑定凭据，未做）；`x-client-type` 仍是自报；硬边界要看 v2 / 设备证明（见 §8）。

## 4. R1b / realm 复用与 R4 严格信封

### 4.1 同一 controller 跨 realm（`2709b306`）

- 用户**否决**「把 shared 端点收窄成 admin-only / 按端拆 controller」：shared 是公用模块，后续端复用同一 controller / 同一路由。
- `/shared/ali/sts`、`/shared/area/children|feedback` → `@RequireRealm(admin, app)` + 既有权限点；`/auth/keys` 去掉 admin realm + `@HasRole(root, developer)` 角色门 → `@RequireRealm(admin, app)` + **独立权限 `app:shared:vendor:keys`**。均不挂 `@RequireClientType`。
- **默认拒绝**：seed 给 app realm 增 4 个 `is_show=false` 的同权限 `element` 菜单（可授予路径），**不给任何 app 角色默认授权** → app 默认 `40105`；admin 的 root / developer 仍 20000，admin / visitor 拒绝（`/auth/keys` 的拒绝码由 `40106` 变为 `40105`）。
- 修掉 visitor 自动授权 STS 仅 `admin` realm 的放大隐患；app realm 的 `visitor` 不再自动获得 ALI STS。
- **既有库**：需重播 `db:seed:pg`（或迁移）才能拿到新菜单 / developer 授权；本轮**未加 migration**。app realm 是否显式授予 STS / keys（以及 Ali STS app 权限范围 F-12）**待产品拍板**。
- native RSA / 加密响应已就绪但**未做 native HTTP E2E**：native 调加密响应端点仍会因无设备扫码外能力 / 未接字段加密而受限；shared 端点对 app 的开放仍以显式授权 + 后续评估为准。详见 `realm-shared-review.md`（gitignored）与 [授权文档](../backend/permissions/authorization.md)。

### 4.2 R4：锁屏口令 strict 信封（`34c4890a`）

- `@WalnutAdminDecoratorDecryptRequest(fields, { strict: true })`：声明字段**非空且非信封 → 40011**；缺省 / `null` / `''` 放行；先整体校验再解密。Postman dev 例外保留（非安全边界）。
- 实际带 `lockPwdHash` 解密切的 3 个端点：`PATCH /system/user/lock/preference`、`PATCH /system/user/lock/unlock`、`PUT /system/user/device/unlock/:deviceId`；`PATCH /system/user/lock`（触发锁屏）body 只有 `lockRoute`，未挂。
- 三端点只有 admin / desktop 调用；miniapp 无锁屏；mobile 本地指纹锁不调服务端 lock 端点。详见 [系统账号文档](../backend/modules/system-account.md)。

## 5. auth P2 / refresh token 多端机制（`fef8ed6f` … `631a2767`）

- **A7 跨实例 refresh 去重**：auth-sdk 新增可选 `RefreshSharePort`；admin 用同源 `BroadcastChannel`（**纯内存**，不落盘 AT），锁内校验同 `sid` / `userId` / `ct` / AT 可用后采用共享会话，不二次 `issueRefresh`；共享会话不同 sid 不采用；无 BC 退化为锁串行。
- **`restore()` 移出 SDK**：删除 `AuthClient.restore` 等；三端恢复走各自端内流程；miniapp 冷启动改为「读回记录 + 40101 → refresh」。
- **`SessionEndReason` 唯一真源**迁到 `@walnut/contract`（pure type）；request / auth-sdk 均 type-only import + re-export，不再手抄超集。
- **miniapp MFA 轮换**要求 `requireRefreshToken: true`；**mobile** 的 OTP / OPAQUE / MFA 失败清态改走 SDK `clearSession`（version / step-up / signMaterial / 事件一致）。
- **refresh timeout / abort**：`timeoutMs` / `signal`；三端 wrapper 默认 15s（`DEFAULT_REFRESH_TIMEOUT_MS`），超时释放 SDK 单飞 / 锁。
- **signMaterial** persist 串行 + 作废后条件 clear；clear 失败 best-effort 不阻断清态 / 登录。
- **集成测试**：真实 `node:http` + 真实 request / auth-sdk 三端 28 条（并发 / 40101 / 40102 / 40109 / 40122 / 5xx 等）。**未做**：真实 Nest / 真实浏览器多标签 / 真机 E2E。
- 单测：auth-sdk **8 files / 77 tests**；request **10 files / 196 tests**；admin **56 files / 494**；miniapp **66 / 665**；mobile **44 / 447**。

## 6. storage 加固与旧 APK 升级 E2E

- **`.bak` = last-known-good 自动恢复**：主文件坏 / 空 / 截断 / 回滚 → 校验 `.bak`、与 `.anchor` 比 → 回写并记 `lastRecovery`；主好备坏以主为准；过期备份 / 主备都坏 / 锚点坏 fail-closed。**`.bak` 不加密、是可用性备份**（不防同沙箱）。
- **`.anchor` 单调检测**（`revision` / `nextGeneration` / `currentKid`，不含 key）：防损坏 / 误回滚 / 旧 `.bak` 复活；**不是同沙箱攻击者的 anti-rollback 安全边界**（真实回滚仍靠 RT reuse detection / AT 短 TTL）。
- **轮换接线**：miniapp 30 天 rotate → reencryptAll（凭据 3 键）→ 全部成功才 retire；Web `rotate({ retireOldKeys: true })` / `retireOldKeys()` / `rotateStorageVault()` / `closeStorageVault()`；**未接 admin UI**；**mobile 原生 alias 轮换未做**。
- **零化 best-effort**：SDK `clearMemory` / `retire` 对 raw key 就地清零；miniapp `onHide` 关内存 vault（下次 `prepare` 重载）；Web `close()` 丢 CryptoKey 引用；不宣称 JS 字符串 / GC 可清零。
- **`sealRecordSync` / `openRecordSync`**：storage-sdk 同步记录层 + 可注入 `SyncRecordCipher`；miniapp 注入纯 JS AES-GCM，v2 编码 / AAD / 严格解析 / 大小 / exp 留在 SDK；mobile 仅复用 AAD（Keystore key 不可导出，不能复用 raw-key 层）。
- **旧 v0.2.8 APK → 新桥接真实 AVD 升级 E2E PASS**：旧 AAD 记录保留 → `adb install -r` → 自动迁 v2 AAD、不再 reset、会话 / RT 保留；升级后复用旧 RT 需**重验一次 TOTP**（不是重新登录）；刷新后冷启仍恢复；只有显式 `clear()` 才清空；旧 APK 自身有 logcat 泄密缺陷（旧缺陷，非新端）；**CAP 未覆盖**（clone fixture）；**未在最终 HEAD 重打 APK 重跑**（`36b808c1` → `ac9ff7a8` 的 storage 桥路径无 diff）。
- 单测：storage-sdk **4 files / 52**；client **22 files / 130**；admin **56 / 494**。
- **storage 未做**：mobile kid 轮换 / 原生 alias / anti-rollback；旧数据兼容窗口（旧 `.bak` 语义回退一代的已知边界）；admin 轮换入口 UI。

## 7. error P2（`ac9ff7a8` 等）

- **40118 账号锁定**：canonical 仍 `accountLocked` / `notify:never`；miniapp / mobile 接 `onAccountLocked` → 独立锁定页（`pages/account-locked` / `views/account-locked`），显示服务端 msg + 固定说明；唯一主操作清态回登录；**不自动重试 / 不静默成功**；并发去抖只跳一次。
- **40119 step-up**：miniapp / mobile 接 `StepUpPort` → 指引页（展示 `level` / `operationType` / `availableMethods`），用户确认后 runtime 用每请求 1 次预算重放 1 次；取消 / 返回 / 卸载不重放；`meta` 非法不弹页。**不采集验证码、不调 `/security/sensitive/verify`**（凭据采集仍归 Web 管理面）；与 40115 / 40120 不共用流程。
- **40100 三端对齐**：`MINIAPP_CODE_OVERRIDES` 补 `40100 → business`，三端有效策略 `class/action/kind=business`、`notify=auto`（Web toast；native inline）；canonical 仍 `terminal` / `never`（无生产抛出点）。
- **notify 短窗口去重**：`notify-dedupe.ts`，默认 3000ms、键 = `METHOD + path + code`，同文案窗口内只提示一次；文案变化 / 窗口过期放行；**例外（永不去重）**：40122、40118、40119、40114、40115；只作用于最终失败 notify；**单 runtime 内存级**，不跨标签 / 跨端。
- 文档已把 `error-code-matrix.md` / `error-codes.md` 的 40118 / 40119 / 40100 / notify 状态与 realm 的 40105 / `app:shared:vendor:keys` / 40122 `realm_not_allowed` 合并（见 [错误码矩阵](../backend/permissions/error-code-matrix.md)、[错误码目录](../backend/permissions/error-codes.md)）。
- **未做**：native 40119 凭据采集；notify 跨标签共享；真实 E2E；admin 40111 / 42900 legacy override 仍保留。

## 8. 签名调研 / 计划 / ADR 0054（方向，未实施）

用户新请求「签名体系还能优化什么 / 复杂路线 / 80% 简化版」已落实为：
[请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md)、[ADR 0054（Proposed）](../adr/0054-request-signing-hardening-v2-and-device-proof.md)、[请求签名与反爬行业调研](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)（另见 [安全文档](../backend/modules/security.md) / [request-security](../backend/permissions/request-security.md) 的未实施章节）。

**P0 优先级（最高 ROI 在前）**：

1. **一次性高风险操作 ticket**：替代当前敏感操作 15 分钟设备级授权重放；服务端 30–60s、`GETDEL` 一次性，绑定 `userId/sid/deviceId/kid/action/method/path/resourceHash/bodyHash`，签发以 CAP / step-up 为前提；高敏失败走 40119 重新 step-up（不自动重放）。
2. **Sign v2 canonical + 版本双读**：raw body SHA-256 + content-type，去掉 UA；`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；修 `P2-5`（body 扁平化碰撞），不静默改 v1。
3. **HKDF purpose + epoch / kid**：`kReq` / `kResp` 分域，缩小密钥生命周期；nonce 独立命名空间；时间窗 past 120s / future 60s。
4. **成功 JSON 响应签名**、**端点保护清单 / 影子验证 / 40112 遥测**；再评估路由风险分层、`Passkey` step-up。

**范围 / 估算 / 不做**：P0 13–20 人日（1–2 人 2–3 周；更小起步 A+B+C+E 约 9–14 人日，但不建议跳过 ticket）；P1 10–18 人日（R2-B 旧钥 proof、device key 绑定、native 四端 v2、WebAuthn 等）；P2 15–30+ 人日（设备证明 Play Integrity / App Attest、第三方 WAF 采购 / 合规）。**不建议** WASM / native signer / 1:1 白盒 / VM / 指纹身份；混淆只增逆向成本、不是安全边界。P2 第三方 WAF 公开价：DataDome Essentials $3,830/月、Advanced $8,670/月（2026-12-19 抓取，仅量级）。
TikTok 调研：`spleenish/tiktok-api` 不是当前可用签名库（旧快照 + 付费 `tikapi.dev`；无 license / release / 测试）；活跃参照是 `Evil0ctal/Douyin_TikTok_Download_API`、`carcabot/tiktok-signature`、`hanzheng1954/douyin-abogus-analysis`；TikTok / Douyin 是「设备 / 环境 / 请求 / risk / ticket / 版本」多层链路。大厂调研：`h5st` 属**京东**不是淘宝；大厂 = 短周期票据 + 一次一证 + 全链路一致性 + 风险分层 + 版本化；**设备证明只做风险信号 / 高敏 step-up**。

**当前未实施**：v2、ticket、响应签名、epoch 分域、旧钥 proof、设备证明、WAF 均**未落代码**；`ADR 0054` 保持 `Proposed`，等用户按计划 §7 拍板；`Plan §7` 共 12 项拍板点（范围 / ticket 覆盖 / 时间窗 / 响应签 / 预算 / 灰度 owner 等）。

## 9. 最终读数（HEAD `fa6d86a3`，本地 main，未 push）

- **门禁**：`pnpm prepush` **40/40（202.9s）**（含 lint / types / test / openapi / audit / boundaries / docs 四闸等）；`pnpm test` **40/40**；`openapi:check` 通过；`auth:manifest` 已刷新；`format:check`、`lint`、`types:check`、`build` 随 prepush 通过。
- **单测（`main6-test2.log`）**：server **363 files（3 skipped）/ 3659 passed、6 skipped**；admin **56 files / 494**；miniapp **66 / 665**；mobile **44 / 447**；contract **8 / 156**；sign-sdk **7 / 78**；crypto-sdk **7 / 91**；storage-sdk **4 / 52**；client **22 / 130**；request **10 / 196**；auth-sdk **8 / 77**；desktop 15 / 218；e2e 20 / 296；scripts 75 passed | 1 skipped / 1294 passed | 4 skipped。
- **关键合并 / 提交（本地 main）**：exportKey `48e50c47`；native server `674037e5`（merge `ea4ae5dd`）；miniapp `544fd985`（merge `b48971dc`）；mobile `52d2c34f`（merge `efc420a3`）；R2 PoP `8a158302` / `2400137d`；R1b / R4 `34c4890a`（merge `895669e6`）；realm shared `2709b306`（merge `7afa875d`）；crypto `RsaProvider` `f5f0fd1d`（merge `7e5b1988`）；auth P2 `fef8ed6f`…`631a2767`；error P2 `ac9ff7a8` 等；sign plan docs `716e4c61` / `38bbbd92`（merge `fa6d86a3`）。
- 证据入口（gitignored）：`export-key-unified.md`、`native-server-browser.md`、`native-miniapp-rsa.md`、`native-mobile-rsa.md`、`r2-sign-initial.md`、`r1b-r4.md`、`realm-shared-review.md`、`auth-p2-refresh.md`、`storage-hardening.md`、`storage-upgrade-e2e.md`、`error-p2.md`、`rsa-provider-impl.md`、`research-purejs-rsa.md`、`research-e2e-apps.md`、`research-tiktok-signing.md`、`research-bigtech-signing.md`、`signing-plan.md`、`final-round6-summary.md`。

## 10. 未做 / 风险 / 待拍板（不要写成已完成）

- **真实端 / 真机**：miniapp 真实 DevTools + 真机 + 真后端；mobile 真实后端全链；真实 Nest / 真实浏览器多标签 refresh E2E；真实多标签 RSA 新装 E2E；旧 APK 在新 HEAD 重打重跑；native HTTP E2E。
- **安全残余**：R2-B 旧钥 proof / 设备绑定；`x-client-type` 自报；native 40119 不采集凭据；notify 不跨标签；部分 agent 报告指出 native RSA 同沙箱 best-effort（miniapp）；API35+ 真 Keystore RSA 未做；mobile kid 轮换 / anti-rollback 未做。
- **产品 / 授权待拍**：app realm 是否显式授予 STS / keys（默认不授）；Ali STS app 权限范围 F-12；`exportKey` 业务消费与本地 vault 的统一 app 级解锁；`sign v2` 计划 §7 的 12 项拍板；旧端强制升级窗口。
- **其它**：admin 40111 / 42900 legacy override；旧 admin / miniapp 拦截器退役与 legacy A/B；miniapp 录屏；日志 L1+；真实部署 / 商店 / 外部安全审计。

## 11. 相关文档

- [请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md) ｜ [ADR 0054（Proposed）](../adr/0054-request-signing-hardening-v2-and-device-proof.md) ｜ [行业调研](../industry-research/request-signing-and-anti-abuse-research-2026-12-19.md)
- [Auth 路线图 §2.9（exportKey 最终口径）](../roadmap/auth.md) ｜ [四端签名与加密覆盖矩阵](../shared/sign-four-end-coverage.md) ｜ [backend/permissions/request-security](../backend/permissions/request-security.md)
- [四端错误码决策矩阵](../backend/permissions/error-code-matrix.md) ｜ [认证与权限错误码目录](../backend/permissions/error-codes.md) ｜ [请求签名与安全](../backend/modules/security.md)
- [授权文档](../backend/permissions/authorization.md) ｜ [系统账号（R4）](../backend/modules/system-account.md) ｜ [共享模块](../backend/modules/app-shared.md)
- [ADR 0051](../adr/0051-client-sdk-auth-and-logging-boundaries.md) ｜ [ADR 0052](../adr/0052-client-business-request-layer-and-business-group.md) ｜ [ADR 0053](../adr/0053-client-sdk-four-packages-and-session-key-policies.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)
- [认证台账 §15](../plans/auth-module-audit-2026-12-15-ledger.md) ｜ [收口计划 §13](../plans/auth-permission-audit-final-closure-plan.md) ｜ [存储 / 加密 SDK 计划](../plans/storage-crypto-sdk-plan.md) ｜ [架构待办](./architecture-todo.md) ｜ [架构地图](./architecture.md)
