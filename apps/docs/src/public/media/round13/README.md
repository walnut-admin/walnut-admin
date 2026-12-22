# Round13 影像归档 · `media/round13`

本目录是 [错误码影像归档](/content/errors/evidence) 与 [认证流程](/content/flows/auth-login) / [设备禁用流程](/content/flows/device-banned) 引用的真实截图。入口索引：`index.json`（schema `round13-evidence-v1`；**169 items / 76 码**；`source`: `real` 100 / `injected-response` 62 / `page-render` 4 / `real-tampered` 3；item 带派生 `type: image | video | capture`，当前无 video item）。

**采集时点与口径（as-of `ee441cac1`）**：`index.json` 的 `commit` 为 `ee441cac1`、`generatedAt` 为 `2026-12-21T03:25:01Z`，早于审计时点 HEAD `eaf043240`（文档落盘时 HEAD `32112f3e7`）—— 它是媒体采集时点的快照，不代表当前 HEAD 的复测；Round16 审计只核对文件存在与 docs 引用，未重算 hash。**「68 个有 UI 生产码全部已采」只对 Web 成立**：Web 68 个 UI 生产码全部有索引证据，且已全部 docs 内嵌（32 个 toast 码见 [Web toast 证据](/content/errors/evidence-web-toasts)；`40099` / 40127 / 40128 与 v3 自愈见 [v3-only 错误码证据](/content/errors/evidence-v3)）。Desktop 逐码直采 **0**（docs 的 `web-desktop` 图为共享构建推断）；miniapp 真采 6 码（5 个 UI 码 + `40119` 变体）、mobile 真采 5 码，UI 各缺 **61** —— 见 [四端证据缺口](/content/errors/evidence-native) 与 `/media/round16/native-gaps.{json,tsv}`。

