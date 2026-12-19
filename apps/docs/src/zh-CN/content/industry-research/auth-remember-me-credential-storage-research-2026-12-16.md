# 客户端「记住我」与口令留存行业调研评估（2026-12-16）

> **状态**：调研 / 评估快照（as-of 2026-12-16，不随代码维护；与当前代码冲突时以代码、ADR 与实施计划为准）；**所有者 2026-12-16 决定见 §5.4 与决策记录 O-10**。
>
> **方法**：Walnut 仓库代码、测试、ADR 与文档对账 + 公开官方资料检索（OWASP、NIST、W3C / FIDO、IETF RFC、Electron / Chromium、Android / Apple、Capacitor、微信官方文档、Microsoft Entra 等）；检索与核对日期为 2026-12-16。外部能力按「官方文档可核对」为准；浏览器版本、平台支持等易变事实只代表检索时点，不展开为承诺。
>
> **边界**：只读调研，不改应用代码、不改文档侧边栏与索引、不 commit。本文是决策输入与建议，不是实施计划、ADR 或第二套设计真源；文中的「推荐」不是最终决定；所有者 2026-12-16 对「记住我」的决定见 §5.4 与决策记录 O-10（保留既有加密保存口令、接受残余风险），不改变本文的调研结论与推荐记录；其余待决问题集中在 §5.3。
>
> **定位**：回答「用户期待登录页记住密码，现代是否有成熟的客户端口令保存方案」；拆清「记住我」的多种语义，评估当前 admin 本地加密口令的真实安全边界，对照浏览器密码管理器、持久会话、passkey、设备绑定凭据与 OPAQUE 的能力，给出 Walnut 的分层建议与所有者的选项。
>
> **读者**：仓库所有者、Auth / 安全 / 客户端架构负责人、后续排期与评审 Agent。
>
> **前情与避免重复**：Token / RT 轮换、设备绑定与撤销矩阵以 [Token 与会话](../backend/permissions/token-session.md) 为准；OPAQUE / OTP / 账号域入口以 [登录与账号域](../backend/permissions/login-account.md) 与 [认证全链](../backend/modules/auth.md) 为准；WebAuthn / TOTP 的 MFA 边界见 [MFA](../backend/permissions/mfa.md)；CAP / Sign / Device 义务见 [设备与请求安全](../backend/permissions/request-security.md)。「记住我」原先在 [ADR 0043](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md) 与 [realm 能力统一计划](../plans/auth-realm-capability-unification-plan.md) §9 Q11 中列为**调研中、不定案**；2026-12-16 所有者决定（[决策记录](../plans/auth-module-audit-2026-12-15-decisions.md) O-10，见本文 §5.4）改为保留既有加密保存口令、所有用户一致并接受残余风险。本文不重开这些已定架构，只补客户端口令留存这一专题。OPAQUE / passkey / 会话基础的行业对比已见 [Auth 权限模块架构与加固行业调研（2026-12-15）](./auth-module-architecture-research-2026-12-15.md)。

## 0. 结论先行

1. **「记住我」在成熟产品里通常不等于「保存密码」。** 它更多是「保持登录 / 设备信任」（持久会话、长寿命刷新凭据、KMSI 持久 cookie），或者只是「记住账号名」；保存密码通常交给浏览器 / 操作系统密码管理器，或者进一步用 passkey 替代。把密码本身加密放进应用存储，是现代产品里越来越少见的遗留做法。
2. **不存在「Web 应用在本地加密保存密码，同时还能防住同源 XSS 与本地攻击者」的成熟方案。** 应用层 AES-GCM 能避免 localStorage 里出现明文、防止只拿到密文的泄露，但密钥与密文同处一个 origin，同源脚本可以直接取密钥 / 调用解密；非可导出（non-extractable）`CryptoKey` 只禁止 `exportKey` / `wrapKey`，**不禁止脚本调用 `decrypt` 拿到明文**。
3. **本仓现状属于高风险组合，建议优先下线「保存密码」而不是继续加固它。** 当前 admin 的「记住我」默认勾选、无限期保存 `userName + password`、登出与改密都不清理、在登录页挂载时自动回填；密钥是 **extractable** 的 AES-256-GCM `CryptoKey`，存在同源 IndexedDB，并与 RSA 私钥等共用同一个 origin 级主密钥。它没有实现「保持登录」，实际实现的是「下次帮你把密码填好」。
4. **浏览器 / OS 密码管理器是当前最成熟的「记住密码」替代。** 用户已经把密码交给浏览器或系统保管；应用只需使用标准 `autocomplete="username"` / `current-password`，不要阻止自动填充。代价是：密码一旦被填入 DOM，页面脚本仍可读取，所以密码管理器主要降低应用留存、密码复用和共享设备暴露面，不能单独防 XSS。
5. **「保持登录」应作为独立能力，用服务端可控的持久会话实现，不存密码。** 本仓已有 HttpOnly `RT_JTI` cookie、RT 轮换 / 重用检测、设备绑定与绝对会话上限，但 admin 的 `sessionKey` 只在 `sessionStorage`，关掉标签页 / 浏览器后无法恢复，所以当前「记住我」与「保持登录」是脱节的。补「保持登录」比保存密码更符合用户对「下次不用再登录」的期待，也可被服务端按会话撤销。
6. **Passkey / WebAuthn 是密码less与抗钓鱼方向，但应作为可选升级，不应立即硬切。** 本仓已有平台认证器的 WebAuthn MFA 基础，但当前流程是第二因子验证（服务端下发 `allowCredentials`），不是可发现凭据的 passkey 登录。要支持「用通行密钥登录」，需要发现凭据、用户句柄、条件 UI（conditional mediation）、账号恢复与管理员重置策略；同步 passkey 与设备绑定 passkey 的合规边界也不同。
7. **OPAQUE 不改变「客户端保存密码」的风险结论。** OPAQUE 解决的是服务端不见明文、服务端泄露后不能做预计算 / 快速离线字典、协议级前向保密与服务端冒充检测；客户端仍必须拿到明文口令才能完成 OPAQUE 登录。被偷走的明文口令仍可重新发起一次 OPAQUE 登录；OPAQUE 也不抗钓鱼、不抗客户端 XSS。RFC 9807 §10.13 的 `randomized_password` 备份是协议层可研究的替代凭据，但当前 JS 库未暴露，仍属于「本服务的可重放凭据」，不是近期落地项。
8. **推荐默认（详见 §5）**：把「记住我」拆为「记住账号」（仅用户名，低风险）与「保持登录」（独立、默认关闭、后续用持久会话 + 设备绑定 + 服务端撤销实现）；**Web 端不再保存密码**，由浏览器密码管理器负责填充；passkey 作为后续可选登录 / 二次验证升级；admin 与未来普通用户都不扩展应用内保存密码。若所有者坚持保存密码，只能视为**风险接受**，按 §5.2 的约束做最强实践，并明确它仍不防同源 XSS / 本地解锁用户。

## 1. 「记住我」在现代产品中的含义

同一个「记住我」勾选框，在用户心智里可能指三件不同的事：

1. **记住账号**：下次打开登录页时预填用户名，密码仍需输入。
2. **保持登录 / 信任此设备**：下次打开直接进入已登录状态，通常由持久 cookie / 长寿命刷新令牌支撑；并不保存密码。
3. **记住密码 / 自动填充**：下次打开时密码已经被填好，这可以是浏览器密码管理器的行为，也可以是应用自己保存了密码（本仓当前做法）。

现代产品越来越倾向于把 1 与 2 明确命名，把 3 交给浏览器 / OS 密码管理器或 passkey，而不是在应用存储里保存可逆口令。

