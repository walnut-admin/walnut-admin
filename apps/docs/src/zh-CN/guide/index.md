# 旧版指南（归档）

> **这一组是旧版指南，不是当前的入门路径。** 它写于多仓合并与工具链收拢之前，
> 其中「安装 / 启动 / lint」的版本号、命令和目录结构已经过期；`guide/deep/` 里仍有
> 一些实现思路可以参考，但**判断现状一律以代码与下列现行入口为准**。

## 先看这些（现行入口）

| 你想了解                             | 去哪                                       |
| ------------------------------------ | ------------------------------------------ |
| 这个项目是什么、包含哪些端           | [项目介绍](/content/introduction)          |
| 仓库怎么组织、新东西该放哪、常用命令 | [Monorepo 架构与设计](/content/monorepo/)  |
| 前端目录、配置、组件与 hooks         | [前端介绍](/content/frontend/introduction) |
| 后端分层、模块与规范                 | [后端介绍](/content/backend/introduction)  |
| 当前版本与后续方向                   | [路线图总览](/content/roadmap/)            |
| 为什么这样设计                       | [ADR 索引](/content/adr/)                  |

环境与命令不要照旧指南抄：Node / pnpm 版本、`pnpm dev` / `pnpm build` 等入口以
仓库根 [`AGENTS.md`](https://github.com/walnut-admin/walnut-admin/blob/main/AGENTS.md) 与
[Monorepo 架构](/content/monorepo/) 为准。

## 旧指南索引

| 页面                                 | 主题                                       | 现在怎么读                                                                                                                      |
| ------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| [旧版简介](./introduction.md)        | 项目定位、所需前端 / 后端知识、仓库地址    | 定位仍有参考价值；项目现状看[项目介绍](/content/introduction)                                                                   |
| [旧版开始](./start.md)               | 环境准备、VSCode 插件、clone 与安装        | ⚠️ 已过期（Node 16 / pnpm 7 / husky）；现行命令见[常用命令](/content/monorepo/)                                                 |
| [项目配置](./configuration.md)       | VSCode snippets、Volar、环境变量           | 前半段仍有参考价值；环境变量一节已更新为 dotenvx 两目录体系，详见[环境变量加密管理](/content/monorepo/env-management)           |
| [旧版项目规范](./lint.md)            | ESLint / commitlint / stylelint / prettier | ⚠️ 页面顶部已自标旧文档；现行口径见 [ESLint 配置](/content/monorepo/eslint) 与 [ADR 0018](/content/adr/0018-git-hooks-lefthook) |
| [配置（深入）](./deep/config.md)     | AppSettings、持久化、存储加密              | 历史实现说明；现状看[前端基础配置总览](/content/frontend/base/)                                                                 |
| [图标（深入）](./deep/icon.md)       | iconify 选型、图标命令与设计               | 选型思路仍可参考；现状看[图标 icon](/content/frontend/base/icon)                                                                |
| [菜单（深入）](./deep/menu.md)       | 动态菜单的数据结构与生成逻辑               | 概念仍适用；接口字段以 `@walnut/api-types` 生成物为准                                                                           |
| [权限（深入）](./deep/permission.md) | 基于角色的权限与 `AppAuthorize`            | 概念仍适用；现状看[权限与安全](/content/backend/permissions/)与[前端组件](/content/frontend/component/)                         |
| [路由（深入）](./deep/route.md)      | 菜单生成路由、动态 `addRoute`              | 概念仍适用；实现细节以代码为准                                                                                                  |
| [状态管理（深入）](./deep/state.md)  | pinia 方案演进、状态模块划分               | 历史演进说明；现模块清单以 `apps/admin/src/store/modules/` 为准                                                                 |
| [选项卡（深入）](./deep/tab.md)      | 多页签、拖拽、持久化与右键菜单             | 历史实现说明；代码位置以仓库为准                                                                                                |

## 相关

- [内容总览](/content) ｜ [Monorepo 架构](/content/monorepo/) ｜ [前端](/content/frontend/introduction) ｜ [后端](/content/backend/introduction) ｜ [ADR](/content/adr/)
