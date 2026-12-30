---
docType: testing
owner: testing
---

# 功能测试（功能域 × 三套端）

> **读这一页能回答**：某个功能域在哪套端、哪一层有测试；新增一个功能要补哪些断言；为什么「功能测试」不等于「跑 E2E」。
> **权威边界**：具体 spec 文件与命令以代码为准；本页给出功能域到落点的索引，具体断言以各 spec 为准。

## 功能测试的定义

功能测试以**用户可感知的功能域**为单位组织，而不是按测试 runner 组织。同一个功能域可以在多层落地：

- **单测 / 组件**：纯函数、状态机、组件交互、路由守卫（快、稳定、可定位）。
- **真实 HTTP / 运行时**：server api-spec、miniapp 真实编译 runtime、E2E（证明接线与真实协议）。
- **真端 / 真机**：DevTools、AVD、真机、安装版（证明环境与打包产物）。

原则：**能在最低层稳定证明的，不复制到上层**；上层只补「低层证明不了」的接线、真实协议与真实环境。错误码与 UI 行为尤其如此：策略解析在 `@walnut/error-presentation` 单测，三套端各自断言 UI / 路由 / 文案落点，真端证据只证明真实触发链路。

## 功能域 × 三套端 × 层次覆盖矩阵

| 功能域                      | Web + Desktop                                                                                                                                                               | miniapp                                                        | mobile                                                              | 代表入口 / 证据                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 登录 / OPAQUE / OTP         | admin 单测；e2e `auth-setup` / `smoke` / `journey`                                                                                                                          | runtime `login.spec`；DevTools `test:weapp`；真微信手工        | `views/login/*.test`、`api/otp.test`、`api/opaque.test`；AVD / 真机 | 各端 `test`；`pnpm walnut e2e:smoke`                                                                   |
| CAP / 风控 / 敏感操作       | admin 单测 / 组件；e2e `risk`                                                                                                                                               | runtime 登录 / MFA 页；真 DevTools 手工                        | 单测 / 组件；Maestro 首屏；真机                                     | `apps/e2e/tests/risk`；`pnpm --filter @walnut/admin test`                                              |
| MFA（TOTP / 备用码 / 绑定） | admin 单测；e2e `journey`（J10 等）                                                                                                                                         | runtime `mfa.spec`；`sign-recovery.spec` 内联 MFA              | `api/mfa.test`、`views/login`、`views/sign-recovery`                | `apps/miniapp/test/runtime/mfa.spec.ts`                                                                |
| 设备身份 / 设备 RSA / PoP   | SDK 单测；admin 设备适配单测；e2e `risk`                                                                                                                                    | runtime `sign-recovery.spec`；SDK 单测                         | SDK 单测；`crypto/mobile-crypto-session.test`；`runtime.test`       | `packages/platform-any/sdk/device`；`pnpm --filter @walnut/device-identity-sdk test`                   |
| 签名 v3 / v3-pre / 响应签   | SDK / request 单测；e2e 真实协议（protocol v3 / v3-pre）                                                                                                                    | runtime `session-key-v3.spec`；SDK 单测                        | `session-key-v3-*.test`、`response-sign.test`                       | `packages/platform-any/sdk/sign`；`@walnut/session-key-sdk`                                            |
| R2-B 丢钥恢复 / reset       | admin 单测；e2e `journey` / `risk`                                                                                                                                          | runtime `sign-recovery.spec`（自动 reset → 恢复页 → 内联 MFA） | `views/sign-recovery/*.test`、`sign-recovery` 单测                  | [共享签名与加密体系](/content/shared/sign)                                                             |
| 锁定 / 强踢 / 会话终态      | admin 锁屏单测；e2e `journey` J1–J5                                                                                                                                         | runtime 会话清理断言；设备禁用页单测                           | `app-lock/gate.test`、会话单测、设备禁用页单测                      | `apps/e2e/tests/journey`                                                                               |
| 角色 / 菜单 / 权限          | admin 单测；server api-spec；e2e `journey` J7/J8                                                                                                                            | runtime `navigation.spec`；纯逻辑单测                          | 路由守卫单测                                                        | `apps/miniapp/test/runtime/navigation.spec.ts`                                                         |
| QR / 扫码 / 桌面一键登录    | e2e `journey` D4a；admin 单测                                                                                                                                               | `src/**/qr*.test`、runtime 扫码页                              | `src/api/qr.test`、`src/qr/*.test`                                  | 各端 `test`                                                                                            |
| 资料 / 密码 / 偏好          | admin 单测；e2e `pages` / `smoke`                                                                                                                                           | runtime `profile.spec`、`password.spec`                        | `views/profile/profile-view.test`、`api/profile.test`               | `apps/miniapp/test/runtime/profile.spec.ts`                                                            |
| 页面可达 / 布局 / 样式      | admin `PolicyCatalogGroups`（真实布局 / 滚动 / 折叠）、`CodeBlock` 粘性表头、`StatusDot` scoped 动画（Browser Mode，真实样式计算）；e2e `pages`；`mobile` layout（Pixel 7） | runtime `home` / `components` / `navigation`                   | jsdom 视图测试                                                      | `apps/admin/vitest.config.ts`（`BROWSER_TEST_FILES`）、`apps/e2e/tests/pages`、`apps/e2e/tests/mobile` |
| 错误码 / 设备禁用 / 锁定 UI | admin 单测 + 组件；e2e 真实触发                                                                                                                                             | runtime + 设备禁用页单测；真 DevTools 设备页 / 登录已采        | `views/device-blocked`、错误码单测；AVD 设备页 / 40102 已采         | [错误码总览](/content/errors/)、[流程总览](/content/flows/)                                            |

