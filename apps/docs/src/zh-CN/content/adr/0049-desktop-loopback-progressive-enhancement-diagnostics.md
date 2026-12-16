# ADR-0049: 桌面 loopback 渐进增强、LNA 降级与只读诊断面

**Date:** 2026-12-17
**Status:** Accepted

## Context

桌面快捷登录主路径（D4a）是「Web 创建 intent → `walnut-admin://auth/device` 深链唤起桌面端 →
原生确认 → Web 领取会话」，已在 [ADR 0042](./0042-desktop-quick-login-fixed-port-device-key.md)
落地。D4b 的 loopback 同机发现作为增强路径，遇到以下现实约束：

- 浏览器本机网络访问（LNA / loopback-network）权限在各浏览器与 OS 上支持不一：权限名有
  `loopback-network` 与旧名 `local-network-access`，不支持时不能误判为 denied；
- 真实 Chromium / Windows 的 LNA 权限弹窗属于 OS / 浏览器人工证据，自动化只能验证查询失败不崩溃
  与降级逻辑；
- 固定端口被占用 / Windows 排除段 / `DESKTOP_LOCAL_API=0` 时，需要有可核对的运行态而不是
  只有日志；同时兜底页在原实现下存在两个缺陷：自定义协议 `walnut://` 的 `URL.origin` 是字符串
  `'null'`，以及协议处理器默认只挂在默认 session 而主窗口使用独立持久化分区 `persist:desktop`，
  导致 loopback 起不来时内置兜底页无法导航 / 被 Origin 校验拒绝。

因此需要把「增强而非依赖」「权限拒绝就降级」「诊断只暴露公开运行事实」「兜底页必须真能打开」
定型为明确决策。

## Decision 1: loopback 探测是显式点击触发的渐进增强，失败一律回落深链 / OTP

- 页面加载不自动探测；只有用户点击桌面一键登录后才触发。先查 LNA 权限态
  （`loopback-network` → `local-network-access` 兼容），`unsupported` 与 `denied` 区分：
  `denied` 不自动探测、不自动打开深链，仅提供显式深链按钮；`prompt` / `unknown` 允许尝试探测。
- 只探测 contract 固定端口（默认 `47821 / 47822 / 47823`），单端口 hello 超时约 700ms、总预算
  1.5s，只接受 `protocol === walnut-desktop-local-v1` 的响应；多端口响应但 `instanceId` 不一致
  视为 `conflict`，**不发送 intent**。只把公开的 `intentId + challenge` POST 到发现端口
  （超时 800ms），仅 202 `{ accepted: true }` 视为已通知；不携带 verifier / token。
- 收到 202 后显示「已通知桌面端，请在桌面端确认」并启动 60s 无确认提示；仍按 poll 状态继续
  领取会话。探测失败 / 超时 / 网络异常 / 拒绝授权都自动回落深链（LNA denied 除外，等待显式
  点击）；attached 后清除 60s 计时器与提示。

## Decision 2: loopback 状态快照与只读诊断面使用契约白名单，IPC 校验发送方

- `@walnut/contract/desktop` 定义 `IWalnutAdminDesktopLoopbackStatus`（schemaVersion 1）：只含
  mode（`discovery` / `degraded` / `disabled` / `unavailable`）、实际端口 / origin、固定发现面
  是否可用、候选与尝试端口及结果枚举（`bound` / `in-use` / `windows-excluded-range` /
  `permission-denied` / `error`）、降级原因与 loopback / LNA 提示；**不含**上游地址、目录路径、
  环境变量原文、错误堆栈、instanceId 或任何密钥。
- 主进程在启动 / 降级 / 失败时生成状态快照；preload 暴露只读 `desktop.getLoopbackStatus()`；
  IPC handler 按壳 origin（含 `walnut://` 归一后的 origin）校验发送方。兜底壳页与 admin
  `/desktop/diagnostics` 页面展示同一快照；诊断页在外部浏览器只提供手动 LNA 查询与只读 hello
  探测（不发送 intent），不在挂载时发网络请求。
- 修复兜底页：自定义协议处理器注册到 `persist:desktop` 分区 session；`originOf` 对非 http(s)
  协议按 `protocol//host` 归一（`http(s)` 仍用标准 origin）；目录穿越守卫保留；兜底页展示版本 /
  环境 / loopback 状态。

## Decision 3: 真实浏览器 LNA 权限弹窗与 OS 深链是人工发布门禁

