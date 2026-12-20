---
docType: reference
owner: frontend
---

# 前端基础配置总览

> 本目录收 `apps/admin` 的基础设施与工程配置说明：项目结构、UI 库、i18n、Vite 插件、
> axios、图标、路由、第三方依赖与 hooks。组件清单另见 [组件文档](/component/)，功能集成见
> [功能集成](/content/frontend/features/)。

## 页面索引

| 页面                           | 主题                                                 |
| ------------------------------ | ---------------------------------------------------- |
| [简化的项目配置](./project.md) | `apps/admin` 的目录结构、路径别名与基础配置          |
| [naive-ui](./naive-ui.md)      | Naive UI 的接入与二次封装约定                        |
| [i18n](./i18n.md)              | vue-i18n、语言包与词条组织                           |
| [vite 插件](./plugin.md)       | 构建插件、UnoCSS、自动导入边界（已移除 auto-import） |
| [axios](./axios.md)            | 请求层封装、拦截器与错误处理                         |
| [图标 icon](./icon.md)         | iconify 图标方案、图标选择器与构建命令               |
| [路由 router](./router.md)     | 静态路由、动态菜单生成与守卫                         |
| [第三方插件](./vendor.md)      | 引入的第三方库与用途                                 |
| [hooks](./hooks.md)            | 通用 hooks 的组织与使用                              |

## 相关

- [前端介绍](./../introduction.md) ｜ [组件文档](/component/) ｜ [前端功能集成](./../features/) ｜ [Monorepo 架构](/content/monorepo/)
- 旧的深入说明（菜单 / 路由 / 状态 / 权限 / 选项卡）已归档，仅作参考；现行入口见 [前端介绍](./../introduction.md)。
