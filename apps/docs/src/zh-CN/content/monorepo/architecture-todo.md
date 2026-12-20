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

## P3 — 远期 / 条件触发

| 事项                                     | 判据 / 现状                                                                                                                            | 下一步 / 触发条件                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 后端验证策略落地                         | 方向不变；真正缺口在持久化读回 / 队列 / SSE 三处边界校验，不在换校验器                                                                 | 补上三处边界后再评估（ADR 0016、zod 评估）                                           |
| E2E 收尾（Phase 3）                      | 独立 workspace 包、真实浏览器 × 真实后端 × 独立 PG/Redis；剩余模块 spec 与 worker 账号池                                               | 见 [E2E 沙盒计划](/content/plans/e2e-sandbox-plan)                                   |
| 按新命名补写组件文档                     | 规划页一篇未写；旧树仍在 sidebar 可达                                                                                                  | 新页存在 → 旧树删除 → sidebar 改指 → 死链校验                                        |
| 两处安全观察                             | ① `openOAuthWindow` 未带 `noopener`（但调用点依赖返回值关窗，不能照抄）；② 开 `no-dangerous-html` 会命中 4 个 `v-html` 与 2 处清空赋值 | 有明确修法 / 规则方案时再动                                                          |
| `@walnut/i18n` / `@walnut/security` 新包 | 目录未创建；前置是前端组合根                                                                                                           | 先做显式 `createWalnutApp(options)`                                                  |
| Phase 4 组件自动注册迁移                 | `unplugin-vue-components` 仍在，无类型安全网                                                                                           | codemod + 运行时冒烟                                                                 |
| `Global/AI` 评审缺陷                     | localStorage 无字段校验、硬编码文案、暗色样式、输出无守卫                                                                              | 有 owner 时排期                                                                      |
| env 模板三个 `VITE_*` 空串               | `VITE_SERVER_STATIC_PUBLIC_KEY` 无消费点兜底                                                                                           | 定「空值 ⇒ 功能关闭」的统一约定，或给 dev 值                                         |
| `list` 的旧 `query` 兼容路径退役         | HTTP 层已不接收；只剩库内 / 库外直接构造入参的兜底                                                                                     | 静态 0 调用点 + 运行面连续 30 天无触达                                               |
| 设备缓存 TTL 兜底自愈                    | `SYSTEM:DEVICE:<deviceId>` 无 TTL，漏失效即永久放行                                                                                    | TTL 与写路径失效并存后再上                                                           |
| F-09 鉴权大文件与 `@Optional` 边界       | 部分：边界登记已做，大文件未拆；`@Optional` 仍有未登记处                                                                               | 见 [F-09 大文件清单](/content/plans/f09-large-files-inventory)；另开结构批时先扩登记 |
| UI 分层遗留                              | DemoCard 归属观察、`comp.alioss.initFailed` 死 key、naive 私有深路径升级检查项、TextScroll 首项疑点                                    | 逐项按观察结论处理；不提前改私有类型                                                 |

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
