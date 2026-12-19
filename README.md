<!-- PROJECT LOGO -->
<p align="center">
  <a href="">
    <img src="https://github.com/walnut-admin/walnut-admin-client/blob/main/public/logo.png" alt="Logo" width="80" height="80">
  </a>

  <h1 align="center">Walnut Admin</h1>
  <p align="center">
    A full-stack back-office management system — Vue3 + NestJS + PostgreSQL
    <br />
    <a target="_blank" href="https://walnut-admin-doc.netlify.app/"><strong>Explore the docs »</strong></a>
    <br />
    <br />
    <a target="_blank" href="https://www.walnut-admin.com">View Demo</a>
    ·
    <a target="_blank" href="https://github.com/walnut-admin/walnut-admin/issues">Report a Bug</a>
  </p>
</p>

## Monorepo Structure

workspace 包按**目录组**分成 apps / platform-any / business / platform-web / generated / tooling 六组（**包数以 `pnpm-workspace.yaml` 的 `packages` 字段为判据**，分组以目录结构为判据 —— 这里刻意不写每组的个数），同属 `pnpm-workspace.yaml` 的单一 `versioning.fixed` 组：

```
walnut-admin/
├── apps/
│   ├── admin/       @walnut/admin       — Vue3 SPA + Vite 8 + Naive UI + UnoCSS
│   ├── server/      @walnut/server      — NestJS 12 + SWC + TypeORM + PostgreSQL + Redis（内部 Nest monorepo）
│   ├── docs/        @walnut/docs        — VitePress 文档站
│   ├── desktop/     @walnut/desktop     — Electron 45 壳（loopback 承载 admin dist + 反代后端）
│   ├── mobile-app/  @walnut/mobile-app  — Vue 3 + Vite + Capacitor Android（原生工程在 infra/native/android）
│   └── miniapp/     @walnut/miniapp     — weapp-vite 7 + wevu + Vue 3 SFC（微信小程序）
├── packages/
│   ├── platform-any/                — 平台无关（CJS 双模构建 / 纯类型 / 纯工具 / 机制层 / SDK 目录组）
│   │   ├── contract/    @walnut/contract   — 类型与常量（响应码、枚举、分页、路由契约）
│   │   ├── types/       @walnut/types      — 纯类型声明（只有前端消费）
│   │   ├── utils-core/  @walnut/utils      — 两端同源的纯函数（签名原文、对象扁平化）
│   │   ├── http/        @walnut/http       — axios 机制层（实例 + adapter 链；不认识业务码）
│   │   └── sdk/                            — SDK 目录组容器（无 package.json；sign / crypto / storage / auth）
│   │       ├── sign/    @walnut/sign-sdk   — 请求签名 JS SDK（多端 ESM/CJS + 单文件 IIFE；native v1 三头）
│   │       ├── crypto/  @walnut/crypto-sdk — 无状态密码学机制 SDK（AES-GCM / RSA-OAEP / v1 信封 / KAT；admin + Web）
│   │       ├── storage/ @walnut/storage-sdk— 加密 KV / keyring / 记录 v2 + AAD / rotation 核心（Web adapter / 旧主密钥迁移在 @walnut/client）
│   │       └── auth/    @walnut/auth-sdk   — 认证 / 会话编排 SDK（单飞 / version / 签名材料 / 清理；admin / miniapp / mobile）
│   ├── business/                    — 业务封装层目录组（与 platform-any / platform-web 同级；跨端业务编排，不含 UI）
│   │   └── request/     @walnut/request    — 业务请求层（响应码策略 / 重试预算 / 单飞 / 陈旧守卫 / 40102-rotate；admin / miniapp / mobile 已接入；源码直消费，不是 SDK）
│   ├── platform-web/                — 浏览器 / Vue（源码直消费，不构建）
│   │   ├── client/      @walnut/client     — 浏览器工具 + Vue composables
│   │   ├── hoc/         @walnut/hoc        — 值语义 codec 与乐观壳异步组件
│   │   └── ui/                              — UI 目录组（base / composite / motion / plugin）
│   └── generated/                   — 零手写的生成物包
│       └── api-types/   @walnut/api-types  — 由 openapi.json 生成的 API 类型
├── tooling/                         — 工具链包（与 apps、packages 同级，见 ADR 0028）
│   ├── tsconfig/          @walnut/tsconfig          — 纯 JSON tsconfig 预设（base / ts / vue）
│   ├── eslint-config/     @walnut/eslint-config     — 共享 ESLint 预设（base / vue / nest）
│   ├── commitlint-config/ @walnut/commitlint-config — commitlint 规则
│   ├── vitest-config/     @walnut/vitest-config     — 共享 Vitest 预设（发现规则 / 环境 / 覆盖率）
│   ├── vite-config/       @walnut/vite-config       — Vite 插件表 / 开发代理 / env schema / 构建期读写
│   ├── scripts/           @walnut/scripts           — 仓库级脚本：lib / ci 门禁 / env 加解密 + bin（清单见其 package.json 的 `bin` 字段）
│   └── release/           @walnut/release           — 发版编排（bin walnut-release）
├── turbo.json                    — Turborepo pipeline
└── pnpm-workspace.yaml           — pnpm workspace + 版本策略（versioning.fixed 唯一真源）
```