- 自动化覆盖：`test:loopback`（无后端 Electron 冒烟，固定端口命中 / 备选端口 / 整组降级随机
  端口 / `DESKTOP_LOCAL_API=0` / 诊断页读取 / 兜底页状态）、主进程状态与错误分类单测、admin
  探测与诊断单测。
- **未自动化 / 发布前人工**：真实 Chromium / Windows LNA 权限弹窗、OS 协议唤起 Electron、
  桌面原生确认框 / 窗口焦点 / 托盘、真实安装包与 SmartScreen 放行。它们登记为 AU-22 外部人工
  门禁，不能用 mock 或自动化结果替代。

## Alternatives considered

- **把 loopback 探测变成默认/必需路径**：浏览器权限、企业策略与 OS 差异会让部分用户无法登录，
  且深链主路径已验证可用；不采用，保持渐进增强。
- **页面加载时自动探测**：会在用户未表达意图时触发权限弹窗与本地网络请求，且容易被不可信页面
  滥用；不采用。
- **诊断接口直接暴露环境变量 / 上游 / 错误对象**：便于排障但会泄漏本机配置与内网地址；
  只暴露白名单运行事实。
- **只把兜底页问题当作环境限制**：`persist:desktop` 分区与自定义协议 origin 是确定性缺陷，
  必须修复，否则 loopback 失败时用户面对空白页且无法诊断。

## Consequences

- 正面：loopback 成为可安全降级的增强；LNA 拒绝 / 不支持 / 端口冲突都有明确分支与可观测状态；
  诊断页与兜底页提供可复制的排障信息；兜底页在 loopback 失败时真实可用。
- 负面：LNA 权限在不同浏览器仍会弹窗或不可用，需要人工验收；诊断页需要随 admin 构建发布；
  探测与诊断增加少量前端 / 主进程代码面。
- 约束：探测不得自动触发或扫描端口；不得把 verifier / token / 上游 / 路径写进状态快照或日志；
  `instanceId` 不一致时必须拒绝投递；人工门禁未执行前不得宣称 OS / LNA 已验收。

## Implementation Progress

- 已完成（2026-12-16/17 收口波次，工作区待提交）：`packages/platform-any/contract/src/desktop.ts`、
  `apps/desktop/src/main/{loopback.ts,loopback-status.ts,security.ts,index.ts}`、
  `apps/desktop/src/preload/api.ts`、`apps/desktop/src/shared/{desktop-api,ipc}.ts`、
  `apps/desktop/src/renderer/{index.html,shell.ts,status-view.ts}`、
  `apps/admin/src/utils/desktop/{loopback-probe.ts,desktop-diagnostics.ts,device-login-flow.ts}`、
  `apps/admin/src/views/desktop/diagnostics/**`、`apps/admin/src/views/auth/src/common/DesktopLoginButton.vue`。
- 测试证据：`apps/desktop/test/loopback/status.spec.ts`（`test:loopback` 4/4）、
  `apps/desktop/src/main/{loopback-status.test.ts,security.test.ts}`、
  `apps/desktop/src/renderer/status-view.test.ts`、`apps/admin/src/utils/desktop/__tests__/{loopback-probe,desktop-diagnostics,device-login-flow}.test.ts`、
  `apps/admin/src/views/desktop/**` 相关测试。
- 人工发布门禁与实测记录：[移动端真机验收清单](../plans/mobile-app-real-device-acceptance-checklist.md)、
  [三端闭环验证手册](../monorepo/three-end-closed-loop-verification.md)（桌面 NSIS 安装 / loopback 记录、
  Chromium LNA 人工项仍待补）。

## Related

- [桌面前端壳实施计划](../plans/desktop-app-plan.md)
- [自建扫码 + 本机桌面端一键登录计划](../plans/self-built-qr-device-login-plan.md)
- [三端闭环人工验证手册](../monorepo/three-end-closed-loop-verification.md)
- [ADR 0040 桌面壳 loopback 集成](./0040-desktop-shell-loopback-integration.md)
- [ADR 0042 桌面快捷登录——固定端口与设备密钥](./0042-desktop-quick-login-fixed-port-device-key.md)
- [ADR 0043 Auth realm 隔离与能力矩阵统一](./0043-auth-realm-capability-unification-and-unified-opaque.md)
- [ADR 0044 原生 CAP 策略与小程序 WXWebAssembly](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)
