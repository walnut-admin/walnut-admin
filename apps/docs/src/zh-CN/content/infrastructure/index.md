---
docType: guide
owner: docs
---

# 基础设施

> **定位**：Walnut Admin 文档站的「基础设施」分区入口，覆盖 CI 门禁、供应链扫描、周期 E2E、发布与部署、镜像运维和线上数据通道。
> **读者**：要改 workflow、查一次 run 为什么红、准备发版或回滚、需要导出线上数据或采集线上证据的人。
> **权威边界**：workflow 行为以 `.github/workflows/` 为准；服务器操作见 `deploy/README.md`；命令入口与实现以 `tooling/scripts/src/lib/commands.ts` 和 `tooling/scripts/src/ci/` 为准。本分区解释这些源文件，冲突时以源文件为准。

## 分区地图

| 方向         | 入口                                                                                                                                                                          | 说明                                                                             |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| CI 总览      | [CI 流程总览](/content/infrastructure/ci/)                                                                                                                                    | 分类地图、触发矩阵、总览流程图、阅读路径与统一约定                               |
| 合并前门禁   | [ci.yml](/content/infrastructure/ci/ci)、[workflow-lint.yml](/content/infrastructure/ci/workflow-lint)、[dependency-review.yml](/content/infrastructure/ci/dependency-review) | 质量与构建、workflow 语法、PR 依赖增量                                           |
| 周期安全     | [osv-scanner.yml](/content/infrastructure/ci/osv-scanner)                                                                                                                     | 每周定时 / 手动 dispatch 的跨源漏洞扫描（不进 PR）                               |
| 周期验证     | [e2e.yml](/content/infrastructure/ci/e2e)                                                                                                                                     | nightly 全链路 E2E 矩阵与全量 integration                                        |
| 发布交付     | [release.yml](/content/infrastructure/ci/release)、[deploy.yml](/content/infrastructure/ci/deploy)、[warm-registry-base.yml](/content/infrastructure/ci/warm-registry-base)   | tag 守卫与发版质量复核、镜像构建、Release 资产、自动部署、手动回滚与基础镜像预暖 |
| 运维数据     | [db-export.yml](/content/infrastructure/ci/db-export)、[diagnose-server.yml](/content/infrastructure/ci/diagnose-server)                                                      | 生产库导出回灌、只读线上诊断                                                     |
| 容器构建深潜 | [CI/CD 与容器构建](/content/monorepo/ci-cd)                                                                                                                                   | 薄镜像分层、staging、镜像仓库策略、post-verify 与产物安全门禁                    |

## 按任务阅读

| 你现在要做什么                             | 阅读顺序                                                                                                                                                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 第一次了解整条流水线                       | [CI 流程总览](/content/infrastructure/ci/) → [ci.yml](/content/infrastructure/ci/ci) → [release.yml](/content/infrastructure/ci/release) → [deploy.yml](/content/infrastructure/ci/deploy)                                   |
| 改 workflow，或 workflow 校验失败          | [workflow-lint.yml](/content/infrastructure/ci/workflow-lint) → [CI 流程总览 · 统一约定](/content/infrastructure/ci/#统一约定) → 对应单篇                                                                                    |
| PR 被依赖检查拦住，或每周安全扫描告警      | [dependency-review.yml](/content/infrastructure/ci/dependency-review) → [osv-scanner.yml](/content/infrastructure/ci/osv-scanner) → [依赖安全](/content/dependencies/security/)                                              |
| 发版、回滚、补发或基础镜像变更             | [发布 & 发版指南](/content/monorepo/release) → [release.yml](/content/infrastructure/ci/release) → [deploy.yml](/content/infrastructure/ci/deploy) → [warm-registry-base.yml](/content/infrastructure/ci/warm-registry-base) |
| 夜间 E2E 或 integration 红灯               | [e2e.yml](/content/infrastructure/ci/e2e) → [E2E 测试](/content/testing/e2e-testing) → [一推一测试](/content/testing/one-push-one-test)                                                                                      |
| 把线上参考数据改回仓库，或采集线上故障证据 | [db-export.yml](/content/infrastructure/ci/db-export) / [diagnose-server.yml](/content/infrastructure/ci/diagnose-server) → `deploy/README.md`                                                                               |
| 查镜像为何分层、为何要这样构建与验证       | [CI/CD 与容器构建](/content/monorepo/ci-cd) → [release.yml](/content/infrastructure/ci/release) → [deploy.yml](/content/infrastructure/ci/deploy)                                                                            |

## 与相邻章节的边界

- **workflow 行为**（触发、权限、并发、密钥、产物、job 依赖）归本分区：先看[CI 流程总览](/content/infrastructure/ci/)，再按 workflow 进入单篇。
- **测试策略与证据口径**归[测试章节](/content/testing/)；E2E 的 CI 编排看 [e2e.yml](/content/infrastructure/ci/e2e)，断言与证据规范仍以测试章节与 `apps/e2e/AGENTS.md` 为准。
- **依赖安全规则、账本与三档处置**归[依赖安全](/content/dependencies/security/)；PR 增量信号看 [dependency-review.yml](/content/infrastructure/ci/dependency-review)，周期扫描看 [osv-scanner.yml](/content/infrastructure/ci/osv-scanner)。
- **发版命令、版本意图与 changelog**归[发布 & 发版指南](/content/monorepo/release)；解密与密钥管理归[环境变量加密管理](/content/monorepo/env-management)；服务器初始化、证书与日常运维操作以 `deploy/README.md` 为准。
- **容器构建、镜像仓库与门禁设计深潜**留在 [CI/CD 与容器构建](/content/monorepo/ci-cd)；该页不再重复 workflow 触发矩阵与单篇细节。

## 维护约定

1. **一 workflow 一单篇**：单篇文件与 workflow 同名（去掉 `.yml`），放在 `content/infrastructure/ci/` 下；总览分类地图、触发矩阵与 `zh.ts` 的 sidebar 同步登记。
2. **改 workflow 就同步文档**：触发、权限、并发、密钥、产物或 job 依赖发生变化时，同时更新总览与对应单篇，不只改 workflow。
3. **事实源唯一**：不在文档里维护第二份 workflow YAML；只解释行为并指向 `.github/workflows/`。正文里的 GitHub 表达式放在围栏代码块内，避免 VitePress 把表达式当作插值。
4. **不写易腐烂的计数**：不写 workflow 数量、job 数量、步骤数或条目数；用分类、名称与判据表达。

## 相关入口

- [CI 流程总览](/content/infrastructure/ci/) · [CI/CD 与容器构建](/content/monorepo/ci-cd)
- [发布 & 发版指南](/content/monorepo/release) · [环境变量加密管理](/content/monorepo/env-management)
- [依赖安全](/content/dependencies/security/) · [测试总览](/content/testing/) · [一推一测试](/content/testing/one-push-one-test)
- [ADR 0009：CI 质量门禁](/content/adr/0009-ci-quality-gates)
