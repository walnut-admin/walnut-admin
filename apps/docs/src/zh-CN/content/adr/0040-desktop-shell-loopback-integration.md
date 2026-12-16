# ADR-0040: 桌面壳 loopback 集成（本地 dist 服务 + /api /socket 反代）

**Date:** 2026-12-03
**Status:** Accepted

> **部分取代（2026-12-12）**：Decision 1 的「内核分配的随机端口（port 0）」与 Alternatives 里对
> 「固定端口」的否决，已由 [ADR-0042](./0042-desktop-quick-login-fixed-port-device-key.md)
> **取代**——loopback 改为按 `47821 / 47822 / 47823` 顺序绑定，并为快捷登录增加只读握手与
> 唤醒端点。ADR 0040 的其余结论（本地 dist、`/api` / `/socket` 反代、Host / cookie / 转发头适配、
> 安全基线、生命周期与壳内回退）**继续有效**。
>
> **2026-12-16 追记**：所有者批准 [ADR 0043](./0043-auth-realm-capability-unification-and-unified-opaque.md)
> 后，`admin-desktop` 允许域扩为 `admin + app`，并接入标准 cap.js（
> [ADR 0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)）；桌面壳本身仍只做
> 本地 dist 托管与 `/api` / `/socket` 反代，不新造登录协议或权限判定，所以本文的 loopback
> 承载、代理、安全基线结论不变；扫码深链 `qr/confirm#t=` 的 ticket 仅经内存交给
> admin renderer 显式确认（Round 2 本地提交 `6d9525b7` / `65936b1d` 已补齐支持；本地分支，未 push）。
>
> **2026-12-17 追记**：D4b loopback 探测 UI / 状态快照 / 只读诊断面已落地，探测保持显式点击触发的
> 渐进增强与深链降级；兜底页修复自定义协议 origin 归一与 `persist:desktop` 分区协议注册，真实
> Chromium LNA 权限弹窗仍是人工发布门禁。见
> [ADR-0049](./0049-desktop-loopback-progressive-enhancement-diagnostics.md) 与
> [决策记录](../plans/auth-module-audit-2026-12-15-decisions.md)。

## Context

桌面端主形态定为**打包本地 dist**（[ADR-0039](./0039-multi-end-client-selection.md) Decision 1）。
壳必须在不修改 admin 的前提下加载这份产物，并让既有认证链路照常工作：统一响应壳、设备 cookie、
签名（原文含 `User-Agent` 与请求路径）、CAP、以及 socket.io 的轮询与 WebSocket upgrade。

承载本地 dist 有三条候选路径：

- **A 壳内 loopback HTTP**：主进程在 `127.0.0.1` 起一个静态服务，按浏览器同源模型把 `/api`、
  `/socket` 反代到真实后端；
- **B 自定义协议**（如 `walnut://`）直接服务 dist 文件；
- **C `file://`** 直接加载 dist。

约束：admin 零改动；不向远程内容开 Node 集成；不让 admin 改 API base 或引入 CORS / SameSite
特判；socket.io 在本机是独立端口；后端 `realIp` 依赖转发头；同机其它进程与网页也可能访问
loopback 端口。

## Decision 1: 采用方案 A —— 壳内 loopback 静态服务

> **2026-12-12 修订**：本决策的「随机端口（port 0）」已由
> [ADR-0042](./0042-desktop-quick-login-fixed-port-device-key.md) 取代为固定端口列表
> `47821 / 47822 / 47823`（按顺序探测，占用则下一个）。本节的静态根、SPA fallback、MIME 白名单与
> 「窗口加载 loopback origin」继续有效，只需把 `<port>` 理解为「顺序绑定成功的那一个」。

主进程在 **`127.0.0.1` + 内核分配的随机端口**（port 0）起 HTTP 服务：

- 静态根：开发态是 `apps/admin/dist`，打包态是 `process.resourcesPath` 下的
  `resources/admin/dist`（`extraResources` 随安装器分发）；SPA 路由走 history fallback 到
  `index.html`；只服务 MIME 白名单内的文件。
