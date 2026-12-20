# 小程序（miniapp）路线图

> **定位**：`apps/miniapp` 微信小程序载体的路线图。同一客户端由登录账号决定 realm：
> app 账号进入 app 权限模型，管理员账号经 OTP + MFA 后成为 **admin realm 客户端**，
> 并可作为 **admin-web 的扫码确认端**（K7c 已放开）。共享前置与 realm / clientType 口径见
> [路线图总览](./index.md)，设计与批次见 [账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
>
> **状态**：进行中（2026-12-16 最终同步 + 新波次）。weapp-vite / wevu 迁移、登录（OTP / 可选 openid /
> **统一 OPAQUE**）、页面 registry 与守卫已落地；**MFA 与扫码确认客户端 UI 已完成**（TOTP / 备用码、
> 登录后分流、PageShell 入口、相册兜底、40122 失败态）；**服务端 K7c 已完成（自动化）**：admin realm、
> MFA / QR 允许集已放开，`admin-mobile` 已删除。DevTools automator 已修（2026-12-14 快照 10/10，
> 含扫码 mock）；真机相机 / 相册选择 / 原生扫码 UI / 权限弹窗仍待人工补齐。
> **2026-12-16 新波次（已本地提交，26 commits，未 push；2026-12-17 复审修复波次已在本地工作区完成、未提交）**：**WXWebAssembly 全量上线** —— miniapp 能力切为
> `capSolver:'cap-wx'`、`opaqueClient:true`，标准 CAP WASM 与 OPAQUE WASM / glue 经
> `apps/miniapp/scripts/extract-wasm-assets.ts` 抽取；密码登录 / 设置 / 修改 UI + 强度检查落地；统一 OPAQUE 登录 /
> 用户端点接受 miniapp；**CAP 等价例外、2027 门禁常量 / env / overrides 移除（例外登记表为空）**；
> 迁移 `179360`；`auth-request-origin.guard.ts` 为原生载体增加 `servicewechat.com` Referer 豁免；旧
> app 密码登录 / 页面 / API 已移除；扫码入口消费统一 `GET /auth/capabilities` 的 qr 门控，app 会话可
> 确认 app 域票（严格同域）；端侧存储加密由 Round 2 本地提交 `4770ca32` 实现。
> **验证（DevTools 闭环，2026-12-17 最终；修复波次前手工基线）**：捕获时 unit 530（复审修复后最终 54 文件 / 542 + runtime 7 / 25）、production build 主包 1.67 MB、automator 9 截图、
> 真实后端 `MINIAPP_REAL_AUTH_E2E=1` auth-wasm e2e 1/1（41.46s、0 console errors；cap-wx 能力、CAP token
> 缓存命中、OTP 登录、OTP 重认证设密、OPAQUE 登录、refresh 轮换、旧口令拒绝、改密、新口令登录）；
> 证据在 gitignored `verification-artifacts/2026-12-17-auth-closure/miniapp/`（修复波次前基线，修复后未重拍手工截图 / 未重跑真机闭环），逐项见
> [三端闭环手册](../monorepo/three-end-closed-loop-verification.md) §8。**未验证**：iOS / Android 真机、
> 低版本基础库、性能 / 内存，人工兼容性清单保留。
>
> **2026-12-17 收口追记**：端侧「信任此设备」开关默认关（仅 TOTP 可开启，备用码恢复强制不信任）；登录协议链接
> 改为可配置 https URL + `pages/legal` web-view（留空文字兜底、未编造法律 URL）；keepalive 失效 abort / 迟到响应丢弃；
> 设备登记单飞 / 迟到 40112/40113 不重放；HMAC 64 字节边界与坏 JSON 负向测试；miniapp 最终测试 530 用例、构建主包
> 1.67 MB（含 `pages/legal` 与资料年龄）；隔离 Policy Center 夹具 `qrcode=1` + `newUserSignup=1`（仅测试数据）；
> MFA trusted-switch 当前夹具下不可达（无已绑定 TOTP），边界如实记录并由单测覆盖、未伪造。
> 真实 iOS / Android 与低版本基础库兼容性仍是人工发布门禁（AU-22）。
>
> **2026-12-19 Round2 追记**：DevTools + 隔离真实后端复测（**非相机扫码**：以 `wx.scanCode` 接缝注入 Web 侧
> QR payload，页面自身 scan / confirm 链路仍为真实请求）：管理员真实 OPAQUE + TOTP + 信任开关可用（上一轮
> 「夹具无已绑定 TOTP 不可达」的限制已解除）；修复 trusted 设备 `last_active_at` 恒 NULL 的根因（trust 写腿与
> QR exchange 同事务 touch，`qr-trust-round2.md`）后，**pass2 第二次 QR 免 MFA 直达 `/home`** 真实通过
> （`e2e-miniapp-qr-round2.md` §5）。仍非真机 / 真实触摸 / 相机扫码；iOS / Android 真机兼容性与低版本基础库
> 仍是人工发布门禁。
>
> **2026-12-19 Round3 追记**：**v1 签名头 / 真链路读数**：`auth-wasm` 真链路 **1/1**（9 个 `[real-e2e]` 阶段、0 console error）、
> automator capture **10/10**（9 张 PNG、0 console error）、真机抓包 **v1 12/12**（`X-Sign: v1.<kid32>.<hmac64>` + `X-Nonce` +
> `X-Timestamp`，无 `X-Sign-Mode` / `X-Sign-Key-Id`）、服务端 `Sign guard (native): verified` **52**（全部 `client=miniapp`）+
> 浏览器分支 **30**（QR 的 Web admin）、native 非 verified=0 / mismatch=0 / 40112=0 / 40113=0 / 40099=0；QR 第二次
> **pass2 免 MFA 直达 `/home`**（第 2 次 33 checks / 30 ok + 3 个与 round2 相同的脚本测量误报；QR 仍为 DevTools + `wx.scanCode`
> 接缝，非相机 / 真机）。**miniapp 页面登出既有缺陷已修复并真实验证**（`miniapp-signout-fix.md`；`apps/miniapp` 5 modified + 3 new，已提交 `28f339fd`）：
> 根因 `performSignout()` 先清本地再发 signout → 无 RT header → CAP 40117 → 服务端 RT 未撤销；修法为 `signout()` 在首个 `await` 前同步快照
> AT / RT、`signoutAPI` 显式带 `x-refresh-token` / `Authorization`，页面「先 `signout()` 快照 → 同步清本地 → 回登录页 → 后台 best-effort」。
> 真实 DevTools 复测（`9bef81e9` + 工作树修复，12:41；该修复现已提交 `28f339fd`）：`POST /auth/signout` 恰 **1 次 HTTP 200**、触发后 **0 次 CAP**、`AuthAudit signout/success=1`、
> `User logout completed=1`、`Transaction commit AuthController.signout=1`、`Cap Refresh Required` / 40102 / 40117 均 0、DB miniapp RT
> `revoked=true`（clone 内 `miniapp_active=0`）；miniapp 全量单测 **56 files / 559 tests**、types / lint / format / 构建（主包 1724.4 KB）通过。
> 边界：DevTools automator + 页面方法（非真机 / 真实触摸）；CDP 不支持 `Network.getResponseBody`，未直接读到响应体 20000（以 HTTP 200 + 审计 + DB + 无 40102/40117 证明）；
> 未模拟断网 / 未重跑完整 `test:weapp` / 全量 `test:runtime`；**未接入 `@walnut/request`**；认证 SDK 原型暂停（未落地）。
> 证据：`e2e-round3-miniapp.md`、`miniapp-signout-fix.md`、`sign-headers.md`、`final-round3-summary.md`。
>
> **2026-12-19 Round4 追记**：① **`@walnut/request` 已接**（默认启用 `createMiniAppBusinessLayer` → `createBusinessRuntime` + axios 胶水；旧拦截器保留 `USE_LEGACY_INTERCEPTORS=true` 回滚；`40102+rotate` 单端 `terminal`、`40122` 保留会话；58 files / 572 tests → 59 / 583；`request-miniapp-integration.md`）；② **`@walnut/auth-sdk` 已接**（`http/business/auth-client.ts` + `session.ts` 薄端口；`api/app-session.ts` 的 `applyAuthTokenPayload` 改 async → `commitAuthResponse`；11 条 adapter 测试；miniapp runtime **7 files / 25 tests**，headless 微信模拟器 + host.request mock，**非 DevTools / 非真机**；`auth-sdk-miniapp-mobile.md`）；③ **storage-sdk 已接**（`1d90e755`：记录 v2 + keyring + AAD、v1 双读迁移、旧明文 vault 不可用 fail-closed、纯 JS AES-GCM-AAD、同步 API 保留；miniapp 59 / 597、runtime 7 / 25；`storage-sdk-miniapp-mobile.md`）；④ **Round4 最终 HEAD 已重跑真实 DevTools / 后端 e2e**（运行 `5dba86a7`→结束 `a28d3e03`；DevTools，非真机）：**发现并修复真实 bug**——DevTools 缺 keyring 文件文案 `readFileSync:fail … not found` 不被 `isMissingFileError` 识别 → keyring 永不生成、vault 永久 fail-closed（AT / RT / signKey 仅内存兜底）；`bfd5b2b0` 正则加 `not found` + 1 条回归单测（单测 59 / **598**）。修复后 auth-wasm **1/1**、capture **10/10**（9 张 PNG、0 console error）、X-Sign v1 **12/12**、native verified **29**、signout **1×200** / RT revoked / 触发后 0 CAP / 0×40117 / 0×40102、storage v2 keyring 230 B + v1→v2 真实迁移；**未做**：`40122` / `40109` / `40121` 真实 DevTools 注入（40122 沿用既有真实服务端 / 浏览器 15/15）、TOTP 绑定 / 挑战（无 `mfa_verify`）、QR 互扫（另轮已 PASS）、`test:runtime` / 全量 `test:weapp`；相机扫码未在 DevTools 重跑（真实相册 QR 闭环已在 Android APP 验证）；⑤ 真机 iOS / Android 与低版本基础库仍为人工发布门禁。
>
> **一句话判断**：小程序已具备「管理员 OTP + MFA 前置 / app 与 admin 统一 OPAQUE / 同域扫码确认 / 标准
> CAP（cap-wx）」的完整工程链路；接下来是**真机兼容性验收（iOS / Android）**与运营观察；`admin-mobile` 已
> 完全移除，无兼容层。
>
> **2026-12-19 Round5 追记**：**miniapp 没有设备 RSA**（RSA 只在 Web / Desktop），走 TLS + per-session `signKey` + CAP / Device（[四端覆盖矩阵](/content/shared/sign)）。**storage 审计 P1-2 已修**（`e0fb1d24`）：空 / 截断 keyring 不再当首次安装覆盖，只有 ENOENT 才视为缺失；keyring 写改 `.tmp` 回读 + `renameSync` + `.bak`；**`.bak` 只写不自动恢复**。**sign 审计 P2-3 已修**（`8de04de2`）：miniapp signer 把 `input.params` 序列化进签名 query，与 wire 共用同一 serializer。**auth 审计 P1-4 已修**（`a2118928`：`prepare` 复核会话）、P1-1~3 同批；**P1-5 已落地**（`5d16f00f`：`refreshMiniAppAuth` → `@walnut/request/refresh-policy`；classifier 保留 40122 保留 / 其余清态，不重试 rotate；transport 补空 RT 检查）；miniapp MFA 轮换缺 `requireRefreshToken` 等 P2 未做。**RSA R1 已落地**（`2d0f8b16`）：miniapp 已认证 / 匿名调 3 个 RSA 握手 / 公钥端点 → **40122**；`/security/sign/miniapp/key` 通道不变；**R1b 候选** `/auth/keys`、`/shared/ali/sts`；R2–R4 保留。**Round5 未录 miniapp 视频**（无导出录屏接口，未用截图假冒；截图仍入 [图库](../monorepo/four-end-screenshot-gallery.md)）；**40122 / 40109 / 40121 真实 DevTools 注入、TOTP `mfa_verify`、真机仍为未做**。当前单测 miniapp 61 / 610（HEAD `aea31caa`）。见 [Round5 四 SDK 独立审计](/content/shared/sign)。
>
> **2026-12-19 Round6 追记**：**「miniapp 没有设备 RSA」已被 Round6 取代** —— miniapp 接入纯 JS 设备 RSA（`@walnut/crypto-sdk/rsa-purejs` / `node-rsa@2.1.0`，PKCS#8 用 storage-sdk v2 AES-256-GCM+AAD 包裹，30 天 TTL、损坏 / 过期重建、登出不清；**同沙箱包裹 best-effort，非 OS Keystore**）→ 登录后 `challenge {force:true}` → `initial` → `/aes-key` 解 v1 响应信封 → 浏览器式签名（`X-Sign` 裸 64 hex + timestamp + nonce；UA 固定 `walnut-miniapp`、`x-device-id` 与 AT 绑定、跳过 signTicket；双因子 HKDF 与 admin 同口径）。旧 `signKey` 退役（40112；`/sign/miniapp/key` 40122）；`sessionKey` 随 ACCESS 加密落盘、`exportKey` 独立内存；`onHide` 丢内存引用。**storage**：`.bak` last-known-good 自动恢复 + `.anchor`、30 天 rotate → reencryptAll → retire、`onHide` 零化、`sealRecordSync`。**auth P2**：MFA 要求轮换 RT、`restore()` 移除、`SessionEndReason`、refresh timeout 已落地；**error P2**：40118 锁定页、40119 `StepUpPort` 指引页（不采集验证码）、40100 `business`、notify 3s 去重。构建：`--minify` 后主包 **1357.7 / 2048 KB**；单测 **66 files / 665**；`test:runtime` 4/7 files / 15/25（MCPCore 缺 `wx.getRandomValues` + 旧 mock；非门禁）。**未做**：真实微信 DevTools / 真机 / 真实后端全链 E2E；字段加密 v1 通用 transform 未接（仅 `/aes-key` 信封）；R1b 后 shared 端点默认无 app 授权；miniapp 录屏仍未录。详见 [Round6 实现摘要](/content/shared/sign)。

> **2026-12-20 Round7 追记（已落地）**：miniapp 全部签名请求发 **Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 含 UA / `ticketId`；wire body SHA-256；匿名 `anon:req` / 双因子）；**一次性 step-up ticket**（step-up 页 → `/security/sensitive/verify` → `X-Sign-Ticket`）；**响应验签**（默认 enforce；失败 `40099 / response-signature` 不清态 / 不重试）；**R2-B**：握手识别 `previousChallenge`，旧钥丢失尝试自动 `reset` **最多一次**（仅 fresh-login 生效；miniapp 无内联入口；未 E2E 验证）；reset 端点免签 / 不进通用 step-up（F2）；旧 `wechat-sign.ts` / `WALNUT_MINI_SIGN_KEY` / `MiniAppSignChannelUnavailableError` 已删。**真实 DevTools**：最终 `b6c56772` **run-4 8/8、v2 10/10**（`responseSigned=0` 未命中白名单 = 边界）；`8e887ca5` 8/8、`73941b00` 8/8 v2 10/10；**ticket run-7 PASS**（改密 40119→verify TOTP→ticket→重放成功；40119=4、v2 16 signed、审计 challenge_issued→ticket_issued→ticket_consumed）；**小程序真实录屏 48.00s** 已入 [Round7 流程媒体](/content/shared/sign)（`8e887ca5` 基线，未重录）；R2-B reset 真实端 E2E 未跑；OTP-only app 用户改密 40000 `noVerifyMethodAvailable` gap 记录。详见 [Round7 实现摘要](/content/shared/sign)。
>
> **2026-12-20 Round12 追记（v3 已接，默认 `off`；工作区 WIP，未提交）**：**Round11 已补** R2-B 恢复页 + 按 `sessionKey` 的自动 reset 闸门（上方「无内联入口 / 未 E2E」已被 Round11/12 取代）。**Round12 已接已登录 Sign v3**：纯 JS P-256（`@walnut/crypto-sdk/p256-purejs`）、`src/api/session-key/`（store / controller / transport）、`ensureRegistered(sid)`、40125–40129 自愈、响应签 v2 上下文；消费 `@walnut/session-key-sdk`。读数：75 files / 745 tests；runtime 9 files / 30 tests（真实编译产物 + 模拟 wx，含 `session-key-v3.spec.ts` 3 例；PoP / v3 由 Node OpenSSL 独立验签）；主包 1487.9 KB / 2048 KB（+91.9 KB）。**Round12 真机基线（v3 前、HEAD `8fb49160`）**：真实微信开发者工具 + 真后端走通 R2-B 全链（旧钥丢失 → 40113 → 40119 → 内联 MFA → reset → 首次登记 → done；**暖会话 40113 后未自动跳恢复页**，资料页显式入口可完成；task-105 修复中）；**`wv build --minify` 压缩产物在 DevTools boot 失败**（`TypeError: e is not a function`，根因未定，task-105 修复中；`build:weapp` 未压缩可跑）。**未验**：v3 后真实 DevTools / 真机、冷启动 / 静默重登、压缩产物真实微信客户端影响；review 7 项中 5 项已修（V3R-01 服务端 / 03 / 04 / 05 / 07），V3R-02 请求层 / admin、V3R-06、V3R-01 客户端 helper 在途（task-110）；`SIGN_V3_MODE` 未切 `required`。详见 [Round12 验证快照](../monorepo/round12-v3-preauth-validation.md) 与 [ADR 0055](../adr/0055-session-p256-v3-request-signing.md)。

## 0. 定位与边界

- **一个载体一份客户端**：`@walnut/miniapp` 是小程序唯一客户端；不按 realm 拆成两个小程序，
  也不复制 admin 的业务面。
- **clientType 是 `miniapp`**：它是载体传输形态；realm 由账号决定。K7c 起管理员账号可登录
  （OTP + MFA），app 账号仍走 app realm；登录页不提供 realm 选择器。
- **管理员账号路径**：管理员账号在小程序可走「OTP → TOTP / 备用码 MFA → admin realm 会话」或
  统一 OPAQUE（`opaqueClient:true`，同样须满足 MFA 义务）；未完成 MFA 时业务端点 40115，不进入业务页。
  **小程序没有 TOTP 首绑 UI**：尚未绑定 MFA（`mfaSetup=false`）的管理员登录后会提示先去 admin-web
  完成绑定，不进入业务页。旧 app 密码已移除；仅 `opaque-v1` 可按 OPAQUE 读取。
- **MFA 页**：MFA 页与服务端允许集都已落地（K7c），只负责已绑定后的第二因子验证；
  TOTP 首绑仍需在 admin-web 完成。登录页的「管理端账号请使用 admin 端登录」阻断提示
  已随管理员登录放开删除。
- **页面集合构建期固定**：`app.json` 的 `pages` / `tabBar` 必须编译期声明；新增扫码页必须进
  `src/app-page-registry.ts`，运行期只能投影顺序 / 文案 / 图标 / 可见性，不能注册新页面。
- **admin-mobile 已移除**：管理员手机端的正式载体是 `mobile-app` 与小程序自身；`admin-mobile`
  已随 K7c 完全删除，不保留兼容层，也不作为小程序管理员的替代路径。
- **不做**：微信高级生态（开放平台网站应用 / Web OAuth / 手机号快速验证 / 微信扫码登录）；
  app realm 会话确认 admin realm 票（跨 realm 不打开；中立票 + 同域确认允许 app 会话确认
  app 域票，不改变跨 realm 禁止）；用小程序绕过服务端 CAP / Sign / 设备链；登录页让用户选 realm；
  用纯 JS OPAQUE 兜底或免 CAP 代替 WXWebAssembly 标准链路（真机兼容性问题按策略回滚处置）。

## 1. 现状基线（代码证据）

| 能力         | 现状                                                                                                                                                                                                                                                                                                                                                                              | 主要证据                                                                                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 框架         | weapp-vite 7 + wevu + Vue SFC（无 vDOM）；Wot UI + Tailwind 4；Taro 已退场                                                                                                                                                                                                                                                                                                        | `apps/miniapp`、`apps/miniapp/AGENTS.md`                                                                                                               |
| 页面与 tab   | `src/app-page-registry.ts` 是构建期页面真源：tab 成员、普通页与隐藏登录页；`defineAppJson` 由 registry 生成                                                                                                                                                                                                                                                                       | `apps/miniapp/src/app-page-registry.ts`                                                                                                                |
| 登录方式     | 手机 / 邮箱 OTP 主卡片 + **统一 OPAQUE 密码登录 / 设置 / 修改**（`opaqueClient:true`，WXWebAssembly 全量上线）；基础 openid 登录仅在能力探测开启 + 本地开关允许时渲染，默认不显示；协议勾选；旧 app 密码登录 / 页面 / API 已移除；**标准 CAP 采用 `capSolver:'cap-wx'`**                                                                                                          | `apps/miniapp/src/pages/login/index.vue`、`apps/miniapp/src/api/otp.ts`、`apps/miniapp/src/assets/wasm`、`apps/miniapp/scripts/extract-wasm-assets.ts` |
| 当前登录边界 | 管理员账号经 OTP + MFA 或统一 OPAQUE（仍需 MFA 义务）登录后拿到 admin realm 会话；app 账号走 OTP / OPAQUE 进 app realm。未完成 MFA 时业务端点 40115；未绑定 MFA 的管理员会被引导先去 admin-web 首绑；登录页不再有「管理员端请用 admin」阻断提示；**miniapp CAP 等价例外与 2027 门禁已移除（例外登记表为空）；auth-request-origin guard 对原生载体豁免 servicewechat.com Referer** | `apps/miniapp/src/pages/login/index.vue`、[登录账号口径](../backend/permissions/login-account.md)、ADR 0044                                            |
| MFA          | **已落地**：TOTP / 备用码验证页，登录成功后按 AT realm 分流；40114 / 40115 / 40122 有明确失败态。服务端允许集随 K7c 放开                                                                                                                                                                                                                                                          | `apps/miniapp/src/pages/mfa`、`apps/miniapp/src/pages/login/post-login.ts`                                                                             |
| 会话与守卫   | token store 走 `storage-crypto` 加密适配层（Round 2 本地提交 `4770ca32`：AT/RT/signKey AES-256-GCM、独立密钥文件、sessionKey 只内存、fail-closed；未 push）；三层路由守卫；请求层复用 `@walnut/http`（ADR 0041）                                                                                                                                                                  | `apps/miniapp/src/utils/storage-crypto.ts`、`apps/miniapp/src/api/auth-token.ts`、`apps/miniapp/src/pages/login/guard.ts`                              |
| 扫码         | **已落地**：registry 含扫码页，PageShell 入口按统一 `GET /auth/capabilities` 的 `qr` 门控，相册兜底、确认页默认拒绝且不持 token；admin / app 会话按中立票 + 同域矩阵确认（app 会话可确认 app 票、跨域 40054）；DevTools automator 已覆盖 mock 扫码 → 确认页                                                                                                                       | `apps/miniapp/src/app-page-registry.ts`、`apps/miniapp/src/pages/scan/entry.ts`、[全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)      |
| 工程门禁     | lint / types / unit / `test:runtime` / `test:weapp`（automator）/ build / size / boundaries                                                                                                                                                                                                                                                                                       | `apps/miniapp/package.json`、`apps/miniapp/AGENTS.md`                                                                                                  |
| 验收现状     | 框架迁移与 L1 联调已完成（DevTools / 真实后端取数）；MFA / 扫码客户端 UI 自动化已绿；**2026-12-17 最终验证**：unit 530、production build 主包 1.67 MB、真后端 auth-wasm e2e 1/1（41.46s、0 console errors）、automator 9 截图（含资料年龄 / 设密 / 改密 / MFA 边界）；真机相机 / 相册 / 原生扫码 UI / 权限弹窗与 iOS / Android 兼容性仍待人工                                     | [小程序路线图（计划口径）](../plans/miniapp-roadmap.md)、[spike 记录](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)                              |

## 2. 阶段

### R1 · 登录与页面基座收口（已完成，自动化）

- **目标**：小程序在 weapp-vite / wevu 上稳定运行，登录（OTP / 密码 / 可选 openid）与页面守卫闭环，
  动态菜单只在固定页面集合内投影。
- **范围**：
  - 框架迁移与 Taro 退场；
  - page registry、custom-tab-bar、菜单投影；
  - OTP / 密码登录、可选 openid、协议勾选、错误文案与 i18n；
  - token store、三层守卫、刷新与登出；
  - `test:runtime` / `test:weapp` 门禁。
- **依赖**：B2 服务端 OTP、B4 服务端密码、`@walnut/http` 上收（ADR 0041）。
- **验收**：L0 门禁全绿；登录 → token → 守卫 → 刷新闭环；openid 入口只在开关开启时出现；
  无 `getPhoneNumber` / OPAQUE 必败表单；DevTools / 真机冒烟留证。R1 当时还验收了「管理员账号
  被 40137 拒绝」——该边界已由 K7c 放开，不再是现役行为。
- **状态**：已完成（自动化）。框架迁移与 L1 联调已留痕；B3 / B4 的真机 / runtime 证据仍待补。

### R2 · 管理员登录、MFA 与扫码确认（已完成；历史批次已提交）

- **目标**：小程序支持「管理员账号 OTP + MFA 登录 → 成为 admin realm 客户端 →
  扫 admin-web 二维码 → 确认」。这是小程序作为 admin-web 确认端的唯一路径；
  客户端 UI 与服务端允许集都已落地（K7c）。
- **范围**：
  - **MFA 页（已完成）**：TOTP / 备用码验证页；管理员 OTP 通过后必须先完成 MFA，
    未完成时业务端点 40115；服务端允许集已放开。
  - **管理员登录（已完成）**：管理员账号走 OTP + MFA → admin realm；app 账号仍走 OTP / 密码 → app realm。
    登录页不出现 realm 选择器；「管理端账号请使用 admin 端」的阻断提示已删除。
    首绑 MFA 需在 admin-web 完成，小程序只做已绑定后的第二因子验证。
  - **管理员密码边界**：**2026-12-16 新波次已全量上线（ADR 0043 / 0044）**：旧 app 密码入口已移除；
    小程序经 WXWebAssembly 适配接入统一 OPAQUE（`opaqueClient:true`，密码登录 / 设置 / 修改 UI + 强度
    检查）与标准 CAP（`capSolver:'cap-wx'`）；CAP 等价例外 / 2027 门禁已移除（例外登记表为空）；
    DevTools 闭环通过，iOS / Android 真机兼容性清单仍待人工。
  - **扫码页（已完成）**：registry 已增加扫码页（非 tab），从首页 / 我的进入；
    优先相机扫码，**相册选图兜底**（相机不可用 / 无障碍场景）；相册来源只用于链路可用性，
    不作为安全判据。服务端允许集与 admin realm 已放开。
  - **确认链**：解析 `walnut-admin://auth/qr#t=`，调 `scan` → 展示服务端白名单字段 →
    显式 `confirm` / `deny`；确认页默认焦点「拒绝」，不持有 Web AT / RT / sessionKey，
    ticket 只存内存；严格按票的 `targetRealm` / `allowedRealms` 同域确认（admin 会话确认 admin 票，
    app 会话确认 app 票，跨 realm `40054`；旧 v1 票 admin-only fail-safe）。
  - **入口开关**：受服务端开关控制，关闭时隐藏并返回 50301。
  - **admin-mobile 边界**：`admin-mobile` 已随 K7c 删除，无兼容层；小程序管理员不再依赖该载体。
- **依赖**：K7a / K7b / K7c 已完成（K7c 自动化；DevTools automator 10/10 含扫码 mock；真机相机 / 相册待人工）；客户端 MFA / 扫码 UI 已完成；
  Q1 / Q2 扫码端点与 Web 登录已完成；小程序 `wx.scanCode` / 相册 API 与隐私说明。
- **验收**：真机 / DevTools：管理员 OTP → MFA → admin realm 会话；未完成 MFA 进不了业务端点；
  扫码 → 确认 → Web exchange 全链；确认端响应不含 token；app 账号尝试确认被拒绝；
  相册兜底可用且有提示；ticket 不进 URL / storage / 日志；开关关闭时入口不可见。
- **状态**：已完成（自动化；DevTools automator 2026-12-14 快照 10/10 含扫码 mock；真机相机 / 相册 / 原生扫码 UI / 权限弹窗待人工）。客户端 MFA / 扫码确认 UI 与服务端允许集都已落地。

### R3 · 后端模块与规模化（登记）

- **目标**：小程序导航 / 菜单从「借用 web 菜单表」升级为独立数据模型，并补齐发布与规模化能力。
- **范围（候选）**：小程序后端 module（导航 / 版本 / 灰度表与接口）、多端菜单统一形状、
  体验版 / 预览码 CI、分包与体积预算、启动性能与监控、灰度回滚。
- **依赖**：现有菜单投影不够用、小程序页面数量增长、发布流程需要自动化。
- **验收**：导航配置可灰度、可回滚；页面集合仍构建期固定；共享层改动不回归其它载体。
- **状态**：登记。R2 的扫码页不依赖该模块，可先落地。

## 3. 暂缓与触发条件

| 项                             | 处置                             | 触发条件 / 说明                                                                                                                                                                                                                                                                             |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 管理员账号登录后确认 admin-web | 已完成（K7c）                    | 服务端允许集已放开；admin 会话可确认 admin 票，app 会话按同域矩阵确认 app 票 / 拒绝跨域                                                                                                                                                                                                     |
| 管理员 OPAQUE / 密码入口       | 已全量上线（WXWebAssembly 适配） | 旧 app 密码已完成硬切移除；miniapp 具备 `opaqueClient:true`，统一 OPAQUE 登录 / 密码设置与修改 UI 已落地；仅 `opaque-v1` 可按 OPAQUE 读取，旧格式识别已移除；iOS / Android 真机兼容性待人工                                                                                                 |
| 标准 CAP（miniapp）            | 已全量上线（`cap-wx`）           | WXWebAssembly 适配标准 CAP（`capSolver:'cap-wx'`）与统一 OPAQUE；CAP 等价例外、2027-12-31 硬门禁 / env / overrides 已移除，例外登记表为空；迁移 179360；DevTools 闭环通过，iOS / Android 真机与低版本基础库待人工（ADR 0044 / [spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)） |
| Q-App（app realm Web 扫码）    | 已由中立 QR 覆盖（2026-12-16）   | 不新建 app 专属 Web 站点；admin-web 双 realm + 中立票 + 同域确认已落地，app 会话可确认 app 域票，跨 realm 仍拒绝；旧 v1 票 admin-only fail-safe                                                                                                                                             |
| 相册扫码作为安全依据           | 不做                             | 相册来源是弱信号，只能做无障碍 / 相机不可用兜底；安全仍靠 ticket 绑定、短 TTL、一次性与显式确认                                                                                                                                                                                             |
| 微信高级生态                   | 已取消                           | 不恢复；基础 openid 保留，默认开关控制                                                                                                                                                                                                                                                      |
| 小程序后端独立 module          | 登记                             | 现有菜单投影与 registry 无法满足配置需求时                                                                                                                                                                                                                                                  |
| 端侧安全存储                   | 已提交（本地分支，未 push）      | AES-256-GCM + 独立密钥文件 + fail-closed（Round 2 本地提交 `4770ca32`，AU-12）；残余风险为防 storage 快照的纵深防御，不是 OS Keystore                                                                                                                                                       |
| 生产 app realm Web 站点        | 暂缓                             | 产品明确 C 端 Web 需求；ADR 0043 复用 admin-web 承载 app realm，不建独立 app Web 站点                                                                                                                                                                                                       |
| admin-mobile 作为管理员载体    | 已移除（K7c）                    | 统一 `mobile-app`；admin-mobile 完全删除，不做兼容层 / 老会话兼容                                                                                                                                                                                                                           |
| 登录页选择 realm               | 不做                             | realm 由账号决定；客户端不得按本地开关或页面选项改 realm                                                                                                                                                                                                                                    |

## 4. 未决决策

1. **K7c 的设备可信度 / 审计口径（已落地，待真机复核）**：管理员账号登录小程序后，设备已验证、
   标准 CAP（`cap-wx`）、签名通道与审计标签与 admin-web / mobile-app 对齐；MFA 前置是硬条件。
   **2026-12-16 最终**：CAP 等价门禁与 2027 门禁已随 WXWebAssembly 全量上线移除（例外登记表为空），
   DevTools 闭环通过；iOS / Android 真机兼容性仍待人工复核（ADR 0044）。
2. **管理员账号在小程序的密码边界（已决并已全量上线，2026-12-16）**：旧 app 密码入口已移除；
   统一 OPAQUE（`opaqueClient:true`）与标准 CAP（`cap-wx`）已全量上线，密码登录 / 设置 / 修改 UI +
   强度检查落地；仅 `opaque-v1` 可按 OPAQUE 读取；真机兼容性问题按策略回滚处置，不恢复纯 JS 兜底 /
   免 CAP（ADR 0043 / 0044）。
3. **扫码来源策略**：`wx.scanCode` 是否限制仅相机；相册兜底是否按风险策略关闭（无障碍与安全的取舍）。
4. **Q-App 的生产入口（已决并已实现，2026-12-16）**：不新建 app 专属 Web 站点；中立票 + 同域确认
   已在 admin-web 双 realm 下覆盖 app 域扫码，app 会话可确认 app 域票，跨 realm 仍拒绝。
5. **小程序后端 module 的时点**：R2 扫码页先用现有接口，独立 module 另立计划。
6. **MFA 页的产品形态（客户端已落地）**：TOTP 输入、备用码切换、错误重试与限流提示已实现；
   DevTools automator 交互自动化已绿（2026-12-14 快照 10/10），真机的交互与无障碍证据待补。
7. **WXWebAssembly 真机验证（待人工）**：DevTools 最终闭环已通过（unit 530、production build
   主包 1.67 MB、真后端 auth-wasm e2e 1/1 41.46s、0 console errors、9 截图）；真机
   （iOS / Android、低版本基础库、65 MiB 内存、耗时 / ANR、真实 HTTP）仍待人工兼容性检查；DevTools
   当前构建无 `selectComponent('.page-shell')`，QR 入口由能力声明 + 既有 mock 扫码页 automator 覆盖。
   结论保留在 [spike 记录](../plans/miniapp-wxwebassembly-cap-opaque-spike.md) 与 ADR 0044，不把
   DevTools 结果当作真机通过。
8. **记住我（已决，2026-12-16，O-10）**：保留既有加密保存口令行为，所有用户一致（admin realm 与后续在 admin-web / admin-desktop 登录的 app realm 普通用户），所有者明确接受残余风险；小程序仍只记用户名、不保存密码。不再称调研中 / 不定案。

## 5. 与其他文档的关系

- **共享大纲**：[路线图总览](./index.md)。
- **K7 设计**：[账号定 realm（K7）计划](../plans/auth-realm-from-account-plan.md)。
- **小程序计划口径**：[小程序路线图（计划）](../plans/miniapp-roadmap.md)（迁移与批次，不是本页替代）。
- **实施计划**：[mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md)。
- **Auth 路线图**：[权限与认证（Auth）](./auth.md)。
- **执行顺序**：[Auth 全链路交付路线图](../plans/auth-full-chain-delivery-roadmap.md)。
- **扫码安全边界**：[扫码抗截图 / 抗翻拍调研](../industry-research/qr-screenshot-photo-protection-research.md)。
- **多端选型**：[ADR 0039](../adr/0039-multi-end-client-selection.md)。
- **2026-12-16 决策**：[ADR 0043 realm 能力矩阵与统一 OPAQUE](../adr/0043-auth-realm-capability-unification-and-unified-opaque.md) ｜
  [ADR 0044 原生 CAP 与小程序 WX 门禁](../adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md) ｜
  [WXWebAssembly spike](../plans/miniapp-wxwebassembly-cap-opaque-spike.md)。
- **本端开发约束**：仓库内 `apps/miniapp/AGENTS.md`。
- **客户端共享 SDK**：[四端客户端 JSSDK 路线图](./client-sdk.md) ｜
  [日志与可观测 SDK 路线图](./logging-sdk.md)。miniapp 只可消费 `platform-any`；认证 A1 是三端消费者之一，
  日志先接平台实时日志兜底（L4），包体预算与真机门禁不放松；Round5 审计 / 打包 / 覆盖见 [审计摘要](/content/shared/sign)；Round6 见 [实现摘要](/content/shared/sign)。