| 机制                   | 用户感知                   | 实际保存 / 凭据                                        | 典型实现与来源                                                       | 关键边界                                                              |
| ---------------------- | -------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 记住账号               | 用户名已填好               | 仅账号标识（非凭据）                                   | 表单 `autocomplete="username"`；本仓 miniapp 已只存用户名            | 泄露只暴露账号标识；共享设备上仍有隐私问题                            |
| 保持登录 / 设备信任    | 下次不用登录               | 持久会话 cookie、刷新凭据或设备绑定证明                | Microsoft Entra KMSI 持久认证 cookie；NIST 800-63B-4 §5.1；DBSC      | 不是「记住密码」；应可由服务端撤销、受绝对 / 空闲超时约束             |
| 浏览器 / OS 密码管理器 | 浏览器帮我填密码           | 密码在浏览器或系统密钥库                               | Chrome 密码管理器；Apple 密码 / iCloud Keychain；标准 `autocomplete` | 凭证不在应用 origin 存储；但填入后页面 JS 可读                        |
| 应用内保存密码         | 应用帮我填 / 自动登录      | 明文或可逆加密的口令                                   | 本仓当前 admin「记住我」；部分旧式客户端                             | OWASP 明确不建议；同源 XSS / 本地用户 / 共享设备可直接获取            |
| Passkey / WebAuthn     | 指纹 / 面容 / 安全密钥登录 | 认证器中的私钥 + 服务端公钥；无共享密码                | W3C WebAuthn L3（2026-08-25 Rec）；FIDO Alliance                     | 抗钓鱼；同步与设备绑定有别；找回与跨平台迁移需设计                    |
| OAuth / OIDC 刷新会话  | 通过 IdP 保持登录          | 授权服务器签发的 RT / 会话，浏览器侧通常走 cookie      | RFC 9700；RFC 10017（BCP 212）                                       | 浏览器 SPA 最弱；优先 BFF + HttpOnly cookie；轮换不能单独防持久化窃取 |
| 设备绑定会话凭据       | 本机自动恢复登录           | 由本机 TPM / Secure Enclave / OS 密钥保护的私钥 + 证明 | W3C DBSC（2025-08-21 FPWD）；Chrome 已在 Windows 推动                | 防 cookie 被复制到别的设备；不防本机实时恶意软件 / 注册时被控         |

### 1.1 标准与官方指引的共同点