- 窗口加载 `http://127.0.0.1:<port>/`，admin 仍按同源相对路径发 `/api` / `/socket` 请求。
- 这等效于「随壳分发的一台迷你 nginx」：壳只负责把两条前缀接到真实后端，业务页面、路由与
  状态全部留在站点。

## Decision 2: `/api` 与 `/socket` 各自可配上游

- `/api/**` → API 上游；`/socket/**` → socket upstream（含 HTTP 轮询与 WebSocket upgrade）。
  两条前缀各有独立 origin：`DESKTOP_BACKEND_ORIGIN` 与 `DESKTOP_SOCKET_ORIGIN`（后者缺省回退
  到前者）。本机直连 NestJS 时 socket.io 是独立端口，不能假设与 API 同源。
- 上游 URL 的形态决定路径映射：**无路径部分**（默认生产演示站）按原路径透传，由站点边缘 nginx
  做 `/api` → `/w/v1`、`/socket` → `/walnut-path` 的改写；**带路径部分**（本机直连）剥掉
  `/api` / `/socket` 挂载前缀，由代理把 base path 拼回去。
- 代理使用 `http-proxy`；`/socket` 的 upgrade 连接在 `will-quit` 时销毁，避免拖住退出。

## Decision 3: 保持浏览器同源语义，差异显式登记

- **Set-Cookie**：后端生产态写 `Domain=.walnut-admin.com`，`127.0.0.1` 下浏览器会整条丢弃。
  代理按 nginx 的 `proxy_cookie_domain` 思路**剥掉 Domain**，Secure / HttpOnly / SameSite 原样
  保留；Chromium 把 `127.0.0.1` 视为 potentially trustworthy，Secure cookie 可正常保存。
- **X-Forwarded-For / X-Real-IP**：生产 nginx 用 `$remote_addr` 覆盖；loopback 能看到的客户端
  只有壳自己（127.0.0.1），因此后端 `realIp` 在桌面端恒为 127.0.0.1。这是已知差异，不在壳侧
  伪造公网 IP；IP 维度风控在桌面端退化为「全体用户同一桶」已登记为风险。
- **Host**：代理把 Host 改成上游主机名；后端不按 Host 路由，差异只在审计日志可见。
- **X-Forwarded-Proto**：取上游 origin 的协议，与 nginx 的 `$scheme` 语义对齐；壳到 loopback
  这一跳是明文。
- admin 的 API base、cookie 名、签名路径都不改；壳只做路径与头的适配。

## Decision 4: 安全加固基线

- 只 bind `127.0.0.1`（暴露实际端口供单测断言没有绑 `0.0.0.0`）；Host 头白名单**带端口比较**，
  只接受 `127.0.0.1:<port>` / `localhost:<port>`，挡 DNS rebinding（恶意网页把域名解析到
  loopback 时 Host 仍是它自己的域名）。
- 证书错误拒绝（`certificate-error` 不放行）；权限请求默认拒绝、按 origin 白名单；`will-navigate`
  只允许 loopback origin；`setWindowOpenHandler` 默认拒绝、https 外链交给系统浏览器；IPC 校验
  `event.senderFrame` 的 origin；`onHeadersReceived` 层 CSP 兜底。
- 不向远程内容开 Node 集成；`contextIsolation` / `sandbox` 保持默认开启；**不用 `file://` 加载
  本地页面**。Fuses（关闭 `runAsNode` / `nodeCliInspect` 等）只能对打包产物烧写，随分发批落地。
- 已知后手：Host 白名单只挡 DNS rebinding，挡不住同机恶意进程 / 网页直接访问随机端口；一次性
  token 或自定义协议头校验登记为后续硬化项，不在首版实现。

## Decision 5: 生命周期与回退

- loopback 启动失败或端口异常时，回退到内置壳页（自定义协议 `walnut://` + 错误 / 重试入口），
  不白屏；本地 dist 主形态与 `loadURL` 演示模式使用独立 session partition。
