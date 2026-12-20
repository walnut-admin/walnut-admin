---
docType: guide
owner: docs
---

# 简介

## Walnut Admin 是什么

Walnut Admin 是一个**全栈 TypeScript monorepo**，用 Turborepo + pnpm workspaces 管理多包，提供开箱即用的企业级中后台方案。

仓库由多个应用与共享包组成，**包清单以 `pnpm-workspace.yaml` 与各目录的 `package.json` 为准**（这里不抄会腐烂的包数）。先认应用：

| 应用              | 技术栈                                | 说明                                                  |
| ----------------- | ------------------------------------- | ----------------------------------------------------- |
| `apps/admin`      | Vue 3 + Vite + Naive UI + UnoCSS      | 中后台 SPA：动态菜单、按钮级权限、二次封装组件        |
| `apps/server`     | NestJS + PostgreSQL（TypeORM）+ Redis | 后端 API：认证 / 授权 / 会话 / 设备 / 策略中心 / 审计 |
| `apps/desktop`    | Electron                              | 桌面壳：loopback 承载 admin 构建产物 + 反代后端       |
| `apps/miniapp`    | weapp-vite + wevu + Vue 3             | 微信小程序端                                          |
| `apps/mobile-app` | Capacitor + Vue 3                     | Android APP 端                                        |
| `apps/docs`       | VitePress                             | 本文档站                                              |

各端的认证、请求签名、错误码与测试面按**三套端**组织：Web+Desktop 共用一套、小程序一套、APP 一套。

## 先读什么

| 你想知道                     | 去哪                                                          |
| ---------------------------- | ------------------------------------------------------------- |
| 文档怎么读、先看哪篇         | [文档怎么读](/content/start/)                                 |
| 仓库怎么组织、新东西放哪     | [Monorepo 架构地图](/content/monorepo/architecture)           |
| 后端怎么分层、Guard 链怎么走 | [后端架构](/content/backend/architecture)                     |
| 认证与设备流程、错误码表现   | [流程总览](/content/flows/) ｜ [错误码总览](/content/errors/) |
| 为什么这样设计               | [ADR 索引](/content/adr/)                                     |
| 现在做到哪、下一步           | [路线图总览](/content/roadmap/)                               |

## 所需知识

- **前端**：[Vue 3](https://vuejs.org/)、[Vite](https://vitejs.dev/)、[TypeScript](https://www.typescriptlang.org/)、[Naive UI](https://www.naiveui.com/)、[UnoCSS](https://unocss.dev/)、[Pinia](https://pinia.vuejs.org/)、[Vue Router](https://router.vuejs.org/)。
- **后端**：[NestJS](https://nestjs.com/)、[PostgreSQL](https://www.postgresql.org/) + [TypeORM](https://typeorm.io/)、[Redis](https://redis.io/)、[SWC](https://swc.rs/)。
- **工程化**：[pnpm](https://pnpm.io/)（workspace + catalog）、[Turborepo](https://turbo.build/repo/docs)、[ESLint](https://eslint.org/)、[lefthook](https://lefthook.dev/)、[git-cliff](https://git-cliff.org/)。

## 仓库地址

- [walnut-admin](https://github.com/walnut-admin/walnut-admin) — monorepo 主仓库
- [在线演示](https://www.walnut-admin.com/)
- [文档站](https://walnut-admin-doc.netlify.app/)

## 参与贡献

- [Discord 讨论](https://discord.gg/kfVuasVXs2)
- [GitHub Discussions](https://github.com/orgs/walnut-admin/discussions)
- 改文档前先看 [文档怎么更新](/content/start/contributing)。