| 来源                                                                                                                                                                                                                                                                  | 与「记住我 / 本地口令」直接相关的口径                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [OWASP WSTG-ATHN-05](https://wstg.owasp.org/v4.2/4-Web_Application_Security_Testing/04-Authentication_Testing/05-Testing_for_Vulnerable_Remember_Password/)                                                                                                           | 凭证**不应以任何形式**存储在客户端应用中，应由服务端生成的令牌替代；「编码或加密后仍可被取回」也算问题；还要检查令牌过期、自动注入 / 点击劫持 / CSRF 风险                                                                                                                                                                                                                           |
| [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)                                                                                                                                            | 不要把认证令牌、session id、JWT、refresh token 或任何凭据放进 `localStorage` / `sessionStorage`（一次 XSS 全泄露）；会话 cookie 用 `HttpOnly` + `Secure` + `SameSite`（Lax / Strict）；超时与登出必须在服务端失效；持久 cookie 只在确实需要跨浏览器会话时使用                                                                                                                       |
| [OWASP HTML5 Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html) 与 [WSTG Browser Storage](https://wstg.owasp.org/latest/15-Client-side/11-Browser_Storage/)                                                        | 不要假设 IndexedDB 提供机密性；一次 XSS 可以读写 IndexedDB / localStorage；不要在其中存 token、凭据或其他秘密；会特别检查 `CryptoKey` 是否错误地设为 `extractable: true`                                                                                                                                                                                                            |
| [NIST SP 800-63B-4 §5](https://pages.nist.gov/800-63-4/sp800-63b/session/)（2025）                                                                                                                                                                                    | 会话秘密应至少 64 bit、由 CSPRNG 生成、登出时擦除 / 失效；作为 bearer 的会话秘密**SHOULD NOT** 跨应用重启 / 设备重启持久化；cookie 与类似「remember my browser」功能 **SHALL NOT** 替代认证（仅 AAL2 在空闲超时后、总时长前的再认证例外）；使用持有证明（如 DBSC）的会话秘密 MAY 持久化，但仍须执行会话时限。AAL2 总时长建议 ≤ 24h、空闲 ≤ 1h；AAL3 更强。可同步认证器不得用于 AAL3 |
| [W3C WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/) / [FIDO Alliance Passkeys](https://fidoalliance.org/passkeys/)                                                                                                                                              | WebAuthn 提供范围绑定到 RP / origin 的公钥凭据，是抗钓鱼的认证方式；passkey 是客户端可发现凭据的常用称呼；可同步（synced）或设备绑定（device-bound）；私钥由认证器 / 平台保管，服务端只存公钥                                                                                                                                                                                       |
| [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html) / [RFC 10017](https://www.rfc-editor.org/rfc/rfc10017.html)                                                                                                                                                   | 公共客户端 RT 必须 sender-constrained 或使用轮换；浏览器应用 BCP 优先 BFF（token 留在服务端，浏览器只拿 HttpOnly cookie），浏览器只客户端是最弱形态；轮换 / 短寿命不能单独防持续窃取 token 的恶意脚本                                                                                                                                                                               |
| [RFC 9807 OPAQUE](https://www.rfc-editor.org/info/rfc9807)                                                                                                                                                                                                            | 服务端不见口令、服务端泄露后抗预计算、协议提供前向保密与 KCI 性质；**不**声称防客户端被控、不防在线猜测、不防被偷口令重放，也不定义客户端口令 / 会话令牌的存储                                                                                                                                                                                                                      |
| [MDN `CryptoKey.extractable`](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable) 与 [W3C WebCrypto](https://www.w3.org/TR/webcrypto/)                                                                                                            | `extractable: false` 只阻止 `exportKey` / `wrapKey`；密钥仍可按其 `usages` 用于 `encrypt` / `decrypt`。它不提供硬件隔离、用户手势、origin 外防复制或「脚本不能使用」的承诺                                                                                                                                                                                                          |
| [Electron `safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage) / [Electron Security](https://www.electronjs.org/docs/latest/tutorial/security)                                                                                                     | macOS 走 Keychain、Windows 走 DPAPI、Linux 走 kwallet / gnome-libsecret，缺失时为 `basic_text`（硬编码明文等价，必须检测并 fail-closed）；Windows 只防同机其他用户、不防同一用户空间的其他应用；XSS 在 Electron 中影响更高，需要 contextIsolation、sandbox、IPC sender 校验                                                                                                         |
| [Android Keystore](https://developer.android.com/privacy-and-security/keystore) / [Apple Keychain](https://developer.apple.com/documentation/security/using-the-keychain-to-manage-user-secrets) / [Capacitor Security](https://capacitorjs.com/docs/guides/security) | 原生端敏感 token / 密钥应放 Keychain / Keystore，而不是 `localStorage` / Preferences；Android Keystore 密钥不可导出、可硬件绑定（TEE / StrongBox），但被控 OS 仍可**使用**密钥；Capacitor 文档建议敏感值只放内存或 Keychain / Keystore                                                                                                                                              |
| [微信小程序存储](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/storage.html) / [`wx.setStorage`](https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorage.html)                                                                | 按微信用户 / 小程序隔离，持久化并受清理策略影响；异步 `encrypt: true` 使用 AES128，读写都要声明且上限缩小；没有 OS Keychain，存储不是对抗同沙箱脚本 / hook 的安全边界                                                                                                                                                                                                               |

### 1.2 产品案例

- **Microsoft Entra ID 的「Stay signed in?」** 是 KMSI（Keep me signed in）：回答「是」会设置持久认证 cookie；关闭 KMSI 时发非持久 cookie，最长 24 小时或到浏览器关闭。官方还说明：高风险登录、共享设备等场景不会显示 KMSI 提示，条件访问可覆盖该行为。这是「记住我 = 持久会话 + 风控/共享设备抑制」的典型形态，不是保存密码。见 [Microsoft Learn](https://learn.microsoft.com/en-us/entra/fundamentals/how-to-manage-stay-signed-in-prompt)（页面更新 2026-12-08）。
- **Google 账号** 的「保持登录」同样依赖浏览器 cookie 存活；官方帮助把「总是被退出」归因于 cookie 被清理 / 隐私模式 / 扩展等，并建议公共或共享设备使用隐私窗口。Google 密码管理器把密码 / passkey 作为独立产品存放，支持「端上加密」选项（密钥由用户掌握，丢失后可能无法恢复）。见 [Google 账号帮助 54490](https://support.google.com/accounts/answer/54490) 与 [密码管理器端上加密](https://support.google.com/accounts/answer/11350823)。
- **企业 / 开发者产品** 更常见的组合是：IdP SSO 保持会话 + MFA「记住此设备」（只跳过第二因子，不跳过第一因子）+ 浏览器密码管理器 / passkey；应用不保存可逆密码。
- **「记住密码」在很多消费级 / 旧式客户端里仍然存在**，通常等同于「客户端保存可逆口令并自动填充」。这是产品习惯，不是安全基准；OWASP 与 NIST 的现代口径都不推荐把凭证本身留在客户端，尤其不推荐用「加密后存本地」来替代服务端令牌。

## 2. Walnut 现状对账

### 2.1 当前实现事实

| 主题             | 当前事实                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 证据 / 入口                                                                                                                                                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 登录页勾选       | OPAQUE 登录表单 `rememberMe: true` 默认勾选；文案是「记住我」                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `apps/admin/src/views/auth/src/common/opaque.vue`                                                                                                                                                                                                                                        |
| 回填             | `onMounted` 时若存在 remembered 值，直接把 `userName` 与 `password` 写入表单（无需用户手势）                                                                                                                                                                                                                                                                                                                                                                                                                                     | 同上                                                                                                                                                                                                                                                                                     |
| 保存内容         | OPAQUE 登录成功后，`rememberMe` 为真则 `setRemember({ userName, password })`，否则清空 remembered                                                                                                                                                                                                                                                                                                                                                                                                                                | `apps/admin/src/store/modules/user/user-auth.ts` `AuthWithOpaque`                                                                                                                                                                                                                        |
| 存储形态         | `useAppStorageAsync(AppConstPersistKey.REMEMBER, { userName, password }, { storage: enhancedAesGcmLocalStorage(true) })`；实际 key 为 `WA__REMEMBER`；未配置 `expire`，即无 TTL                                                                                                                                                                                                                                                                                                                                                  | 同上；`packages/platform-web/client/src/persistent/enhance/index.ts` 与 `storage/async.ts`                                                                                                                                                                                               |
| 加密             | AES-256-GCM；密钥 `aes-gcm-master` 存在 IndexedDB `vault/keyStore`；`generateAes256Key()` 以 `extractable = true` 生成；`app-security` 的 RSA 公私钥也使用同一 `enhancedAesGcmLocalStorage(true)` 与同一主密钥                                                                                                                                                                                                                                                                                                                   | `packages/platform-web/client/src/persistent/idb/index.ts`、`packages/platform-web/client/src/persistent/enhance/index.ts`、`packages/platform-web/client/src/browser/crypto/shared.ts`                                                                                                  |
| 生命周期         | 登出 `Signout` 只清 AT / sessionKey / store 状态等，**不清** remembered；改密、重置、管理员清密也不更新 / 清除 remembered                                                                                                                                                                                                                                                                                                                                                                                                        | `user-auth.ts` `Signout` / `changePasswordWithOpaque` / `ForgetPasswordWithOtp` / `updatePasswordWithOpaqueForAdmin`                                                                                                                                                                     |
| 会话恢复         | AT 只在内存；RT 走 HttpOnly `RT_JTI` cookie（默认 `HttpOnly + Secure + SameSite=Lax`，`maxAge` 跟随 RT 过期）；`sessionKey` 只在 `sessionStorage`（24h 滑动）；新标签页靠 `BroadcastChannel` 向其他标签页索取 `sessionKey`；没有 `sessionKey` 就不刷新，回登录页                                                                                                                                                                                                                                                                 | `access-token.ts`、`app-security.ts`、`session-key-sync.ts`、`restore-auth.ts`；[Token 与会话](../backend/permissions/token-session.md)                                                                                                                                                  |
| RT / 会话安全    | RT 每次刷新 revoke-and-insert、旧 jti 重用检测、按 `(user, device, client_type)` 唯一现役行、绝对会话上限（admin realm 默认 7 天，可被 client policy 覆盖）、设备签名 cookie 绑定                                                                                                                                                                                                                                                                                                                                                | `apps/server/libs/auth`、[Token 与会话](../backend/permissions/token-session.md)、`config/modules/auth.config.ts`                                                                                                                                                                        |
| OPAQUE           | 客户端本地执行 `startLogin` / `finishLogin`（内联 WASM 惰性加载）；服务端看不到明文口令；server state 缓存 30s；客户端校验固定的 server static public key；无持久化 OPAQUE client state                                                                                                                                                                                                                                                                                                                                          | `user-auth.ts`、`apps/server/libs/auth/src/modules/opaque`、[登录与账号域](../backend/permissions/login-account.md)                                                                                                                                                                      |
| CAP / MFA / 设备 | 登录入口受 `AuthPolicyService` 的 CAP / Sign / Device / MFA 义务约束；非 visitor 默认要求完成 MFA 设置与验证；敏感操作走 OPAQUE / OTP 再认证 ticket（300s）；设备信任与 MFA verified 缓存均按 sid / device 绑定                                                                                                                                                                                                                                                                                                                  | [MFA](../backend/permissions/mfa.md)、[设备与请求安全](../backend/permissions/request-security.md)                                                                                                                                                                                       |
| 其他端           | miniapp 原在 WXWebAssembly 验证前保持 OTP-only，**2026-12-16 新波次已全量接入统一 OPAQUE（`opaqueClient:true`）与标准 CAP（`cap-wx`）**，旧 app 密码入口已移除（仅 `opaque-v1` 可读），「记住我」仍只存用户名、不保存密码；其 AT / RT / signKey 用 AES-GCM 加密存储，主密钥在独立文件但同属小程序沙箱（代码注释明确是纵深防御、不是 OS Keystore）；mobile-app 已接入统一 OPAQUE 密码登录（capabilities 门控），会话 / 签名凭据走 Android Keystore（`WalnutSecureStorage`）；desktop 的 `safeStorage` 目前只用于 Ed25519 设备私钥 | `apps/miniapp/src/utils/storage-crypto.ts`、`apps/miniapp/src/api/auth-token.ts`、`apps/mobile-app/src/api/opaque.ts`、`apps/mobile-app/src/session/secure-storage.ts`、`infra/native/android/app/src/main/java/com/walnut/mobile/SecureStore.kt`、`apps/desktop/src/main/device-key.ts` |
| 桌面壳           | admin dist 由 loopback `http://127.0.0.1:<port>` 提供，运行在独立持久 Electron 分区；若在桌面壳内使用 admin 登录页，remember-me 仍落在 loopback origin 的 localStorage / IndexedDB，并不走 `safeStorage`                                                                                                                                                                                                                                                                                                                         | `apps/desktop/src/main/loopback.ts` / `window.ts` / `index.ts`                                                                                                                                                                                                                           |

### 2.2 关键风险

- **R1（共享设备最直接）**：默认勾选 + 无限期 + 登出 / 改密不清理，意味着同一浏览器 / 工作站下一位使用者打开登录页就能看到上一位用户的用户名和已填入的密码（可点显示密码）；管理员在共享运维机上尤其危险。
- **R2（加密不构成边界）**：当前主密钥是 extractable，且与密文同在 origin 的 IndexedDB / localStorage；同源 XSS 或恶意依赖可以绕过应用 UI，直接读取密文、取密钥并离线解密。
- **R3（同源脚本仍可解密即使用 non-extractable）**：即使把 `extractable` 改成 `false`，同源脚本仍能拿到 `CryptoKey` 句柄并调用 `crypto.subtle.decrypt`；它保护的是「密钥字节不能被导出」，不是「脚本不能用密钥解密」。当前实现连密钥字节都可导出，拿到浏览器 profile 的本地攻击者可离线解密。
- **R4（口令生命周期与不可撤销）**：保存的口令不会随改密 / 重置更新或清除，旧口令会继续留在客户端；口令本身也不能像会话那样按设备 / 会话撤销，只能改密（而改密又不会清掉本地旧值）。会话令牌 / passkey 至少可按会话或凭据撤销。
- **R5（OPAQUE 不兜底）**：OPAQUE 保护服务端与握手，但客户端仍持有明文口令；被偷的口令可以重新执行一遍 OPAQUE 登录。CAP、设备绑定、MFA、限流会提高门槛，但都不是「口令泄露后不可用」的密码学保证；如果攻击者已在可信设备 / 已验证 MFA 会话中，门槛更低。
- **R6（密码复用 / 撞库）**：用户若在别处复用同一口令，本机存储暴露会放大为跨站撞库；应用内「记住密码」也容易让用户绕过「用密码管理器生成唯一强口令」的习惯。
- **R7（自动回填与点击劫持 / 诱骗）**：挂载即自动回填，属于 OWASP WSTG-ATHN-05 关注的「自动注入凭据」面；页面脚本 / 被注入的 UI 可在用户未主动操作时读取或利用已填值。

## 3. 威胁模型：本地加密口令到底防什么

### 3.1 当前链路的实际可达路径

对当前 admin 实现，任何同源脚本只需要：

1. 读 `localStorage.getItem('WA__REMEMBER')` 拿到 superjson 包装的 AES-GCM 密文；
2. 打开 IndexedDB `vault` 的 `keyStore` 取 `aes-gcm-master`（structured clone 的 `CryptoKey`）；
3. 当前 `extractable: true` 时可直接 `crypto.subtle.exportKey('raw', key)` 导出密钥；即使 false，也可直接用该 key 调 `crypto.subtle.decrypt`；
4. 得到 `{ userName, password }` 明文；如果脚本只是读 DOM，还可以直接从已自动回填的密码输入框读取。

这条路径不需要「破解加密」，只需要同源脚本执行权限。加密组件 `enhancedAesGcmLocalStorage` 是透明装饰器：业务读 `REMEMBER` 时本来就会解密并返回明文，XSS 也可以直接调用业务 / 存储接口或复制其步骤。

### 3.2 威胁矩阵

| 对手 / 场景                                        | 当前本地加密口令的结果                                                                                                           | 诚实结论                                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 同源 XSS、恶意第三方脚本、被投毒的前端 bundle      | 口令与密钥均可被读取 / 解密；自动回填的 DOM 也可读                                                                               | **完全失效**；加密不提供保护。改为 non-extractable 也不解决解密 API 可用的问题                       |
| 恶意浏览器扩展（有站点权限）、本机 DevTools 使用者 | 可读 localStorage / IndexedDB / 页面 DOM；可导出当前 extractable key                                                             | **失效**；若攻击者已控制浏览器或 OS 登录，浏览器内密码管理器同样可能被读取，但应用层加密没有额外收益 |
| 共享工作站 / 下一位使用者                          | 默认勾选、无限期、登出不清；打开登录页即回填                                                                                     | **高风险**；这不是理论攻击，是正常产品流程                                                           |
| 设备丢失 / 磁盘镜像 / 离线取证                     | 若 OS 磁盘未加密或攻击者能登录同一 OS 账户：密钥与密文一起拿到即可解密；若 OS 全盘加密 + 强登录，安全性主要来自 OS，而非应用 AES | 应用层加密只是在「攻击者只拿到 localStorage 文本」时有意义；与密钥同处 profile 时几乎没有额外边界    |
| 服务端 / 数据库泄露                                | 服务端存 OPAQUE registration record，不见明文口令；OPAQUE 抗预计算、离线猜解更贵；客户端保存的密码不在服务端                     | **OPAQUE 有效降低了服务端泄露的后果**；但这不改善客户端本地留存风险                                  |
| 网络中间人 / 抓包重放                              | TLS + OPAQUE 握手隐藏口令、抗被动窃听与握手重放；cookie 有 Secure / HttpOnly / SameSite                                          | 本地保存口令不会增加网络攻击面，但**被偷的明文口令仍可发起新的 OPAQUE 登录**，不是只能重放旧握手     |
| 钓鱼站点 / 恶意页面                                | 密码输入在钓鱼页时已被恶意脚本取得；OPAQUE 的 server static key 校验只覆盖协议对端，不覆盖「你把密码交给了谁」                   | **不抗钓鱼**；passkey 的 origin / RP 绑定才是抗钓鱼机制                                              |
| 本机恶意软件 / root / hook                         | 可读进程内存、DOM、profile；Keystore 即使不可导出也可被**使用**                                                                  | 无纯软件客户端方案能完全防；OS 密钥库只能抬高提取成本                                                |
| 密码复用 / 撞库                                    | 本地暴露 + 复用导致其他站点被撞库；无 MFA 的站点更糟                                                                             | 保存密码鼓励复用；浏览器密码管理器 / passkey 更利于唯一凭据                                          |
| 备份 / profile 同步 / 迁移                         | 浏览器 profile、系统备份可能包含 localStorage / IDB；密钥随 profile 一同迁移                                                     | 加密不能阻止「连同密钥一起被复制」；需要 OS 级保护与最短留存                                         |

### 3.3 加密「买到了什么 / 没买到什么」

**买到的：**

- localStorage 中不出现明文字符串，降低偶然泄露（日志、截图、只导出了 localStorage 的备份、肉眼检查）的直接暴露。
- AES-GCM 提供密文完整性与错误密钥拒绝；随机 IV 避免简单重放明文模式。
- 如果攻击者**只**拿到密文而没有密钥 / 浏览器 profile，确实增加了门槛；如果密钥被放在另一个 OS 保护的存储中，可以进一步提高门槛——但当前并非如此。

**没买到的：**

- 防不了同源 XSS / 恶意脚本：它们可以取 key、调 decrypt、读 DOM，得到明文。
- 防不了本地已解锁用户 / 恶意扩展 / 共享设备：浏览器 profile 对同 OS 用户通常可读；当前密钥 extractable，连离线导出都可行。
- 防不了服务端凭证被复用：被偷的密码仍是本服务的有效口令，直到改密；与「可撤销的会话 / 设备 / passkey」不同。
- 防不了钓鱼、撞库、密码复用。
- `non-extractable` 不是硬件保护：WebCrypto 规范不承诺 TPM / Secure Enclave；浏览器实现可以将密钥材料放在 profile 中；它只约束 WebCrypto 的 export / wrap API。当前实现中 `extractable: true` 更是直接允许导出。
- 主密钥是 origin 级共享的：一个 key 同时保护 remember-me、RSA 私钥等多个值；任一使用该模块的 XSS 面都会扩大爆炸半径。

### 3.4 OPAQUE 特定考量

- **OPAQUE 保护什么**：客户端与服务端通过 OPRF + AKE 完成相互认证；服务端只存 registration record，不见明文；服务端数据泄露后不能像传统哈希 / 加盐哈希那样做快速预计算，离线猜解需要逐口令执行昂贵计算；登录握手提供前向保密；客户端校验 `serverStaticPublicKey` 可发现服务端身份不匹配。见 [RFC 9807](https://www.rfc-editor.org/info/rfc9807)。
- **OPAQUE 不保护什么**：客户端被 XSS / 恶意软件 / hook 控制时，明文口令在客户端内存 / DOM 中；被偷口令可以重新跑一次合法 OPAQUE 登录；不抗钓鱼；在线猜测仍需 CAP、MFA、设备策略、限流与风险控制；不定义客户端口令 / 会话 token 的存储方式。
- **客户端状态**：本仓 OPAQUE 的 `clientLoginState` 是单次登录握手的临时状态（服务端 `login/start` 的 server state TTL 约 30 秒），不是可持久化的「记住我」凭据；不要把它误存为长期登录态。
- **`exportKey`**：OPAQUE 登录产出的稳定导出密钥可用于客户端侧加密，但 RFC 要求**在对端认证完成前不得使用**；且它由口令派生，服务端可对其做离线字典猜测（与 envelope 同等目标），不能简单当成「安全保管密码的密钥」。
- **`randomized_password`（RFC 9807 §10.13）**：协议允许客户端在注册后备份 `randomized_password`，未来登录时用它替代原口令参与 `RecoverCredentials`。优点是：即使该值泄露，攻击者不能反过来冒充服务端欺骗客户端；缺点是：它必须被安全保存，而且它仍是能登录本服务的可重放凭据。当前 `@serenity-kit/opaque` JS API 没有暴露该能力，需要自定义客户端 / 改库；不建议作为近期方案，但可作为未来「不存原始密码、存 OPAQUE 派生凭据」的评估项。
- **结论**：OPAQUE 是服务端与协议层的重大增强，但**不改变「客户端保存明文口令」的风险模型**；不要用「我们已经上了 OPAQUE」来为本地保存密码背书。

## 4. 方案评估

### 4.1 方案对照

| 方案                                               | 用户感知                         | 抗同源 XSS / 本地攻击者                                                | 服务端可撤销                | 抗钓鱼                     | 恢复 / 迁移                              | 成本                                      | 判定                                             |
| -------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------- | --------------------------- | -------------------------- | ---------------------------------------- | ----------------------------------------- | ------------------------------------------------ |
| A. 现状：应用内加密保存密码                        | 自动回填，体验最顺               | 弱（XSS 可直接解密；extractable key + 共享密钥更差）                   | 否（只能改密）              | 否                         | 改密后旧值残留                           | 已有                                      | **不建议继续**；应迁移掉                         |
| B. 仅记住账号 + 浏览器 / OS 密码管理器             | 浏览器可自动填；需用户保存过密码 | 中（凭证不在应用存储；但填入后页面仍可读）                             | 改密 / 删除保存项           | 否（但有 origin 匹配提示） | 浏览器管理                               | 低（已有 autocomplete）                   | **Web 端推荐默认**                               |
| C. 「保持登录」持久会话                            | 关浏览器再开仍登录               | 中（会话 token 可被 XSS 使用；但 HttpOnly cookie + 轮换 + 服务端撤销） | **是**（按会话 / 设备撤销） | 否                         | 重新登录 / 全端登录                      | 中（需处理 sessionKey 恢复 / 服务端改造） | **推荐作为独立能力后续建设**                     |
| D. Passkey / WebAuthn 登录                         | 指纹 / 面容 / 安全密钥，无密码   | 强（私钥不出认证器；XSS 不能导出密码）                                 | **是**（移除凭据 / 撤销）   | **强**（origin / RP 绑定） | 同步 passkey 较易；设备绑定需备份 / 恢复 | 高（发现凭据、条件 UI、恢复、兼容）       | **推荐作为后续可选升级**                         |
| E. non-extractable CryptoKey + IDB 包裹密码        | 仍需应用自己存                   | 仍弱（同源脚本可调 decrypt；不防本地 profile）                         | 否                          | 否                         | 需处理密钥丢失                           | 低-中                                     | 仅作为「必须保存密码」时的止损加固，不是安全方案 |
| F. OS keychain / Keystore / Electron safeStorage   | 平台原生，可配合用户验证         | 平台相关：可防离线提取 / 其他用户；不防同用户恶意应用 / XSS 触发       | 否                          | 否                         | 平台相关                                 | 高（平台适配）                            | 仅桌面 / 原生端在确有需求时考虑；Web 不可用      |
| G. OPAQUE `randomized_password` / `exportKey` 备份 | 不直接面向用户                   | 仍不能防能调用客户端的 XSS；比原始密码少一点复用风险                   | 否（仍绑定口令）            | 否                         | 协议兼容性                               | 高（改客户端 / 库）                       | 研究项，不作为近期方案                           |
| H. DBSC（设备绑定会话凭据）                        | 普通 cookie 体验                 | 强于 bearer cookie（密钥在 TPM / Secure Enclave）                      | 是                          | 否                         | 需回退路径                               | 中-高，依赖平台支持                       | 关注，未来「保持登录」增强项                     |

### 4.2 浏览器 / OS 密码管理器与标准 autofill

**成熟度**：这是目前最符合用户「记住密码」预期的通用方案。浏览器或 OS 负责加密存储与用户管理，应用只声明字段语义：

- 用户名：`autocomplete="username"`；当前密码：`autocomplete="current-password"`；新密码：`autocomplete="new-password"`；OTP：`one-time-code`；passkey 条件 UI：`autocomplete="username webauthn"`（`webauthn` 必须是最后一个 token）。见 [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Attributes/autocomplete)。
- 本仓 admin 已使用 `autocomplete: 'username'` 与密码组件默认 `current-password`，这是正确基础；但当前「记住我」自己回填密码，会与浏览器密码管理器形成两份复制，并让用户误以为密码只存在应用里。
- 不要在登录表单设置 `autocomplete="off"`：现代浏览器通常会忽略它并继续提示保存 / 填充；MDN 明确提醒 `off` 不能阻止密码管理器。也不要用非标准字段名 / 拆分输入破坏自动填充。

**安全边界**：

- 凭证保存在浏览器 / OS 的密码库，不在应用 origin 的 localStorage / IndexedDB 中；降低了应用被拖库、XSS 读 localStorage、共享设备上应用自动回填的暴露面。
- Chrome 的磁盘保护按平台不同：Windows 使用 App-Bound Encryption（密钥仅 Chrome 进程 / 管理员进程可访问）；macOS / iOS 的 Login Data 用 Keychain 中的密钥加密；Linux 用 GNOME Secret Service / KWallet，若都没有则不加密；Android 通过 Google Play Services。Chromium FAQ 同时承认：**控制用户 OS 登录的人可以检查磁盘 / 内存**，提示输入密码才显示已保存密码也不被视为强防御。见 [Chromium Security FAQ](https://github.com/chromium/chromium/blob/main/docs/security/faq.md)。
- 一旦浏览器把密码填入输入框，页面 JS 就能读到该值；所以密码管理器**不防 XSS**，也不能替代 CSP、依赖治理、短会话等。它的价值是：不把密码长期放在应用存储、鼓励唯一强口令、把「记住密码」交给用户可管理的专用产品。
- 共享设备上，浏览器本身也可能保存了密码；这属于浏览器 profile 的策略（用户可关闭保存 / 用隐私窗口），应用不应再叠加一份自己的明文回填。

**对本仓**：保留 / 完善标准 autocomplete，去掉应用自己的密码保存；如果产品希望提示用户，可以写一句「密码由浏览器密码管理器保存」，而不是再提供一个「记住密码」勾选框。长期来看，浏览器密码管理器可与 passkey 共存（条件 UI 会同时显示 passkey 与密码建议）。

### 4.3 Passkeys / WebAuthn

**当前能力**：本仓已有 WebAuthn MFA：

- 服务端注册选项使用 `authenticatorAttachment: 'platform'`、`residentKey: 'preferred'`、`userVerification: 'preferred'`，但验证时 `requireUserVerification: false`；认证选项必须带该用户的 `allowCredentials` 列表（当前是「已知用户 + 第二因子」流程，不是发现凭据流程）。见 `apps/server/libs/identity/src/user_mfa/webauthn/webauthn.service.ts`。
- 绑定在登录后 / 再认证后完成，用于 MFA；不是登录页的「用 passkey 登录」。
- 已有 platform authenticator 的设备兼容性、RP ID / origin 配置、challenge 缓存、counter 校验；这是做 passkey 的重要地基。

**要做真正的 passkey 登录，需要补齐：**

- 服务端创建 **discoverable credential**（resident key，用户句柄 `userHandle`），认证时允许空 `allowCredentials`，按 userHandle 定位账号；支持 [WebAuthn L3](https://www.w3.org/TR/webauthn-3/) 的发现凭据语义。
- 浏览器侧 `navigator.credentials.get({ mediation: 'conditional', publicKey })` + 用户名输入框 `autocomplete="username webauthn"`，让 passkey 出现在表单自动填充中；保留显式「使用通行密钥登录」按钮与密码 / OTP 回退。见 [MDN autocomplete](https://developer.mozilla.org/en-US/docs/Web/HTML/Attributes/autocomplete)。
- 账号恢复：FIDO 建议即使使用同步 passkey，RP 仍应提供替代认证 / 恢复方式；同步 passkey 依赖平台账号（如 Apple iCloud Keychain 的端到端加密与托管恢复；见 [Apple 102195](https://support.apple.com/en-us/102195)），设备绑定 passkey 则需备用密钥 / 恢复码 / 人工身份核验。管理员需要能重置 / 移除 passkey，并有审计。
- 策略选择：允许同步 passkey（跨设备方便，但 NIST 800-63B-4 禁止用于 AAL3）还是只允许设备绑定 / 平台认证器；是否要求 `userVerification: 'required'`（当前为 preferred / 不强制）；是否把 passkey 作为 MFA 因子、密码less 主登录，或两者并存。
- 迁移：保留 OPAQUE + OTP 登录至少一个过渡期；在安全设置中提示已绑定的 passkey，提供解绑 / 重命名；登录页条件 UI 与现有 OPAQUE 表单共存，不能把没有 passkey 的用户卡死。

**结论**：passkey 是最有前景的「既方便又抗钓鱼」方案，但它是产品与恢复流程工程，不只是前端 API 调用；建议作为**后续可选升级**，而不是立刻删除密码登录。

### 4.4 「保持登录」：持久会话，不保存密码

**当前缺口**：本仓 RT 已放在 HttpOnly `RT_JTI` cookie 中，有轮换、重用检测、设备绑定、绝对上限与服务端撤销；这些是「保持登录」的良好地基。但 admin 的请求签名需要 `sessionKey`，它只放在 `sessionStorage`（24h 滑动）；关闭所有标签 / 浏览器后没有 `sessionKey`，恢复守卫不会刷新 RT，只能回登录页。因此：

- 现在的「记住我」不是「保持登录」，而是「下次帮你填密码」；
- 如果只把 `REMEMBER` 改成用户名，用户「关掉浏览器再打开仍登录」的期待不会被满足——这应通过独立的「保持登录」来解决。

**可选实现路径**（按安全性与成本排序）：

1. **RT cookie + 启动时恢复 `sessionKey`**：浏览器重启后，页面调用刷新 / 会话恢复端点，服务端凭 HttpOnly RT cookie 与设备绑定验证后返回新 AT，并按需要返回新 `sessionKey`（或短期会话恢复材料）。客户端不持久化密码，也不持久化长期 `sessionKey`（仅内存 / sessionStorage）。优点是配合现有 RT 轮换 / 重用检测 / 绝对上限；缺点是改变 refresh 响应 / 会话恢复协议，且同源 XSS 仍可在页面内调用该端点（但拿到的是会话，不是可复用密码；服务端可撤销）。需要 CSRF / Origin 校验（本仓已有 `AuthRequestOriginGuard` 类似机制）与严格的 `SameSite`。
2. **持久化加密 `sessionKey`**：把 `sessionKey` 存入加密 IndexedDB / OS 存储并在启动时恢复。实现较直接，但 `sessionKey` 是请求签名根密钥，长期落在 JS 可读存储里会扩大 XSS 影响；只能作为「会话级、可撤销、短绝对 TTL」的折中，不推荐作为首选。
3. **设备绑定证明（passkey / DBSC）**：用平台认证器或硬件密钥证明「同一设备」来恢复会话；安全性最好，但依赖平台支持与账号恢复设计，适合作为下一阶段增强。NIST 800-63B-4 允许持有证明类会话秘密持久化，但仍要求执行会话时限。

**产品与安全约束（若做）**：

- 独立开关「保持登录」/「在此设备保持登录」，默认关闭；不要与「记住账号」或「记住密码」混在一个勾选框里。
- 绝对会话上限（当前 admin 默认 7 天，可被 client policy 覆盖）与空闲超时都要有；cookie 的 `Max-Age` 只决定浏览器是否保留，**不能代替服务端超时**。对照 NIST AAL2 建议（总时长 ≤ 24h、空闲 ≤ 1h），如果 admin 按 MFA / AAL2 风险口径，7 天默认偏长，应由 owner 按内部管理后台的风险偏好决定并写明理由。
- 共享 / 高风险场景不提供或默认关闭（参考 Microsoft KMSI 在高风险 / 共享设备时隐藏提示）；支持「退出所有设备」与按会话撤销；改密 / 重置 / 停用账号时撤销全部 RT。
- 敏感操作仍需再认证（本仓已有 reauth ticket / MFA step-up），不要让「保持登录」绕过高风险操作的第二因子。
- 不因为要做「保持登录」而保存密码；会话令牌与服务端撤销能力严格优于可逆口令。

### 4.5 如果必须在 Web 端保存口令：non-extractable CryptoKey + IndexedDB 的边界

如果产品坚持「应用内保存密码」，能做的最强 Web 侧设计是：

- **non-extractable** AES-GCM `CryptoKey`（`generateKey(..., false, ['encrypt','decrypt'])`），按用户 / 凭据分 key，而不是全 origin 共享一把；用 AAD 绑定用户名 / 用途；与 RSA 私钥等其他秘密分开。
- 明确 TTL、用户可见的「忘记已保存密码」；只在显式开启时保存；登出 / 改密 / 重置 / 切换账号时清除；不挂载即自动回填，要求明确的用户手势（例如点击「填入」）；共享设备 / 公共终端不提供。
- 配合 CSP、Trusted Types、依赖治理、XSS 监控与第三方脚本最小化；不要把「加密了」当作 XSS 防线。

但必须写清剩余风险：

- **同源脚本仍可解密**：它可以在 IndexedDB 中取得 `CryptoKey` 句柄，调用 `crypto.subtle.decrypt` 得到明文；`non-extractable` 只阻止导出密钥字节。它也可以直接读已填入的 DOM。浏览器没有「必须用户手势才能 `decrypt`」的 API 保证。
- **本地攻击者**：能使用同一浏览器 profile / OS 用户的人，可以按同样路径操作浏览器；若密钥可导出（当前实现），还可离线解密。WebCrypto 不绑定 TPM / Secure Enclave；origin 级存储不能证明「同一设备 / 同一用户」。
- **没有服务端可撤销性**：保存的密码在改密前一直有效；本地删除只影响本机，不影响已泄露的明文。
- **不是 OPAQUE 的补偿**：OPAQUE 仍要求客户端持有明文；保存的密码仍可重放登录。
- 因此，这只能算「降低误泄露面」的止损措施，不是「成熟安全方案」；对本仓 admin 管理后台，不建议采用。

### 4.6 OS 密钥库：Electron / Android / iOS / 小程序 / PWA

- **Electron（桌面壳）**：`safeStorage` 是系统级加密入口：macOS Keychain、Windows DPAPI、Linux Secret Service（`basic_text` 明文等价必须 fail-closed）。它比 Web IndexedDB + 本地密钥强的地方是：密钥由 OS 保护，不用把可导出的 AES key 明文放在 profile。但仍有边界：
  - Windows 只防同机其他用户，**不防同一用户空间的其他应用**；macOS 对同用户其他应用依赖 Keychain ACL / 代码签名；Linux 取决于桌面密钥环，`basic_text` 不可用。
  - 主进程才有 `safeStorage`；若 renderer XSS 能调用暴露的解密 IPC，仍然会被利用。正确做法是主进程持有密文 / 解密与 OPAQUE 协议步骤，最小化 IPC（只接收「登录 / 状态」意图并做 native 确认），校验 sender origin；不要让 renderer 直接拿到密码明文或宽泛的解密接口。
  - 当前仓 Electron 45 的同步 `safeStorage.encryptString` / `decryptString` 已被标记 deprecated，Electron 46 将移除；若未来在桌面端做凭据留存，必须用 async API（`encryptStringAsync` / `decryptStringAsync`）并处理 `shouldReEncrypt`。见 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)。
  - 当前 desktop 的 `safeStorage` 只用于 Ed25519 设备私钥；admin 登录页在 loopback origin 内仍会走 Web 的 localStorage / IndexedDB，**并没有自动获得 Electron OS 密钥库保护**。
- **Android（mobile-app）**：Android Keystore 密钥不可导出，可要求用户认证 / 绑定 TEE 或 StrongBox；被控 OS 仍可**使用**密钥，不能防同机恶意软件完全滥用。当前 `SecureStore.kt` 生成的是不可导出的 AES-256-GCM key（无 `setUserAuthenticationRequired`、无 StrongBox），用于 AT / RT / signKey；mobile-app 的密码登录 tab 目前为占位 / 未开放，也不应保存密码。Capacitor 官方明确建议敏感值放 Keychain / Keystore，而不是 Preferences / Web 存储。若未来要保存密码（不建议），至少用 Keystore + `setUserAuthenticationRequired` + StrongBox 优先，并 fail-closed。
- **iOS（如未来支持）**：Keychain Services 可存密码 / 密钥，配合 `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`、`SecAccessControl`（生物识别 / 设备口令）与访问组；退出登录删除对应条目。Apple 的 iCloud Keychain 同步与端到端加密是另一层选择（同步意味着跨设备可恢复，也扩大账户恢复的攻击面）。
- **微信小程序**：没有 OS Keychain；`wx` storage 按用户 / 小程序隔离，异步 `encrypt: true` 由微信用 AES128 加密（读写必须同时声明），但密钥由客户端管理，同沙箱脚本 / hook / 调试仍可读取，不能视为安全边界。当前 miniapp 只保存用户名，AT / RT / signKey 才走自建 AES-GCM 加密层（主密钥独立文件但同沙箱，代码注释已明确只是防「只拿到 storage 快照」的纵深防御）；不要在小程序里保存密码。见 [微信存储文档](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/storage.html)。
- **PWA / 安装到桌面**：安装后的 PWA 仍是 Web 平台，只有 Web Storage / IndexedDB / WebCrypto；没有直接访问 OS Keychain / Keystore 的通用 Web API（WebAuthn / DBSC 是受控的例外）。因此「装成 PWA」不会自动获得原生密钥库能力；除非改用 Capacitor / 原生壳。

### 4.7 OPAQUE 特定方案再评估

- **不保存密码**：客户端每次输入口令，OPAQUE 握手即时使用；最符合 RFC 9807 的安全模型。由浏览器密码管理器填充或 passkey 替代输入体验。
- **保存原始密码**：仍然是「本服务的可重放口令」；OPAQUE 只把服务端侧的风险降下来，客户端侧不改善。若必须保存，按 §4.5 的止损设计，且明确风险接受。
- **保存 OPAQUE 派生的 `randomized_password`**：协议上可替代原口令，避免直接保存原始密码，且对「服务端被冒充」更友好；但当前 JS 客户端不暴露，落地需 fork / 实现 OPAQUE 客户端细节；它仍可重放登录本服务、不可按设备撤销、不抗钓鱼。可作为未来专题（例如需要「免密登录但仍用 OPAQUE 协议」时）评估，不建议现在投入。
- **`exportKey` 派生客户端加密**：由于它由口令派生，服务端可离线猜测；若用来加密客户端保存的其他秘密，需重新评估威胁模型，不能把它当作独立于口令的强密钥。

## 5. 对 Walnut 的建议

> 本节保留调研推荐记录；**最终所有者决定见 §5.4（O-10）：保留既有加密保存口令，接受残余风险**，与推荐不一致处以下文 §5.4 与决策记录为准。

### 5.1 推荐默认（建议 owner 拍板的方向）

1. **立即改变「记住我」的语义：只记账号，不记密码。**
   - 把登录页勾选改为「记住账号」或拆成明确的「记住账号」；OPAQUE 成功后只保存 `userName`，不再保存 `password`；默认关闭（至少不得默认保存口令）。
   - 对已有 `WA__REMEMBER` 中带 `password` 的数据做一次性迁移：读出后仅保留 `userName`，覆盖 / 删除旧密文；登出、改密、重置、管理员清密、账号切换都清掉 remembered（若为「记住账号」则按用户选择保留用户名）。迁移时不把旧密码写回任何日志 / 监控。
   - 保留并明确依赖浏览器密码管理器：`autocomplete="username"` / `current-password` 保持；不要加 `autocomplete="off"`；如果表单结构变化，继续保证标准 `<form>` / input 语义。应用不再提供「记住密码」勾选框，避免与浏览器管理器重复保存。
   - 清理旧路径不等于删除 `enhancedAesGcmLocalStorage` / IDB vault（RSA 私钥等还在用），但应把「口令不进入该存储」作为明确约束并用测试 / 代码审查盯住；共享主密钥与 extractable key 的问题可另立安全项评估（本文不改造）。
2. **后续建设独立的「保持登录」，不保存密码。**
   - 入口：登录页「在此设备保持登录」或登录后提示；默认关闭；共享 / 不可信设备不建议开启。
   - 服务端：复用现有 RT 轮换 / 重用检测 / 设备绑定 / 绝对上限；确认 RT cookie 的 `Max-Age` 与绝对上限一致，`HttpOnly + Secure + SameSite` 保持；退出登录 / 踢设备 / 改密 / 重置全部撤销。
   - 客户端恢复：优先评估「启动时用 HttpOnly RT cookie 换取新 AT + 会话恢复材料」，避免把 `sessionKey` 长期落盘；若必须持久化 `sessionKey`，只接受短绝对 TTL、加密存储、可被服务端撤销的折中，并明确其与密码同样会被 XSS 使用的边界。
   - 超时：按 admin / 普通用户的风险分档配置空闲与绝对时限；若采用管理后台 + MFA 的高风险口径，7 天默认绝对上限是否合适需 owner 决策并记录理由。
3. **Passkey 作为可选升级，而非立即替换密码。**
   - 先在现有 MFA WebAuthn 基础上，增加「登录页使用通行密钥」的发现凭据流程、条件 UI（`autocomplete="username webauthn"` + `mediation: 'conditional'`）、安全设置中的 passkey 管理 / 移除、恢复路径（OTP / 管理员重置）；保留 OPAQUE + OTP 回退。
   - 决定同步 passkey 策略（是否允许 iCloud Keychain / Google Password Manager 同步）；NIST 800-63B-4 禁止可同步认证器用于 AAL3；若管理后台有高保障要求，应支持并引导设备绑定 / 安全密钥或额外因子。
   - 迁移期不要在登录页自动把密码「升级」成 passkey 而不告知用户；需要明确的创建提示与恢复码 / 备用方式。
4. **各端分工保持现状方向：**
   - miniapp：只记用户名；app realm 密码登录按 capabilities / 账号域策略开放，但不要引入密码保存；其加密 storage 只是纵深防御。
   - mobile-app：继续 Android Keystore 存会话 / 签名凭据，不保存密码；若未来开放密码登录（B4 / 共享 OPAQUE 客户端），也不要提供密码留存（当前密码登录 tab 为占位 / 未开放）。
   - desktop：目前 `safeStorage` 只用于设备密钥；若未来桌面端需要「记住密码」，必须在主进程做 safeStorage + 窄 IPC + 用户确认 / 原生确认，且 fail-closed 处理 Linux `basic_text`；不能直接复用 Web 的 localStorage / IndexedDB 保存密码。注意 Electron 45 → 46 的 safeStorage async API 迁移。
   - 管理员 / 普通用户（admin realm / app realm）：建议都不扩展应用内保存密码，并进一步收回 admin 现有保存密码（此为调研推荐，不是最终决定；所有者 2026-12-16 决定保留现状并接受残余风险，见 §5.4 / O-10）。

### 5.2 若所有者坚持「必须保存密码」

只有在明确接受下列**残余风险**时才考虑；这是止损，不是推荐架构：

| 要求            | 具体做法                                                                                                                            | 仍然不能解决                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 明确同意        | 单独开关「在本机保存密码（不推荐）」，默认关闭；文案说明共享设备 / XSS 风险；管理员策略可禁用；不与管理后台共享终端混用             | 用户误勾选、设备共享                                   |
| 最小留存        | 只保存必要账号；短 TTL；登出 / 改密 / 重置 / 切换账号 / 管理员清密立即清除；提供「忘记已保存密码」；旧密文迁移删除                  | 本地 profile / 备份中残留，直到定期清理                |
| 加密加固        | 每位用户独立的 **non-extractable** AES-GCM key（不共用 RSA / origin 主密钥）；AAD 绑定用户名；密钥 / 密文分离到不同存储；版本化信封 | 同源脚本可调用 decrypt；Web 无法做 TPM / Keychain 绑定 |
| 用户手势        | 不允许挂载自动回填；要求点击「填入」/ 明确操作；不默认显示密码；登录后清理 DOM 中的明文引用                                         | 点击劫持 / 恶意脚本伪造 / 用户被诱导                   |
| 设备 / 平台约束 | Web 端接受「不能防 XSS / 本地解锁用户」；桌面端放主进程 safeStorage 并做原生确认；移动端 Keystore + 用户认证；小程序不提供          | 同用户恶意软件 / root / 被控 OS 仍可使用密钥或读取内存 |
| 工程护栏        | CSP、Trusted Types、依赖与第三方脚本治理、XSS 监控、安全评审与渗透测试；保存事件审计；不要把密钥 / 明文写入日志                     | 零日 XSS、供应链 / 浏览器扩展                          |
| 替代优先        | 能改用浏览器密码管理器 / passkey 就不保存；若做 OPAQUE 客户端演进，优先研究 `randomized_password` 而非原始密码                      | 仍是可重放的客户端凭据，且当前库不支持                 |

**建议对外口径**：不要宣传「本地加密保存很安全」；如果保留，应明确「只是方便，不提供对抗本机 XSS / 共享设备的安全保证」。对本仓 admin 管理后台，建议直接不提供该选项。

### 5.3 待所有者拍板的问题

1. **「记住我」的语义**：立即改为仅「记住账号」？默认是否勾选？（推荐：仅用户名，默认关闭或至少不默认保存口令；所有 Web 用户统一口径。）
2. **admin 现有保存密码**：是否立即在下一版本移除并迁移旧值？（推荐：是；含 admin、桌面壳内的 admin 页面、未来 app realm 普通用户。）
3. **「保持登录」**：是否需要跨浏览器重启的持久会话？若是，目标时长 / 空闲超时 / 共享设备策略 / 是否要求 MFA step-up；接受哪条客户端恢复路径（启动时 refresh 换 sessionKey，还是持久化 sessionKey）？（推荐：先支持，默认关闭；优先不落盘 sessionKey。）
4. **Passkey**：定位为 MFA 第二因子增强，还是密码less 主登录？允许同步 passkey（iCloud Keychain / 密码管理器）还是要求设备绑定 / 安全密钥？恢复与管理员重置由谁负责？
5. **桌面 / 移动**：桌面端是否需要记住密码？若需要，是否接受主进程 safeStorage + native confirm 的工程成本；mobile-app 是否暂不引入密码登录。
6. **若保留密码保存**：是否接受 §5.2 的残余风险并指定 owner / 复核日期？若不接受，则按推荐默认直接下线。

### 5.4 所有者决定（2026-12-16，O-10）

> 本节记录最终决定；与 §5.1 / §5.2 的推荐冲突时以本节与 [决策记录 O-10](../plans/auth-module-audit-2026-12-15-decisions.md) 为准；§5 的调研发现与推荐保留为推荐记录。

- **决定**：保留现有「记住我」加密保存口令行为（`userName + password` 经 AES-GCM 保存并在登录页回填），**对所有用户一致**：admin realm 用户，以及后续在 admin-web / admin-desktop 登录的 app realm 普通用户。本轮**不**改为「仅记用户名」，也不对普通用户禁用；miniapp 保持只记用户名、不保存密码。
- **理由**：所有者权衡安全与登录体验后，选择保留自动回填的便利，**接受**调研列出的残余风险（见 §2.2 / §3.2 / §5.2）：同源 XSS / 恶意脚本 / 本地已解锁用户 / 共享设备可读取或解密保存口令；OPAQUE 不阻止被偷明文口令重放；保存口令无服务端撤销（只能改密）。
- **现状与影响**：既有 admin 行为已保存 `userName + password` 加密，本决定无需代码改动；双域 / 统一 OPAQUE 落地后，app 用户使用 admin web / 桌面时沿用同一行为，保持「所有用户」一致。文档统一改为「已决定（风险接受）」，不再称「调研中 / 不定案 / 不扩展到普通用户」。
- **非阻塞后续评估（未实现，不声称已做）**：若未来再评估加固，可考虑保存项 TTL、登出 / 改密 / 重置时清理、non-extractable key 或主进程 safeStorage 等；这些只是可选方向，当前不承诺实施，也不改变「保留现状」的决定。
- **§5.3 问题状态**：第 1 / 2 / 6 项按本节决定（接受残余风险；未另行指定 owner / 复核日期）；第 3–5 项（「保持登录」持久会话、passkey 升级、桌面 / 移动端后续方案）仍为后续研究 / 排期建议，不随本决定生效。

## 6. 参考来源

以下均为 2026-12-16 检索 / 核对；标注日期为页面或文档所示日期。外部链接以官方文档为准。

**标准与安全指引**

- [OWASP Web Security Testing Guide — Testing for Vulnerable Remember Password (WSTG-ATHN-05)](https://wstg.owasp.org/v4.2/4-Web_Application_Security_Testing/04-Authentication_Testing/05-Testing_for_Vulnerable_Remember_Password/)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [OWASP HTML5 Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html)
- [OWASP WSTG — Browser Storage](https://wstg.owasp.org/latest/15-Client-side/11-Browser_Storage/)
- [OWASP Top 10:2025 — A07 Authentication Failures](https://top10.owasp.org/2025/A07_2025-Authentication_Failures)
- [OWASP Credential Stuffing Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html)
- [NIST SP 800-63B-4 — Session Management §5](https://pages.nist.gov/800-63-4/sp800-63b/session/)（2025 发布；页面更新 2025-08-26）
- [NIST SP 800-63B-4 — Authentication & Authenticator Management](https://pages.nist.gov/800-63-4/sp800-63b.html)
- [W3C Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/)（Recommendation，2026-08-25）
- [FIDO Alliance — Passkeys](https://fidoalliance.org/passkeys/)
- [FIDO Alliance — Synced Passkey Deployment: Emerging Practices for Consumer Use Cases](https://fidoalliance.org/wp-content/uploads/2024/05/Synced-Passkey-Deployment_-Emerging-Practices-for-Consumer-Use-Cases_2024-Final.pdf)
- [RFC 9807 — The OPAQUE Augmented Password-Authenticated Key Exchange (aPAKE) Protocol](https://www.rfc-editor.org/info/rfc9807)（2025-07；§10.13 见客户端凭据备份）
- [RFC 9700 — Best Current Practice for OAuth 2.0 Security](https://www.rfc-editor.org/rfc/rfc9700.html)（2025-01）
- [RFC 10017 — OAuth 2.0 for Browser-Based Applications (BCP 212)](https://www.rfc-editor.org/rfc/rfc10017.html)（2026-08）
- [W3C DBSC — Device Bound Session Credentials](https://www.w3.org/TR/dbsc/)（First Public Working Draft，2025-08-21）
- [Chrome for Developers — Device Bound Session Credentials](https://developer.chrome.com/docs/web-platform/device-bound-session-credentials)
- [MDN — `CryptoKey.extractable`](https://developer.mozilla.org/en-US/docs/Web/API/CryptoKey/extractable)
- [MDN — HTML `autocomplete` attribute](https://developer.mozilla.org/en-US/docs/Web/HTML/Attributes/autocomplete)
- [W3C Web Cryptography API](https://www.w3.org/TR/webcrypto/)

**平台与产品文档**

- [Electron — `safeStorage`](https://www.electronjs.org/docs/latest/api/safe-storage)
- [Electron — Security](https://www.electronjs.org/docs/latest/tutorial/security)
- [Chromium Security FAQ — Password storage](https://github.com/chromium/chromium/blob/main/docs/security/faq.md)
- [Android Developers — Android Keystore system](https://developer.android.com/privacy-and-security/keystore)
- [Apple — Using the keychain to manage user secrets](https://developer.apple.com/documentation/security/using-the-keychain-to-manage-user-secrets)
- [Apple Support — About the security of passkeys](https://support.apple.com/en-us/102195)
- [Capacitor — Security Best Practices](https://capacitorjs.com/docs/guides/security)
- [微信开放文档 — 小程序存储](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/storage.html)
- [微信开放文档 — `wx.setStorage`](https://developers.weixin.qq.com/miniprogram/dev/api/storage/wx.setStorage.html)
- [Microsoft Learn — Manage the 'Stay signed in' prompt in Microsoft Entra ID](https://learn.microsoft.com/en-us/entra/fundamentals/how-to-manage-stay-signed-in-prompt)（更新 2026-12-08）
- [Google 账号帮助 — Stay signed in or out of your Google Account](https://support.google.com/accounts/answer/54490)
- [Google 账号帮助 — Get started with on-device encryption](https://support.google.com/accounts/answer/11350823)

**本仓相关文档**

- [Token 与会话](../backend/permissions/token-session.md)
- [登录与账号域](../backend/permissions/login-account.md)
- [认证全链](../backend/modules/auth.md)
- [MFA](../backend/permissions/mfa.md)
- [设备与请求安全](../backend/permissions/request-security.md)
- [ADR 0043 — Auth realm capability unification and unified OPAQUE](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md)
- [Auth realm 能力统一计划](../plans/auth-realm-capability-unification-plan.md)（§9 Q11「记住我」）
- [Auth 权限模块审计决策记录（2026-12-15）](../plans/auth-module-audit-2026-12-15-decisions.md)
- [Auth 权限模块架构与加固行业调研（2026-12-15）](./auth-module-architecture-research-2026-12-15.md)
- [小程序无 WASM 密码登录调研](./miniapp-password-login-without-wasm-research.md)