- 关窗即退出，`will-quit` 关闭 loopback 服务并销毁升级连接；不做托盘常驻（与「关闭即退出」
  互斥，需要连同隐藏窗口 / 单实例重开一起设计）。

## Alternatives considered

- **方案 B：自定义协议直接服务 dist**：没有端口，听起来更干净；但自定义协议不是 http(s) origin，
  页面到后端的请求会变成跨源，cookie 的 SameSite / CORS / Origin 语义都要为壳特判；要么改 admin
  的 API base（破坏零改动），要么在主进程做请求拦截（复杂度与安全面都更大）。保留给「loopback
  起不来」时的内置兜底页。
- **方案 C：`file://` 直接加载 dist**：`file://` 下的 XSS 可读全盘，Electron 官方安全清单明确
  反对；SPA history fallback 与相对资源路径也更脆弱。列为红线，不采用。
- **让 admin 指向绝对后端地址 + 服务端 CORS**：不引入代理层，但要求 admin 按端改 API base，
  并为桌面 origin 开 CORS / credentials / SameSite 特判；与「admin 零改动」直接冲突，且把
  跨源复杂度从壳移到了后端。
- **固定端口（如 3000）而不是随机端口**：可预测、易冲突，还可能被同机其它服务占用；随机端口
  让攻击面至少不固定，端口仍由 Host 白名单参与校验。（2026-12-12：[ADR-0042](./0042-desktop-quick-login-fixed-port-device-key.md)
  以「Web 需要发现本机桌面端」为由改为固定端口列表 `47821 / 47822 / 47823`；本条的否决理由
  仍然成立，故用**三个端口顺序回退 + Host 白名单 + 只读发现面**来吸收，而不是退回单一固定端口。）
- **`/socket` 复用 API 上游、不设独立 origin**：本机后端 socket.io 是独立端口，单一 origin 下
  `/socket` 会打到 API 端口而 404；因此保留 `DESKTOP_SOCKET_ORIGIN`。
- **主形态改为 loadURL 远程站**：免去本地静态服务，但离线不可用、壳与站点发版强耦合，且远程
  内容不能开 Node 集成；远程站只作演示 / 灰度模式。

## Consequences

- 正面：admin 零改动即可进桌面壳；cookie、签名、CAP 与 socket.io 沿用浏览器同源语义；本地 dist
  可离线加载；代理层让「生产边缘」与「本机直连」共用一套路径映射。
- 负面：loopback 成为新的安全面（端口、Host、代理头、cookie 改写都要守）；后端 `realIp` 在
  桌面端退化为 127.0.0.1；Set-Cookie 重写依赖后端 cookie 的 Domain 形态；随机端口的生命周期
  与异常回退需要专门处理。
- 中性：开发态与打包态的静态根不同（`apps/admin/dist` vs `resources/admin/dist`），路径解析
  收在一处；`DESKTOP_*` 上游配置只影响这一轮连哪，不进 turbo 哈希。
- 约束：新增反代前缀必须过安全评审（Host / 头 / cookie / upgrade 语义）；loopback 只许绑
  127.0.0.1；不得用 `file://` 加载本地资源；不得向远程内容开 Node 集成。

## Related

- [ADR 0039 多端客户端选型](./0039-multi-end-client-selection.md) — 桌面端 Electron 与「打包本地
  dist」的主形态
- [desktop-app-plan](../plans/desktop-app-plan.md) — D7 方案选择、P2 安全清单与 P3 / P4 分发
- [mobile-miniapp-plan](../plans/mobile-miniapp-plan.md) — 三端共享层与 HTTP adapter 的姊妹计划
  （本文只覆盖桌面壳的承载与反代）
- [桌面端套壳选型调研](../industry-research/desktop-shell-research.md) — 本地 dist vs loadURL、
  Electron 安全清单与签名实务
- [后端安全与 guard 链](../backend/modules/security.md) — `realIp`、cookie、签名与 UA 白名单的
  后端口径
- [架构地图](../monorepo/architecture.md) — 桌面壳落位与「我要加 X，该放哪」
