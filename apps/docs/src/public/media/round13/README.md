# Round13 影像归档 · `media/round13`

本目录是 [错误码影像归档](/content/errors/evidence) 与 [认证流程](/content/flows/auth-login) / [设备禁用流程](/content/flows/device-banned) 引用的真实截图。入口索引：`index.json`（schema `round13-evidence-v1`；当前 **97 items / 49 码**；`source`: `real` 56 / `injected-response` 37 / `page-render` 4）。

## 目录

```
round13/
  index.json                          # 机器索引：code / surface / behavior / files / sha256 / status / sourceRun
  web-desktop/{flows,errors}/...      # Web+Desktop 共用 admin 构建（Desktop 壳证据标 desktop-shell-*）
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

- `source` 标注（每个 item）：`real` = 真实触发（DB/缓存/服务端守卫）；`injected-response` = 仅用 Playwright `page.route` 把真实请求的响应换成 canonical 错误壳（request → error-presentation → UI 链路真实，含 32 个 toast 码与 5 个 not-allowed 触发链）；`page-render` = 合法 `?type=` 页面直达（4 张 `/not-allowed`）。
- `not-allowed` 的 4 张图是**页面渲染**（合法受控 `?type=` 直达，`page-render`）；后续①另采 5 个**触发链** `errors/not-allowed-chain-*.png`（真实列表请求注入 40601/40602/40603/40604/40608 → 应用自己 `onForbidden → notAllowedType`，`source: injected-response`）。
- 无 UI 变化的码（`40117` 成功路径、`40125–29` 自愈等）用网络序列 / 行为说明；不伪造弹层。

## 脱敏

- 不出现：AT/RT/ticket/challengeId、密码、验证码、真实邮箱 / 手机、完整 deviceId、密钥、内网 IP。
- 截图里只出现测试账号（root/admin）与种子测试数据；mobile 登录页主截图（`01-login-page.png`）的测试占位号码（`13800138000`）已用同色块遮盖并标注「已脱敏」；`mobile/errors/40102-revoked-userKickOther-banner.png` 中该测试占位号码可见（公开测试号、非真实 PII）。
- `capture-log.json`（在 `verification-artifacts/.../media/raw/**`，不入文档站）只记 envelope `code` / `msg` / 白名单 `meta` 与界面文案；不记 headers / cookie / 请求体 / token。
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

# 2) miniapp（先起 3001 后端 + 微信开发者工具 automator 9421，连着本仓 miniapp 构建）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/capture-miniapp.ts
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/capture-miniapp-expansion.ts  # 后续①：40118 / 40115 / 40119

# 3) mobile（AVD emulator-5554 已起、app-debug.apk 已安装、3001 已起）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/capture-mobile.ts
node_modules\.bin\jiti.cmd apps/e2e\scripts\round13-media\capture-mobile-expansion.ts  # 后续①：40118 / 40115

# 4) 策展 → 文档站 public + 索引（校验文件存在 / sha256 / 覆盖矩阵）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/build-media-index.ts

# 5) 90 码 × 三端矩阵重生成（改 error-presentation 后）
node_modules\.bin\jiti.cmd apps/e2e/scripts/round13-media/generate-error-matrix.ts
```

脚本：`apps/e2e/tests/media/{round13-media,round13-media-expansion}.spec.ts`（Playwright project `media`，仅在 `--project=media` 时注册，常规 run 不加载）、`apps/e2e/scripts/round13-media/{capture-miniapp,capture-miniapp-expansion,capture-mobile,capture-mobile-expansion,build-media-index,generate-error-matrix}.ts`。

来源 run：`round13-media-web`（真实 stage 栈 3001/4173）、`round13-media-miniapp`（DevTools 9421）、`round13-media-mobile`（AVD emulator-5554 + WebView CDP）、`round13-media-expansion-web`（注入 canonical 错误壳 + 真 MFA 守卫）、`round13-media-expansion-miniapp`（真 DevTools：40118 / 40115 / 40119）、`round13-media-expansion-mobile`（真 AVD：40118 / 40115）、`round12-v3-full`（Round12 真栈 Web/Desktop/miniapp/mobile 的登录 / MFA / 首页 / 签名恢复）。