> 说明：业务层 `packages/business/` 与 `platform-any` / `platform-web` 同级（判据见其 README，决策见 ADR 0052）；`@walnut/request` 仍是
> `kind-lib` + `platform-any` + `layer-infra`，不新造 platform tag。SDK 目录组现有 `sdk/sign`、`sdk/crypto`、`sdk/storage`、`sdk/auth`
> 四个已落地子包（`@walnut/sign-sdk` / `@walnut/crypto-sdk` / `@walnut/storage-sdk` / `@walnut/auth-sdk`）；`auth` 已接 admin / miniapp / mobile，`storage` 已接 Web / admin / miniapp / mobile；见 [ADR 0053](./apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md) 与
> [存储 / 加密 / 密钥 SDK 计划](./apps/docs/src/zh-CN/content/plans/storage-crypto-sdk-plan.md)。
> Round5 已完成四 SDK 独立审计与加固、四包统一 tsdown 打包（ESM / CJS / `.d.ts` / IIFE / 混淆单行 `.min.js` / verify，version 0.2.8）与 85 码错误码矩阵；入口见 [Round5 四 SDK 独立审计](./apps/docs/src/zh-CN/content/monorepo/sdk-audit-round5.md)、[四端签名与加密覆盖矩阵](./apps/docs/src/zh-CN/content/shared/sign-four-end-coverage.md) 与 [四端错误码决策矩阵](./apps/docs/src/zh-CN/content/backend/permissions/error-code-matrix.md)。
> **Round6（最终 HEAD `fa6d86a3`）** 已完成 native 四端 browser-only（设备 RSA + PoP）、`exportKey` 客户端统一、R1b realm 复用、R2 PoP、R4 strict、auth P2 / RT、storage 加固 + 旧 APK 升级 E2E、error P2，并落页签名 v2 调研 / 计划 / ADR 0054（Proposed，未实施）；入口见 [Round6 实现摘要](./apps/docs/src/zh-CN/content/monorepo/round6-native-rsa-exportkey.md)、[请求签名加固计划](./apps/docs/src/zh-CN/content/plans/request-signing-hardening-plan.md) 与 [ADR 0054](./apps/docs/src/zh-CN/content/adr/0054-request-signing-hardening-v2-and-device-proof.md)。
> **Round7（2026-12-20，最终收口 `b90f8a94`；E2E 阶段 `a573de31` / `b6c56772`）** 已完成 **Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 UA / `ticketId`；wire body SHA-256；默认 `dual` + 高敏清单；四端全量 + 匿名单因子）、**一次性 step-up ticket**（替代 15 分钟 `sensitive_op:*`；`X-Sign-Ticket` 原子消费）、**响应签名**（`X-Response-Sign`；共享白名单；客户端 fail-closed）、**R2-B**（旧钥 proof / reset）与**旧签名退役**（`/security/sign/miniapp/key` 40400；旧拦截器 / `SIGN_CREDENTIALS` 删除）；ADR 0054 → `Accepted`，P1/P2（per-session 非对称 / DPoP / RFC 9421 / mTLS / 自托管 / R1b）仅文档未实施；入口见 [Round7 实现摘要](./apps/docs/src/zh-CN/content/monorepo/round7-signing-hardening.md)、[四端 SDK 架构与 Sign v2 数据流](./apps/docs/src/zh-CN/content/plans/request-signing-architecture.md)、[Round7 流程媒体](./apps/docs/src/zh-CN/content/monorepo/round7-flow-media.md) 与 [P1/P2 与长期路线](./apps/docs/src/zh-CN/content/plans/request-signing-p1-p2-longterm-plan.md)。最终测试 / 门禁 / E2E 读数与发布占位（0.3.0）见 gitignored `verification-artifacts/2026-12-20-round7/reports/final-round7-summary.md`。

