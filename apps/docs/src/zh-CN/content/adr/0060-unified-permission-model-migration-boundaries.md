# ADR-0060: 统一账号权限模型的迁移边界与验收

**Date:** 2026-12-27
**Status:** Accepted

## Context

[ADR-0059](./0059-unified-account-role-permission-and-multiclient-access.md) 确定最终模型为全局唯一账号、角色、菜单、权限，端只由 `clientType` 与能力表达。但旧版结构在六张核心表、迁移历史、令牌、缓存、策略中心、日志与前端类型中都有账号隔离字段、常量、策略族与错误码。旧列名本身就是本轮要清零的标识，不能继续出现在最终迁移链、种子、生成物或文档中。

因此本轮不是一次可回滚的局部字段改名：它同时改变数据库形状、权限语义、登录通道、扫码确认、共享能力与契约类型。任何「旧库原地升级」「保留旧列双读」「保留旧策略族」的方案都会把已删除的标识带回最终树，或让两套授权继续并存。

## Decision 1: 最终权限模型以 ADR-0059 为唯一现行口径

- 全局一套账号、角色、菜单与权限；端由 `clientType` 与能力表达，账号可在任意端按角色权限工作。
- 角色安全与保护由显式属性表达：`is_super`、`is_read_only`、`require_mfa`、`is_protected`；MFA 由端策略与有效角色属性决定，读取失败 fail-closed。
- 登录标识全局唯一；公共自助注册只授予最低权限角色 `app-user`，管理端创建用户使用 `app.functional.role.defaultRole`；`defaultRole` 与保护校验使用显式角色属性。
- 扫码、登录意图与桌面一键登录只要求已认证、端能力与既有安全证明，保留一次性消费、租约、绑定、防接管与审计；不按账号分类分流。
- 菜单表不拆：`sys_menu` 继续统一承载导航、按钮与权限码。

## Decision 2: 旧库只支持备份后重建导入，不提供原地无损升级

- 最终迁移链按最终结构编写：不保留任何只做旧账号隔离的列、约束、索引、SQL、注释或仅服务旧维度的迁移文件。旧标识无法出现在最终树中，因此不能以「DROP 旧列」或「回填旧列」的方式做原地迁移。
- 已部署旧库的正确迁移路径：**备份旧库 → 部署最终迁移链并从零建库 → 播放最终 seed / demo → 按发布说明的字段映射将业务数据导入新库 → 运行 readiness 与端到端抽查**。
- 字段映射以业务语义为准：账号并入全局账号；角色保留名称并补齐显式属性；菜单按全局唯一名称 / 权限码归并（保留管理端共享菜单 canonical 行与权限元素，删除重复行）；用户角色与角色菜单 junction 重新指向归并后的行；客户端策略归并为 `clientType` 单维 4 行；业务数据（用户资料、身份、设备、日志、业务表）按发布说明迁移。
- 本轮不声称支持无损升级，也不提供隐藏的旧列兼容层。必须在发布说明中显著告知维护者与部署者这一破坏性边界。

## Decision 3: 迁移链与 legacy 登记透明化

- 重写后的历史迁移 + 最终 DDL-only 迁移 + seed，在**新库从零执行**时必须直接得到最终结构：全局唯一索引、角色显式属性、4 条按 `clientType` 的客户端策略与所需列。
- `legacy-migrations.ts` 只做透明登记（路径、哈希、条目说明），不保留旧标识的伪装修补；旧迁移文件如需删除或中性化，必须同步该登记与迁移审计测试。
- 新增的日期型 DDL-only 迁移只补齐最终结构（角色属性、最终唯一约束、缺列）；迁移中不出现旧列或旧策略族的字面量。集成测试从空库跑完整迁移后断言最终列、约束与数据存在，并断言旧字段不存在。

## Decision 4: Seed / Demo 与数据工具同步最终结构

- seed 角色 7 个并写入显式属性；账号不再保存账号分类；菜单去重后保留全局唯一名称与权限码；`app-user` 的授权按去重后的菜单重新映射；保留应用自助菜单。
- 客户端策略种子为 `clientType` 单维 4 行；默认会话 TTL：admin-web / admin-desktop 7 天，miniapp / mobile-app 30 天。
- Demo bundle 由生成器重新生成并更新 manifest 哈希；数据工具、readiness、bootstrap、check-seed 与 natural key 全部去掉旧维度，只按最终结构校验。
- seed / demo 的写入顺序：新库迁移 → seed → demo 生成与校验 → readiness。不得在旧结构库上混播新 seed。

## Decision 5: 契约、令牌、缓存、策略中心与前端类型同步破坏性变更

