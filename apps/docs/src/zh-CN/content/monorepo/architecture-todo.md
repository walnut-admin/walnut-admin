---
docType: roadmap
owner: lead
---

# 架构待办事项

> **本页是本仓架构债的唯一真源**：只列**仍未关闭**的条目，每条写「判据 + 证据在哪 + 解冻 / 触发条件」。
> 已关闭的逐批执行记录在 [架构待办的历史](/content/archive/2026-09-24-architecture-ledger-history)（冻结，不必通读）；当前阶段与方向见 [路线图总览](/content/roadmap/)。

**口径**：`P0 / P1` 当前为空；`P2` 只剩维护性观察；`P3` 是远期 / 条件触发。包数、文件数、用例数一律以目录 / 命令为准，不在这里抄会腐烂的计数。

## 优先级总览

| 级别   | 判据                        | 当前条目                                        |
| ------ | --------------------------- | ----------------------------------------------- |
| P0     | 阻塞首次发版                | 无                                              |
| P1     | 没有任何东西在看这一面      | 无                                              |
| P2     | 维护性 / 体验改善，成本有据 | 无（TS 7 / tsgo 迁移已随 ADR 0031 / 0033 收口） |
| P3     | 远期 / 条件触发             | 见下节                                          |
| 搁置   | 等外部条件                  | 见「搁置」                                      |
| 未裁决 | 连做不做都还没定            | 见「未裁决」                                    |

## 最近收尾已完成（不再列为待办）

- **请求签 v3-only**：`X-Sign-Version` 只接受 `3`；v2 / v1 请求验签、版本模式 env 与 v2 回退不存在；40129 reserved、不 emit；MFA 端点与 session-key 的 challenge / register / status 为 SignFree（后三者另 MFAFree）；MFA-pending 按服务端状态走 `pk1-` v3-pre。
- **签名协议收口**：`@walnut/sign-sdk` 只暴露 `/protocol`、`/response`；原语（SHA / HMAC / HKDF / base64 / `exportKey`）归 `@walnut/crypto-sdk`；SignGuard 按 v3 / v3-pre 分派。
- **响应签 v3-only**：唯一 `resp-v3`；客户端恒发 `X-Response-Sign-Version: 3` + `X-Nonce`；`auth.response-sign.runtime`（catalog 1.5.0）只有 `errorShell` / `anonymous` / `signFree` / `extraPaths`；见 [签名与加密体系](/content/shared/sign)。
- **设备身份 SDK 三端收编**：admin / desktop、miniapp、mobile 已切 `@walnut/device-identity-sdk`，旧 PoP / v1 解包 / RSA 生命周期副本已删或降为 adapter（ADR 0056 已 Accepted）。
- **错误表现策略包与三端 UI**：`@walnut/error-presentation` 已建包（90 码 BASE + 三端 override + 变体 + 会话终态 + resolver；只依赖 contract，包内 `test` 全绿）并接入 Web+Desktop / miniapp / mobile；40117 CAP 回退、40118 锁屏、40102 原因、40119 step-up、40114/15 落点、40606/40607 设备页已落盘；见 [错误码总览](/content/errors/)。
- **影像归档**：三套端真实运行时影像已归档；**Web 68/68 个 UI 生产码 docs 内嵌**，Desktop 逐码直采 0，miniapp 真采 6 码、mobile 5 码（UI 各缺 61，as-of `2026-12-22` / `eaf043240`），见 [四端证据缺口](/content/errors/evidence-native)。WebAuthn（CDP 虚拟认证器）、QR 跨端成功、邮箱 OTP 登录、Web 端 `40114` / `40115`、not-allowed 触发链、会话终态 5 码 banner、`40605` 自愈失败等已入库，P3 旧图（32 张 toast、`40118` 等）已重采；覆盖、来源与未采集清单见 [错误码影像归档](/content/errors/evidence)。
- **F5 / F6**：F5（`40109` / `40121` 终态 revoke 后 `force:quit` 覆盖原因 banner）与 F6（首访 `/aes-key` 40012 → 启动 `sign` 超时 20s）已修（`57c853cb`）：revoke 前预记原因 + notice 优先级、`/aes-key` 队列外重登记一次；`revoke=false` 40102 与 FORCE_QUIT 的 stale 竞态仍属残余。（语言协商已收口：`LanguageMiddleware` 复用 `resolveAcceptLanguage`，OTP / 欢迎邮件 `req.language` 与 `WalnutAcceptLanguageResolver` 同为归一后的 `zh_CN` / `en_US`。）
- **D2 测试基建与测试章节**：miniapp runtime 共享 harness（`test:runtime` 单次编译、文件并行；落地读数 48–53s）、mobile `test-support.ts` helper 统一、`test:weapp` strict 门禁、PR CI `miniapp-runtime` job、nightly 加 mobile；首跑读数：nightly `integration` 全量 165/165 files（1445 passed / 1 skipped、约 18m21s）、mobile AVD tracked runner 6/6（GitHub-hosted nightly 未触发）；测试章节覆盖总览 / 三套端架构 / 功能 / 集成 / E2E / 一推一测试 / 真机 / 证据 / 如何新增；见 [测试总览](/content/testing/)。
- **SDK 消费审计**：核心五件套三端生产已覆盖；storage 为三种正确深度（miniapp 完整 / admin 经 client 间接 / mobile 仅 record-v2 AAD）；`knip:packages` 非阻塞。见 [SDK 消费矩阵](/content/shared/sdk-consumption)。