> 架构决策见 [`apps/docs/src/zh-CN/content/`](./apps/docs/src/zh-CN/content/)：
> [monorepo 架构](./apps/docs/src/zh-CN/content/monorepo/) · [ADR](./apps/docs/src/zh-CN/content/adr/) ·
> [归档设计/评审](./apps/docs/src/zh-CN/content/archive/)。
> 给 AI agent 的工作指引见 [`AGENTS.md`](./AGENTS.md)。

## Quick Start

**Requirements:** Node.js >= 24.24.0, pnpm >= 12.10.0

```bash
pnpm install

# 仓库级命令入口：命令表在 tooling/scripts/src/lib/commands.ts
pnpm walnut              # 不带参数进多选；--list 列全部；pnpm walnut <id> 直接执行

# Start dev servers
pnpm dev                 # 前端 + 后端（前端 → http://127.0.0.1:3100；后端需 PostgreSQL + Redis）
pnpm walnut dev:server   # 只起后端
pnpm walnut dev:docs     # 只起文档站 → http://localhost:8886

# 只起前端（不需要 Mongo + Redis，也没有后端那一路的日志）
pnpm exec turbo dev --filter=@walnut/admin

# Build
pnpm build               # 全量（packages → apps）
pnpm walnut build:admin
pnpm walnut build:server
pnpm walnut build:docs

# Lint & type check & test
pnpm lint                # 各包的 lint 任务
pnpm walnut lint:root    # 只 lint 根级配置
pnpm types:check         # 全仓类型检查
pnpm test                # vitest（哪些包有 test 任务以各包 package.json 为准）
pnpm prepush             # 推送前门禁表（tooling/scripts/src/ci/prepush.ts，并行）
```

## History

This monorepo was created by merging three previously separate repositories:

- [walnut-admin-client](https://github.com/walnut-admin/walnut-admin-client) — Vue3 frontend (now `apps/admin/`)
- [walnut-admin-server](https://github.com/walnut-admin/walnut-admin-server) — NestJS backend (now `apps/server/`)
- [walnut-admin-doc](https://github.com/walnut-admin/walnut-admin-doc) — Vitepress docs (now `apps/docs/`)

See [`apps/docs/src/zh-CN/content/`](./apps/docs/src/zh-CN/content/) for the architecture documentation and refactor roadmap ([monorepo architecture](./apps/docs/src/zh-CN/content/monorepo/) / [ADRs](./apps/docs/src/zh-CN/content/adr/) / [archived design & review docs](./apps/docs/src/zh-CN/content/archive/)), and [`AGENTS.md`](./AGENTS.md) for the agent-facing guide.
