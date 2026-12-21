---
docType: reference
owner: backend
---

# 模块设计总览

> 本目录按**业务域**拆后端模块设计：每篇写接口表、关键流程与已知行为注记。
> 想看分层与组合根，先看 [后端架构](./../architecture.md)；想看跨模块的权限与安全专题，
> 看 [权限与安全](/content/backend/permissions/)；表结构总览见 [数据模型与表设计](./../schema.md)。

## 模块索引

| 模块                                                    | 覆盖范围                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------ |
| [认证全链（auth）](./auth.md)                           | 登录、令牌、会话、realm / clientType 与认证判定点            |
| [安全与 guard 链](./security.md)                        | Guard 顺序、请求安全、数据权限与安全约束                     |
| [系统核心域（system-core）](./system-core.md)           | user / role / menu / dict / lang / locale                    |
| [系统账户外围域（system-account）](./system-account.md) | device / user_device / identity / lock / mfa / preference    |
| [数据域与 techniques（system-data）](./system-data.md)  | deleted / logs / cache / event / queue / task / health       |
| [app 模块族与 shared](./app-shared.md)                  | demo / error / key / setting / monitor / logger / area / ali |

## 读法

- **接口细节**：先读模块页，再按页内链接跳到契约或 OpenAPI 生成物。
- **安全语义**：模块页只写该域的 Guard / 权限注记；跨域口径以
  [Guard 链与安全](./security.md) 与 [权限与安全](/content/backend/permissions/) 为准。
- **现状优先**：模块页是设计说明，和代码冲突时以代码为准，并回改页面。

## 相关

- [后端介绍](./../introduction.md) ｜ [后端架构](./../architecture.md) ｜ [数据模型与表设计](./../schema.md) ｜ [后端规范：DTO 与装饰器](./../dto.md)