**孤儿媒体归零（Round16 审计）**：审计时本目录有 38 个文件未被任何 docs 页面引用（29 张 toast + 4 个 v3 `captures/*.json` + 2 张 40099 真图 + 1 张 40125 修复前图 + 2 张 `login-v3` 自愈图）；补链后 0 个未引用，36 个未嵌 item + 4 个部分未嵌 item 均归零（`0` 为扫描口径：所有 `/media/round13/**` 文件均有 docs 引用）。`v3-login-network.json` 不在 `index.json` 内，但被 [影像归档](/content/errors/evidence#web-v3) 引用。

**40129 与统计口径**：`40129` 是 reserved（contract 保留枚举与异常类、server 无 emit 路径；`X-Sign-Version: 2` 实测 `40112`），不是 production。权威口径为 `90 = 1 success + 78 production + 10 drill-only + 1 reserved`（`production` 79 含 `20000` 成功）；`error-matrix.json` artifact 若把 `40129` 记作 production（合计 80），以 resolver `stats.evidence` 与矩阵行内 `reserved` 为准。

## 目录

```
round13/
  index.json                          # 机器索引：code / surface / behavior / files / sha256 / status / sourceRun
  web-desktop/{flows,errors}/...      # Web+Desktop 共用 admin 构建（Desktop 壳证据标 desktop-shell-*）
  web-desktop/captures/...            # 后续⑧ v3 network capture 证据（JSON：请求头子集 + 响应壳 + 响应签头）
  miniapp/{flows,errors}/...          # WeChat DevTools 真构建 + 真后端
  mobile/{flows,errors}/...           # Android AVD 真 APK + 真后端
```

文件名规则：`<surface>/<flows|errors>/<code-or-flow>/<step>.png`（全小写 / 连字符 / 无中文）。

## 证据口径

| 状态           | 含义                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `captured`     | 真实运行端截图（Playwright / Electron / WeChat DevTools / Android AVD）；文中有来源 run                                  |
| `not-captured` | 本轮未采集（列 [未采集清单](/content/errors/evidence#gaps)，给原因 / 替代证据，**不伪造 UI**）                           |
| `drill-only`   | 无生产 throw 的 10 个码（`40100 40110 40402 40600 40666 40800 50003 50303 50400 50500`）只经 ErrorMap 演练，不建 UI 影像 |

- `source` 标注（每个 item）：`real` = 真实触发（DB/缓存/服务端守卫 / 真实 Policy Center 开启 QR·deviceLogin 后的入口与等待态 / 后续⑤ 的 WebAuthn 虚拟认证器、QR 跨端成功、邮箱 OTP 登录 / 后续⑦ 的忘记密码完整重置 / 后续⑧ 的 v3 真端与真实错误码网络证据）；`injected-response` = 仅用 Playwright `page.route` 把真实请求的响应换成 canonical 错误壳（request → error-presentation → UI 链路真实：32 个 toast 码、5 个 not-allowed 触发链、后续③ 的 QR/设备登录 15 码、会话终态 5 码、`40605` 自愈失败）；`page-render` = 合法 `?type=` 页面直达（4 张 `/not-allowed`）；`real-tampered` = 后续⑧ 真实 v3 签名响应在传输中被测试代理改 body / 去响应签头 → 客户端真实验签 40099（**不是** canonical 注入；仅 2 张 toast 图 + 1 条 network item）。**后续⑦ 的会话终态 5 码**错误仍是 canonical 注入（`source: injected-response`），但 socket 通道真实（去 stub / 不阻断 `/socket/**`），并在 capture-log 记录 `force:quit` 帧。
- `not-allowed` 的 4 张图是**页面渲染**（合法受控 `?type=` 直达，`page-render`）；后续①另采 5 个**触发链** `errors/not-allowed-chain-*.png`（真实列表请求注入 40601/40602/40603/40604/40608 → 应用自己 `onForbidden → notAllowedType`，`source: injected-response`）。
- 无 UI 变化的码（`40117` 成功路径、`40125–29` 自愈等）用网络序列 / 行为说明；不伪造弹层。
- **后续③ 新增 28 items**（`round13-media-final-web`，`apps/e2e/tests/media/round13-media-final.spec.ts`）：真实 Policy Center PATCH 临时开启 `app.auth.qrcode` / `app.auth.deviceLogin`（采后恢复）→ QR 登录 tab + 二维码、桌面端一键登录入口 / 等待态（3 个 `real`）；QR 登录发起端 40050–40052、QR 确认页 40050–40057、设备登录 40060–40066 + 40109、会话终态 banner 40109/40121/40123/40124/40127、`40605` 自愈失败（25 个 `injected-response`）。**40064–40066 的自然产生方是桌面端密钥登记 / 确认签名**，Web 图是对真实 create 请求的注入，不声称自然触发。
- **P3 旧图已重采（后续⑤）**：`c1ca9415` 修 `/system/user` 表头 raw key（F3）与 native `40118` 英文 `Account Locked`（F4）后，后续⑤已重采：32 张 Web toast 图（表头=「角色数量」，`round13-media-recapture-web`；同批 not-allowed 触发链 / 40114 / 40115 / 登录入口一并刷新）、miniapp `40118`（`round13-media-recapture-miniapp`，`mfa` / `step-up` 一并重采）与 mobile `40118` / `40115`（`round13-media-recapture-mobile`）——当前 `40118` 图均显示中文兜底「账号已被锁定，请先解锁账号后再继续操作。」。重采细节（含 miniapp 需清 DevTools compile cache、miniapp 构建需带 `VITE_MINIAPP_API_BASE_URL`）见 [影像归档 · F3/F4](/content/errors/evidence#findings) 与 `round13-media-authflows-report.md`。
- **后续⑤ 剩余认证流程（14 个新 item，全部 `source: real`，`round13-media-auth-web`）**：WebAuthn 注册 → 验证登录 5 张、QR 跨端成功登录 6 张（发起端 Web 拿真票 + 第二设备上下文的已登录 Web 确认端点「确认登录」→ 发起端 `APPROVED` 态「已确认：{account}」+ 显式点「进入管理后台」→ exchange → 新设备真实 MFA `/mfa-verified` → TOTP → 首页）、邮箱 OTP 登录 3 张。验证码只从测试库 Redis 读入内存（不入日志/截图）；邮箱用 `example.test` 保留域且 `EMAIL_HOST` 指向本地不可达端口（不发真实邮件）；测试账号 finally 删除。**忘记密码 → OPAQUE 重置未采**（采集脚本在 OTP 登录后登出步骤受阻；入口弹窗图已采）。详见 [影像归档 · 后续⑤](/content/errors/evidence#web-auth)。
- **后续⑦ 忘记密码完整重置 + F5 去 stub 重采（7 个新 item，全部 `source: real`，`round13-media-auth2-web`；会话终态 5 码刷新，`round13-media-final2-web`）**：忘记密码 7 张（匿名入口 → 填邮箱 → 真实 `forget/send` 20000 → 新口令 + Redis 真码 → `forget/start` + `finish` 20000 → 新口令登录 → `/mfa-verified` → TOTP → 首页；等待 60s 冷却未绕过限流，`EMAIL_HOST=127.0.0.1:1` 不发真实邮件，测试账号 finally 删除）；会话终态 5 码删掉 WebSocket stub / 阻断，在真实 socket.io 连接下 `40109` / `40121` 收到 `force:quit` 后 code-specific banner 不被覆盖（`40123/40124/40127` 复核不受影响）。详见 [影像归档 · 后续⑦](/content/errors/evidence#web-auth2)。

- **后续⑧ v3-only 真端 + 缺失错误码证据（23 个新 item，`round14-v3-web`）**：`apps/e2e/tests/media/round14-media-v3.spec.ts`（真实 UI / v3 网络，6 用例）+ `apps/e2e/scripts/round14-v3/probe-v3-errors.ts`（真实 backend + 真实 v3/v3-pre 签名，API 探针 35 场景）。6 张 `real` 流程/自愈图（v3 登录 / MFA / 首页 / 40126·40113 自愈后 / 40125 preauth 自愈后首页 / **F-V3-1 修复后 40125 自愈后**）+ 2 张 `40099` response-signature 真图（`real-tampered`）+ 真图 `40127-key-state-revoked-real.png`（真实 `state=revoked` → `/auth` banner）、`40128-challenge-invalid-real.png`（真实 `challenge_invalid` → toast）+ 修复前 `40125-no-session-key-not-healed.png`（保留作 F-V3-1 证据）+ 12 条 `network` 证据（`web-desktop/captures/v3-*.json`，含 `v3-40128-network.json`）。新覆盖 40112 / 40113 / 40125 / 40126 / 40101 / 40120 6 码（→ 76 码）。**40129 reserved 不产生**（`X-Sign-Version: 2` → 40112），不建 captured item。**F-V3-1 已修（ee441cac1）并真验**：40125 `no_session_key` → reconcile → 重新登记 → 重放 20000（无 toast）；40128 真实 `challenge_invalid` → toast 已真采。详见 [影像归档 · 后续⑧](/content/errors/evidence#web-v3)。

## 脱敏

- 不出现：AT/RT/ticket/challengeId、密码、验证码、真实邮箱 / 手机、完整 deviceId、密钥、内网 IP。
- 截图里只出现测试账号（root/admin）与种子测试数据；mobile 登录页主截图（`01-login-page.png`）的测试占位号码（`13800138000`）已用同色块遮盖并标注「已脱敏」；`mobile/errors/40102-revoked-userKickOther-banner.png` 中该测试占位号码可见（公开测试号、非真实 PII）。后续③ 新增的 QR / 设备登录登录页截图右上角「演示凭据」弹层已用 `media/redact-web.py` 同位置遮盖；QR 确认页无弹层、无真实票据（`#t=` 为占位票）。
- `capture-log*.json`（在 `verification-artifacts/.../media/raw/**`，不入文档站）只记 envelope `code` / `msg` / 白名单 `meta` 与界面文案；不记 headers / cookie / 请求体 / ticket / intent / verifier。后续③ 每个用例单独一份 `capture-log-final-*.json`（失败重启 worker 不互覆盖）；后续⑦ 会话终态追加 `kind: socket` 事件（URL、`socket.connected`、`force:quit` 帧事件名 + strategy，不记 socket 认证载荷 / token）。后续⑦ 忘记密码 5 张 `/auth` 截图与真实 socket 重采的 5 张 banner 均由 `media/redact-web.py` 遮盖「演示凭据」弹层。
- 重新导出前请对图片做人工复核 + `grep` 敏感模式（`Bearer `、`eyJ`、`x-refresh-token` 等）；原 HAR / trace 留本机。

## 重新采集（可复跑）

```powershell
# 0) 前提：pnpm setup-env；pnpm build；pnpm walnut build:stage；pnpm --filter @walnut/server build:stage；
#    数据栈（5433/6380）已起。
# 1) Web+Desktop（default profile：restore baseline → 起 3001/4173 → 采集 → 关服务；约 5–8 分钟）
cd apps\e2e
node scripts/run.ts --project=media          # 输出 verification-artifacts/2026-12-22-round13/media/raw/web

# 1b) 后续① Web 扩覆盖（32 toast 注入 / 5 not-allowed 触发链 / 40114 / 40115 / 登录入口；约 3 分钟）
$env:E2E_MEDIA_CAPTURE='1'
node scripts/run.ts --project=media tests/media/round13-media-expansion.spec.ts

# 1c) 后续③ 剩余 21 UI 码（真实开启 QR/deviceLogin + 注入；约 5–7 分钟；跑完恢复开关）
$env:E2E_MEDIA_CAPTURE='1'
node scripts/run.ts --project=media tests/media/round13-media-final.spec.ts
# 1c-2) 后续⑦ 去 stub 重跑会话终态 5 码（真实 socket；先 pnpm walnut build:stage 含 F5）：
node scripts/run.ts --project=media tests/media/round13-media-final.spec.ts -g "会话终态"

# 1e) 后续⑦ 忘记密码完整重置（匿名）；需 EMAIL_HOST/PORT 指向本地不可达端口；约 1.5 分钟（含 60s 冷却）：
$env:EMAIL_HOST='127.0.0.1'; $env:EMAIL_PORT='1'
node scripts/run.ts --project=media tests/media/round13-media-auth.spec.ts -g "忘记密码"

# 1d) 脱敏（登录页演示凭据弹层；新增 QR / 设备登录登录页图已列入 media/redact-web.py）
python verification-artifacts\2026-12-22-round13\media\redact-web.py

# 1f) 后续⑧ v3-only 真端（登录/MFA 重采 + 自愈 + 40099/40127/40128 + F-V3-1 复验；约 3 分钟）：
$env:E2E_MEDIA_CAPTURE='1'
node scripts/run.ts --project=media tests/media/round14-media-v3.spec.ts
# 1g) 后续⑧ v3 错误码 API 探针（从仓库根运行；需 3001 已起：先手动起带 e2e env 的 backend）：
node apps/e2e/scripts/round14-v3/start-backend-with-e2e-env.ts   # 另一终端；或让 media run 的 webServer 起
node apps/e2e/scripts/round14-v3/probe-v3-errors.ts              # → verification-artifacts/.../v3-e2e/probe-v3-errors.json
node apps/e2e/scripts/round14-v3/curate-v3-evidence.ts           # raw → public（只拷本批清单，不做全量 curate）

# 2) miniapp（先起 3001 后端 + 微信开发者工具 automator 9421，连着本仓 miniapp 构建）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/capture-miniapp.ts
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/capture-miniapp-expansion.ts  # 后续①：40118 / 40115 / 40119

# 3) mobile（AVD emulator-5554 已起、app-debug.apk 已安装、3001 已起）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/capture-mobile.ts
node_modules\.bin\jiti.cmd apps/e2e\scripts\round13-media\capture-mobile-expansion.ts  # 后续①：40118 / 40115

# 4) 策展（raw → public，含 capture-log-final-* 拷到 artifacts）→ 索引（校验文件存在 / sha256 / 覆盖矩阵）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/curate-media.ts
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/build-media-index.ts

# 5) 90 码 × 三端矩阵重生成（改 error-presentation 后）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/generate-error-matrix.ts
```

脚本：`apps/e2e/tests/media/{round13-media,round13-media-expansion,round13-media-final,round13-media-auth,round14-media-v3}.spec.ts`（Playwright project `media`，仅在 `--project=media` 时注册，常规 run 不加载）、`apps/e2e/scripts/round13-media/{capture-miniapp,capture-miniapp-expansion,capture-mobile,capture-mobile-expansion,curate-media,build-media-index,generate-error-matrix}.ts`、`apps/e2e/scripts/round14-v3/{probe-v3-errors,curate-v3-evidence,reset-runtime,start-backend-with-e2e-env}.ts`。

来源 run：`round14-v3-web`（后续⑧：v3-only 真端登录/MFA/首页重采 + 40126/40113 自愈 + 40099/40127 真实失败 + `probe-v3-errors.ts` 35 场景（含 40101/40120/40111/42900）；`round14-media-v3.spec.ts` + `apps/e2e/scripts/round14-v3/`）、`round13-media-web`（真实 stage 栈 3001/4173）、`round13-media-miniapp`（DevTools 9421）、`round13-media-mobile`（AVD emulator-5554 + WebView CDP）、`round13-media-expansion-web` / `round13-media-expansion-miniapp` / `round13-media-expansion-mobile`（扩覆盖首采）、**`round13-media-recapture-web` / `round13-media-recapture-miniapp` / `round13-media-recapture-mobile`（后续⑤ P3 生效后重采：32 toast + 同批 Web 扩覆盖 / 40118 + 40115 + 40119 / 40118 + 40115）**、`round13-media-final-web`（真实 Policy Center 开启 QR / deviceLogin + canonical 注入 + 40605 自愈失败 + 会话终态 banner 首采）、**`round13-media-auth-web`（后续⑤：WebAuthn / QR 跨端成功 / 邮箱 OTP；admin 构建为 2ad0d636 clean HEAD，不含 57c853cb 的 F5/F6）**、**`round13-media-auth2-web`（后续⑦：独立匿名忘记密码完整重置 7 张 + 邮箱 OTP 登录回归；admin `415ec00a` 重建含 57c853cb）**、**`round13-media-final2-web`（后续⑦：会话终态 5 码去 WebSocket stub 重采——真实 socket.io + 真实 `force:quit` 不覆盖 code-specific banner）**、`round12-v3-full`（Round12 真栈 Web/Desktop/miniapp/mobile 的登录 / MFA / 首页 / 签名恢复）。

## 未采（如实）

- 四端逐码缺口：Desktop 逐码直采 0（仅共享构建推断）；miniapp / mobile 各缺 61 个 UI 生产码；native v3-only 真端回归未验。清单、分组与 P0–P2 分层见 [四端证据缺口](/content/errors/evidence-native) 与 `/media/round16/native-gaps.json`。
- 视频 / GIF 未采（可选；`index.json` 的 item 已有派生 `type: image | video | capture`、`evidenceType` 与 `video` 字段但当前无 video item）。
- OAuth 成功回调（Google/GitHub/Gitee）、OTP 自动注册（app realm 新用户）、Desktop loopback 真握手 / Electron 原生确认框、native `40114`、mobile `40119` 未采（原因与替代证据见 [未采集清单](/content/errors/evidence#gaps)）。
- 后续⑧ 未采：`40011` / `40012` 换钥重签；`40101` / `40120` 仅 probe（浏览器 refresh 轮换竞态 40102 rotate）；`40129` reserved（不产生）；miniapp DevTools / mobile AVD 的 v3 真端回归（9421 / emulator-5554 未启动）。**忘记密码 → OPAQUE 重置** 已由后续⑦真采，不在此列。
- 后续⑤ / ⑦ 采集注记：① `round13-media-auth-web` 在 2ad0d636 的 clean admin 构建上采（04:23 构建；P3-second `57c853cb` 的 F5/F6/i18n 未含）；后续⑦重建 admin 后补采忘记密码 7 张并去 stub 重采会话终态 5 码，**40109/40121 已不再是 stub WebSocket 图**（真实 socket 下验证）；② miniapp 重采需同时 **清 DevTools compile cache** 并用 `VITE_MINIAPP_API_BASE_URL=http://127.0.0.1:3001/w/v1` 重建 dist，否则会命中旧编译缓存 / 占位域名（实测踩坑，见报告）；③ 后续③ 的 `POST /auth/qr/ticket` 首访 40129 回退注记保持不变；QR 成功用例用 `waitStableEnvelope` 跳过 40129 取最终响应。
