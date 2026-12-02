# ADR-0035: platform-any 的纯度准入判据

**Date:** 2026-12-02
**Status:** Accepted

## Context

[ADR 0017](./0017-package-reorganization.md) 给 `@walnut/contract` 写的准入是「前端和后端都
**必须**用到；只有一方用，就留在那方」；`@walnut/utils` 的现行描述也因此收缩为「两端同源的纯函数
只有两件（sign-raw / object-paths）」。

2026-12-01 的盘点遇到三类函数：`withErrorBoundary`（纯 Promise 错误边界）、`list-filters`
（只 import contract 类型）、`generateNonce`（只用 `globalThis.crypto.getRandomValues`，
浏览器与 Node 均原生）。它们**零平台专有 API 依赖**，但当前只有 admin 消费。按「只服务前端就放
client」的默认直觉，它们会被放进 `platform-web`；结果是 platform-any 的准入轴从「依赖什么平台
API」被替换成「今天的消费者在哪端」，纯函数反而没有合适的家。2026-12-01 用户拍板 **D5：纯度优先**。

## Decision 1: 准入 = 零平台专有 API 依赖 + ≥1 真实消费者

platform-any 的**准入前置**是纯度：代码不依赖任何平台专有 API——不碰 DOM / 浏览器全局
（`window` / `document` / `localStorage` 等）、不 import `node:*` 内置模块、不依赖 Vue 运行时、
不依赖 NestJS 或任何 UI 组件库。允许使用 ECMAScript 标准能力与**两端都原生**的
`globalThis` API（如 `globalThis.crypto.getRandomValues`）。

第二个条件是 **≥1 个真实消费者**：不要求两端都有消费者，但也不接受「先建着、将来可能有人用」的
投机模块。消费者数量与一般抽包门槛的关系是「两条独立判据」：一般门槛仍看 2+ 消费者或非复用型
边界收益；platform-any 在此之上再要求纯度。单消费者纯函数进 platform-any 的正当性来自**平台隔离
本身就是边界收益**，不是「可复用」。

## Decision 2: 密码学 / 安全类另加「双端逐字节同源」

密码学 / 安全类值不能只满足纯度 + 消费者：它们必须由两端消费**同一份字节语义**。`sign-raw`
（请求签名原文，前后端逐字节一致）与 `object-paths` 维持现状；将来新的 crypto / security 值
即使今天只有一端读取，只要另一端必须复现同一字节，也归 platform-any（或 contract，
按「值 vs 函数」分），不归 client。判据是**wire 同源**，不是「当前谁在调用」。

## Decision 3: 推翻「只服务前端就放 client」的默认建议

`withErrorBoundary` / `list-filters` / `generateNonce` 进 `@walnut/utils`（platform-any），
**不是** `@walnut/client`。`platform-web` 的准入是「依赖 vue / 浏览器 API」，不是「当前消费者是
前端」；把纯函数放进去会让它被 vue peer 绑架，也让未来 server 侧复用必须跨组依赖（而
`platform-any` 禁止依赖 `platform-web`，方向本身就走不通）。

## Decision 4: `@walnut/utils` 的定位改写

`@walnut/utils` 从「只剩双端同源两件」改写为「**双端同源 + 平台无关纯函数**」。加模块时仍须逐条
满足 Decision 1 的纯度判据，不能把「platform-any」当成「没地方放就扔这里」的转储场；包描述、
注册面（entries / barrel / exports）与文档口径随模块增补同步，不保留会腐烂的计数。

## Alternatives considered

- **维持 ADR 0017 的「两端都必须用到」**：会把「纯但当前仅前端消费」的函数挡在 platform-any 外，
  逼它留在 app 复制或进 client；纯度的机械判据因此变松，与 D5 的拍板相反。
- **按消费者位置分（「只服务前端 → client」）**：把「依赖什么 API」与「今天谁在用」混为一谈；
  纯函数进 client 会被 vue peer 绑定，且 server 将来复用时方向违规。
- **密码学 / 安全类也只查纯度 + 消费者**：允许只在一端实现，另一端再写一份字面量；逐字节同源
  是这类值唯一的真实风险面，不能省。
- **把 `@walnut/utils` 继续收缩为两件**：S3 的三个纯函数将无处可去，或被迫进 client，等于用
  目录位置否认它们的平台无关性。
- **要求 2+ 消费者才进 platform-any**：比 D5 更严，但会把「单消费者 + 纯」的正当隔离收益
  （未来可跨端复用）判死；消费者数量由一般抽包门槛管，不该叠在纯度轴上加倍。

## Consequences

- 正面：包分组由**依赖**决定，不随消费者搬家；admin-only 的纯函数也能获得平台隔离收益；
  `platform-any` 的 boundaries 规则机械保证它不能反过来依赖 `platform-web`。
- 负面：`@walnut/utils` 会变厚，每个新模块都要人工审「零平台 API」；没有门禁能自动识别
  「偷偷 import 了 DOM 类型」，只能靠评审与测试面（jsdom 测试不能暴露 Node 侧问题）。
- 中性：单消费者纯函数进包后可能被 knip 标为死导出——那是反向抽包信号，不是立即删除理由；
  判据仍是「有没有真实消费者」，而不是「有几个端」。
- 中性：`@walnut/utils` 的双模构建形态不变（仍 CJS + ESM），新增模块走同一套 entries / barrel
  注册面；server 侧消费仍走 dist。

## Related

- [ADR 0017](./0017-package-reorganization.md) — platform-any / platform-web 分组与原始准入
- [ADR 0006](./0006-runtime-api-separation.md) — 按运行时 API 依赖分层
- [ADR 0023](./0023-contract-uplift-and-route-parity-gates.md) — 按值上收的方法来源（与本篇的「值 vs 纯函数」分界互补）
- [package 抽离实施计划](../plans/package-extraction-plan.md) — S3 的批次与验收
- [package 抽离调研](../industry-research/package-extraction-research.md) — 纯度判据与业界样本