## 在途与残余（不计入已完成）

| 项               | 状态 | 说明                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v3-only 真端回归 | 待补 | 响应签 v3-only 后的真浏览器全链、miniapp 真 DevTools、mobile 真 AVD / 真机；`anonymous` / `signFree` / `errorShell` 开启后的设备绑定与 `extraPaths` 管理端编辑                                                                                                                                                                                      |
| C 审计 P2 候选   | 部分 | `auth-error` 终态文案层已迁入 `@walnut/error-presentation`；`session-key-runtime（候选）` / `auth-capabilities（候选）` 保留 P2；`knip:packages` 不进硬门禁                                                                                                                                                                                         |
| 影像未覆盖       | 部分 | Web 68/68 UI 码 docs 内嵌；Desktop 逐码直采 0、miniapp / mobile UI 各缺 61（[四端证据缺口](/content/errors/evidence-native)）；未采集：视频/GIF、OAuth 成功回调、OTP 自动注册（app realm）、Desktop loopback 真握手 / Electron 原生确认框、native `40114`、mobile `40119`、v3 自愈网络序列等；以 [影像归档](/content/errors/evidence#gaps) 清单为准 |
| 真机 / 安装版    | 未验 | 真微信 / Android 真机 / iOS / Windows 安装版；AVD 与 DevTools 不等于真机                                                                                                                                                                                                                                                                            |
| 测试长尾         | 部分 | 已补：nightly 全量 `integration`（本地首跑 165/165 files）、mobile AVD tracked runner（`test:e2e:android:flow`，首跑 6/6）、PR 非阻塞 `e2e-affected` 摘要；仍缺 miniapp DevTools 自托管 job；GitHub-hosted nightly 未触发                                                                                                                           |

## P3 — 远期 / 条件触发

| 事项                                     | 判据 / 现状                                                                                                                                                                                                     | 下一步 / 触发条件                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 后端验证策略落地                         | 方向不变；真正缺口在持久化读回 / 队列 / SSE 三处边界校验，不在换校验器                                                                                                                                          | 补上三处边界后再评估（ADR 0016、zod 评估）                                                        |
| E2E 收尾（Phase 3）                      | 独立 workspace 包、真实浏览器 × 真实后端 × 独立 PG/Redis；剩余模块 spec 与 worker 账号池                                                                                                                        | 见 [E2E 沙盒计划](/content/plans/e2e-sandbox-plan)                                                |
| 按新命名补写组件文档                     | 规划页一篇未写；旧树仍在 sidebar 可达                                                                                                                                                                           | 新页存在 → 旧树删除 → sidebar 改指 → 死链校验                                                     |
| 两处安全观察                             | ① `openOAuthWindow` 未带 `noopener`（但调用点依赖返回值关窗，不能照抄）；② 开 `no-dangerous-html` 会命中 4 个 `v-html` 与 2 处清空赋值                                                                          | 有明确修法 / 规则方案时再动                                                                       |
| `@walnut/i18n` / `@walnut/security` 新包 | 目录未创建；前置是前端组合根                                                                                                                                                                                    | 先做显式 `createWalnutApp(options)`                                                               |
| Phase 4 组件自动注册迁移                 | `unplugin-vue-components` 仍在，无类型安全网                                                                                                                                                                    | codemod + 运行时冒烟                                                                              |
| `Global/AI` 评审缺陷                     | localStorage 无字段校验、硬编码文案、暗色样式、输出无守卫                                                                                                                                                       | 有 owner 时排期                                                                                   |
| env 模板三个 `VITE_*` 空串               | `VITE_SERVER_STATIC_PUBLIC_KEY` 无消费点兜底                                                                                                                                                                    | 定「空值 ⇒ 功能关闭」的统一约定，或给 dev 值                                                      |
| `list` 的旧 `query` 兼容路径退役         | HTTP 层已不接收；只剩库内 / 库外直接构造入参的兜底                                                                                                                                                              | 静态 0 调用点 + 运行面连续 30 天无触达                                                            |
| 设备缓存 TTL 兜底自愈                    | `SYSTEM:DEVICE:<deviceId>` 无 TTL，漏失效即永久放行                                                                                                                                                             | TTL 与写路径失效并存后再上                                                                        |
| F-09 鉴权大文件与 `@Optional` 边界       | 部分：边界登记已做，大文件未拆；`@Optional` 仍有未登记处                                                                                                                                                        | 见 [F-09 大文件清单](/content/plans/f09-large-files-inventory)；另开结构批时先扩登记              |
| UI 分层遗留                              | DemoCard 归属观察、`comp.alioss.initFailed` 死 key、naive 私有深路径升级检查项、TextScroll 首项疑点                                                                                                             | 逐项按观察结论处理；不提前改私有类型                                                              |
| 稳定页去过程注记 / 拆墙                  | 稳定章节中显式 `stability: iterating` 的页（`backend/modules/auth`、`request-security`、`modules/security`、`monorepo/architecture` 等）仍有逐轮过程记录；稳定页历史词已走 N10 硬门禁，其余由 baseline 棘轮承接 | 逐页改写为现行事实（或把纯历史迁 report / archive）后去掉 iterating，再跑 `--write-baseline` 收紧 |

## 外部发布门禁（工程已就绪，动作未执行）

| 门禁                                        | 清单                                                                                      |
| ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 多副本部署 / LB / staging 演练 / 30 天观察  | [Auth 多实例就绪评估](/content/plans/auth-multi-instance-readiness)                       |
| 真机 / OS 级 / LNA / SmartScreen / 微信真机 | [移动端真机验收清单](/content/plans/mobile-app-real-device-acceptance-checklist)          |
| 生产发布与回滚观察                          | [发布 & 发版指南](/content/monorepo/release)、[CI/CD 与容器构建](/content/monorepo/ci-cd) |

## 已知实现契约与风险面（只登记，不是待办）

- **设备 `active=false`** 是活动 / 不活跃 + 留存标记，不是拒绝 / 退役状态；拒绝设备用 `banned` 或删行。
- **`X-Forwarded-For` 能换限流桶**是部署契约（只信任受控代理），不是代码缺陷。
- **RT 轮换不使旧 AT 失效**：AT 短 TTL + 会话键 / 版本校验兜底。
- **`lock_cross_device` 默认 `true`**；改默认值要先评估多端锁屏体验。
- **Sign 的坏签名不再崩成 50000**：由守卫按 40112 / 40113 / 40126 等协议错误返回。
- **契约生成 `defaultNonNullable` 关闭**；要改需评估生成物 diff。
- **Windows 本机 Node 原生崩溃**（24.15+ 回归带）：维持重试兜底 + `engines` 约束；上游修复后评估升级。
- **`@walnut/device-identity-sdk` 已三端收编，但 `apps/server` 仍保留一份 `d1_` 判据副本**；后续可 re-export `@walnut/contract/device`，未改前不要写「判据已全仓唯一」。
- **`knip:packages` 非阻塞**：仍有既有 unused exports（多数在 `tooling/scripts` 的 db 部分；SDK 少量别名）；不进 pre-push / CI，属定期复审项。

## 搁置（等条件成熟）

| 事项                       | 解冻条件                                                               |
| -------------------------- | ---------------------------------------------------------------------- |
| `pnpm peers check` 红      | 全量依赖升级后重跑，再决定白名单或记录预期                             |
| tag 发布链路端到端验证     | 准备发第一个版本时；清单见 [CI/CD 与容器构建](/content/monorepo/ci-cd) |
| GitHub Environments        | stage 服务器到位后再评估                                               |
| 锚点（`#fragment`）校验    | 带锚点的站内链接涨到几十条，或出现一次锚点静默失效事故                 |
| knip 进硬门禁              | 先把 `ignoreIssues` / `ignoreDependencies` 短名单当定期复审白名单      |
| 国内 self-hosted runner    | tag 链路实测显示跨境推送是主要耗时                                     |
| Windows 本机 Node 原生崩溃 | 上游修复且有连续稳定证据，或改钉版本（跨包决策）                       |

## 待触发 / 建议不做

| 项                                                     | 为什么现在不做                               | 什么情况下捞回来                                 |
| ------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------ |
| 后端两个包自建 CJS dist（恢复包边界）                  | 边界已由 ESLint 六层 + drift spec + madge 守 | 出现第二个 Node 产品线，或对外发布后端能力       |
| `turbo.json` 的 `platform-node` tag                    | 今天没有 subject，已知冗余不是遗漏           | 新建 `packages/platform-node` 那天               |
| barrel 死导出专用脚本                                  | 处方物理不可执行；继续登记为盲区             | 出现真实死导出事故                               |
| UUID v7 / dependency-cruiser / 第三个 platform-node 包 | 已决定不做 / 等触发                          | 条件见行业调研的决策节                           |
| DPoP / RFC 9421 / mTLS / 设备证明                      | 暂不立项或 P2                                | 见 [Auth 路线图](/content/roadmap/auth) 的暂缓表 |

## 未裁决（等所有者一句话）

| 议题                                             | 选项与倾向                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `@walnut/i18n` / `@walnut/security` 的 seam 形态 | TS `interface` vs abstract class + provider 包；倾向后者                   |
| 前端组合根                                       | 维持隐式全局 vs 显式 `createWalnutApp(options)` vs 轻量 DI；倾向显式组合根 |
| 源码面 / 产物面分离                              | 维持双模 `exports` + 补 dist 过期检测 vs 消费者显式声明                    |
| admin 内部分层是否入门禁                         | 先只加最贵的一条：API 层不得 import store                                  |

## 测试目录约定

- **单测与源码同目录**：`__tests__/` 放在被测文件旁边。
- **接口测试**：`apps/server/apps/api/test/api/<模块>/`，一级目录与 `src/modules/` 对齐；跨切面放 `platform/`。
- **集成测试**：`apps/server/apps/api/test/integration/<领域>/`，按领域不按模块。
- **架构 drift spec**：`apps/server/apps/api/test/architecture/`，断言整个 server 的结构。
- **全链路 E2E**：`apps/e2e/tests/`（Playwright，真实浏览器 × 真实后端 × 独立 PG/Redis）；服务端 HTTP 栈的 e2e 在 `apps/server/apps/api/test/e2e/`。
- 详见 [测试总览](/content/testing/)。

## 相关

[架构地图](/content/monorepo/architecture) ｜ [路线图总览](/content/roadmap/) ｜ [Auth 路线图](/content/roadmap/auth) ｜ [计划总览](/content/plans/) ｜ [ADR 索引](/content/adr/) ｜ [行业调研 · 后端架构](/content/industry-research/backend-architecture-review/) ｜ 根 [`TODO.md`](https://github.com/walnut-admin/walnut-admin/blob/main/TODO.md)（产品待办）