## 错误码与 UI 行为（跨三套端）

- **策略**：`@walnut/error-presentation` 是纯数据 + 纯函数包（BASE 码表 + 变体 + 三套 surface override + resolver + 会话终态说明），单元测试在包内；不得把 UI / 路由 / 文案塞回 SDK。
- **三套端**：Web+Desktop 共用一套 admin UI；miniapp / mobile 各自消费 resolver 并落到自己的路由 / 弹层 / 文案。测试分别断言：CAP 重弹、设备禁用 / 锁定页、`40102` 会话终止原因、`40119` step-up、`40114/40115` 回登录 / MFA、`40125–40128`、`40129` reserved 与未知码兜底。
- **真实触发优先**：能用服务端真实守卫触发（设备禁用、CAP、40119）的，不用仅 mock 一个错误对象代替；无法真实触发的 reserved / dead 码按 `content/errors/` 标注，不为「全部有 UI」伪造触发。
- **影像证据**：错误码与流程的截图索引在 [错误码总览](/content/errors/) 与 [流程总览](/content/flows/)；**Web 66/66 个 UI 生产码 docs 内嵌**，Desktop 逐码直采 0，miniapp 真采 6 码、mobile 5 码（UI 各缺 59；as-of `2026-12-27`），见 [四端证据缺口](/content/errors/evidence-native)。覆盖、来源与未采集清单（视频、OAuth 成功回调、OTP 自动注册、native `40114`、mobile `40119` 等，以清单为准）见 [影像归档](/content/errors/evidence#gaps)；未采集的项明确标「未验」。

## 新增一个功能的测试清单

1. **纯逻辑先测**：新函数 / 状态机 / parser → 同目录 `*.test.ts`；跨端共享的原语测在所属 `packages/*`。
2. **端侧 adapter / 组件**：admin 与 mobile 默认用 jsdom + vue 测试。admin 的纯逻辑确认不依赖 DOM / Web Storage / IndexedDB / WebCrypto 后可迁入 `node` project（显式清单）；真实布局与样式计算用例（当前为 `PolicyCatalogGroups`、`CodeBlock` 粘性表头、`StatusDot` scoped 动画）走 Chromium `browser` project（显式清单）；其余 admin 用例仍在 jsdom。miniapp 纯逻辑用 vitest，真实页面 / 握手 / 路由放 `test/runtime/*.spec.ts` 并复用 `harness.ts`。
3. **服务端契约**：新端点先补真实 HTTP `*.api-spec.ts`（权限 / 拒绝 / 校验 / 成功），必要时补 `*.int-spec.ts` 与 controller coverage。
4. **真实链路**：跨端 / 真实协议 / 真实浏览器才新增 E2E；Desktop 不复制业务 E2E，只补接线 smoke。
5. **错误码**：新错误码先在 `@walnut/contract` / server ErrorMap 定义，再在 `@walnut/error-presentation` 登记三套端表现；三套端各补一条断言。
6. **证据**：功能产生用户可见变化时，按 [证据与视频归档](/content/testing/evidence) 落脱敏截图 / 视频并在索引页登记。

## 不把功能测试等同于 E2E

- E2E 贵、慢、依赖环境；它证明的是**跨进程、真实浏览器 / 真端、真实后端**的接线，不是所有分支的最佳落点。
- 纯函数、错误码映射、组件事件、路由守卫应优先在单测 / 组件层打穿；E2E 只断言「能真实走通」与关键结果，不重复穷举。
- 不在 E2E 里用 `retries` 或固定 sleep 掩盖不稳定；flake 走 `quarantine.json`（owner + reviewAt + issue）。

## 相关

[测试总览](/content/testing/) ｜ [三套端测试架构与边界](/content/testing/architecture) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [如何新增 / 维护测试](/content/testing/how-to-add) ｜ [错误码总览](/content/errors/) ｜ [流程总览](/content/flows/)