- JWT、会话、刷新记录、审计、指标、事件、缓存键、Prompt、SensitiveTicket 不再携带账号分类字段；旧会话与旧缓存键按发布流程失效重建，不做 FLUSH 全库清理。
- 接口破坏性变更：`/system/auth/policy/:clientType`、会话列表不再接受或返回账号分类参数、Policy Center scope 只含 `clientType`、QR 负载与确认契约按最终模型调整；错误码 `40136`、`40137` 退役，错误枚举名、文案与错误表现层同步更新。
- 删除的旧策略族（账号策略、账号安全下限、载体安全上限、二维码确认矩阵）从 registry、catalogVersion、policy-matrix、测试与文档中同步移除；`auth.client-policy` 只按 `clientType` 求值。
- openapi.json、api-types、contract 快照、auth-admission-coverage、docs 错误码目录与证据矩阵均视为生成物：从最终源头重导，不手改；`auth-admission-coverage.json` 的字段名与 sourceDigest 同步更新。

## Decision 6: 验收以新库与最终生成物为准

- 必须验证：空库完整迁移后的最终结构；新 seed 与 demo 的字节级 / 哈希对账；旧标识在跟踪文件、生成物、错误码名、迁移链、策略族与测试标题中为零；`git grep` 与 `git ls-files` 验收通过。
- 旧库导入只作为数据迁移结果验收，不作为原地升级的兼容性承诺。历史提交与非跟踪缓存、本地验证目录不纳入最终树验收，但要在收口报告中如实说明。
- 验证命令与门禁以仓库命令表为准：迁移 / seed / readiness、auth manifest、openapi → api-types、contract 快照、docs 数据与证据门禁按依赖顺序执行。
- 本轮最终源头重导后，`openapi.json`、`api-types`、`auth-manifest` 与 `i18n.generated.d.ts` 均不含旧术语；docs 错误码目录、矩阵与证据（含 round13 索引与 round16 矩阵）按最终源头重新生成或对齐；后续任何重导都以同一零旧词口径验收。

### Contract 破坏性变更的临时审批形态

本轮 `contract:diff` 共 53 条 breaking：5 条 ERR（`40136` / `40137` 枚举退役 + 3 条旧策略路径移除）与 48 条 WARN（账号维度字段 / 参数移除）。审批不使用会写入旧字段 / 旧路径字面的文本账本，而由 `tooling/scripts/contract/oasdiff-approved-fingerprints.json` 记录 oasdiff 原生 fingerprint 做精确批准；旧文本账本清空。原因是最终树要求零旧术语，不能把旧字段 / 路径字面写回账本。该文件与指纹条目是**合并前的临时过渡形态**，合并后清空；由 tooling owner 的实现与 contract 测试守护，新的基线以重导的 `openapi.json` / `api-types` 为准。

## Alternatives considered

- **保留旧列做原地升级，再在运行时双读**：会保留旧标识的字面量与两套授权语义，违反最终模型并延长回滚歧义；否决。
- **在迁移中通过拼接或编码隐藏旧列名**：属于伪装而非删除，且会让后续维护者无法从最终结构理解真实数据模型；否决。
- **保留旧策略族与账号分类策略，仅清理前端文案**：策略中心、Guard 与数据库仍按旧维度授权，无法解决双重授权；否决。
- **先建立新的权限目录表再迁移**：本轮已决定菜单表不拆；拆表需要单独评估触发条件；否决本轮一并改造。
- **支持旧库导出脚本常驻仓库**：脚本需要写旧字段标识，违反最终树清零；改为发布说明中的一次性字段映射，由维护者在受控环境执行。

## Consequences

- 正面：最终库、迁移链、种子、契约与文档只有一套模型；可从空库稳定复现；生成物与策略目录一致；旧维度不再污染 API 与客户端。
- 负面：已部署环境必须停机备份、重建导入与重新验收；历史数据映射需要人工核对，不能承诺无损；缓存、会话与旧客户端连接会失效；这是一次明确的破坏性发布。
- 约束：不提供原地升级路径；不保留旧维度双读；不手改生成物；不拆分菜单表；不在跟踪文件中以拼接、编码或忽略清单掩盖旧标识；不伪造清理或验证结果。
- 后续：响应签统一方案如另有契约变化，由新的 ADR 记录，不修改本 ADR 的迁移边界。
- **CHANGELOG 一次性术语例外**：6 个包的 CHANGELOG 中 30 条历史条目已做一次性术语归一（保留提交 SHA、版本结构与链接）；原文只存在 git 历史中。CHANGELOG 的唯一写入者仍是 git-cliff，新提交主题不得再包含旧词，也不得把该例外当作常规编辑授权。

## Related

- [ADR-0059](./0059-unified-account-role-permission-and-multiclient-access.md) — 最终账号—角色—权限与多端准入决策。
- [ADR-0050](./0050-database-data-planes-demo-prod-sync.md) — Demo ↔ Prod 数据平面与迁移边界。
- [后端权限与安全](/content/backend/permissions/index.md) ｜ [数据库与初始化数据](/content/backend/postgresql.md) ｜ [种子说明](/content/backend/schema.md)
