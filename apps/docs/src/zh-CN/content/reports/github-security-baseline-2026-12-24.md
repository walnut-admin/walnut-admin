---
docType: report
owner: monorepo
---

# GitHub 安全基线首轮启用报告（2026-12-24）

> **as-of**：2026-12-24 20:53（Asia/Shanghai），`main` @ `b8eb7b554da9116b369002c9e1b540fa10208290`，目标仓库 `walnut-admin/walnut-admin`（public）。
> **范围**：记录 [GitHubSecurityLab/gh-secure](https://github.com/GitHubSecurityLab/gh-secure) 的启用动作、首轮 GitHub 原生扫描读数与未验边界；不逐条确认漏洞、不修复源码、不合并 Dependabot PR。
> **证据**：[CodeQL 运行 51587022214](https://github.com/walnut-admin/walnut-admin/actions/runs/51587022214)、[Code scanning 告警](https://github.com/walnut-admin/walnut-admin/security/code-scanning)、[Secret scanning 告警](https://github.com/walnut-admin/walnut-admin/security/secret-scanning)、[Dependabot 告警](https://github.com/walnut-admin/walnut-admin/security/dependabot)。

## 结论

- `gh secure` 是 GitHub Security Lab 维护的官方 MIT 开源 `gh` 扩展，公开仓免费；它**不是代码扫描器**，而是调用 GitHub API 打开仓库自带的 Branch protection、Private vulnerability reporting、Secret scanning / push protection、Dependabot 与 CodeQL。当前仓库为 public 且账号有 ADMIN 权限，符合使用条件。
- 本次先 `--dry-run` 后实际执行 `gh secure --yes`。Branch protection 原本已启用，被工具跳过且规则保持不变；其余功能完成配置。补开基础 secret scanning 后，`gh secure status` 的六个检查项全部打勾。
- **“全绿”只代表开关打开，不代表安全验收通过**：CodeQL 首轮有 38 条 open 告警，Dependabot 有 6 条，Secret scanning 有 2 条；它们都是规则命中或平台告警，尚未逐条人工确认。
- **Dependabot security updates 与现行策略冲突**：仓库现有调研明确不建议开启该开关。`gh secure --yes` 仍把它打开了，并触发 Dependabot 开出 PR #60、#61。这是后续必须单独处置的偏离，不能把 `gh secure status` 全绿当作目标态。

## 工具与执行

官方说明见 [gh-secure README](https://github.com/GitHubSecurityLab/gh-secure) 与 [GitHub 官方博客](https://github.blog/security/secure-your-repository-in-two-minutes-gh-secure/)。该扩展通过 `gh` 当前登录态操作；私有 / 内部仓的部分能力需要 GitHub Secret Protection 或 GitHub Code Security 许可，本仓不在该范围内。

本机实际安装并执行的入口：

```bash
gh extension install GitHubSecurityLab/gh-secure
gh secure status --repo walnut-admin/walnut-admin
gh secure --yes --dry-run --repo walnut-admin/walnut-admin
gh secure --yes --repo walnut-admin/walnut-admin
```

安装到的扩展仓库 commit 为 `8409f279`（`gh extension list`；对应 tag `v2.0.0-rc.2`），CLI 自报 `gh-secure 1.0.0`。当前安装入口是 Bash 脚本；README 里 Go 2.x 的 `immutable-releases` 不在 `gh secure --help` 中，本次未启用。

| 功能                            | 启用前 | 本次结果                                                                                  |
| ------------------------------- | ------ | ----------------------------------------------------------------------------------------- |
| Branch protection               | 已启用 | 已启用；工具跳过，原有规则未被覆盖                                                        |
| Private vulnerability reporting | 未启用 | 已启用                                                                                    |
| Secret scanning                 | 未启用 | 已启用（人工补开基础扫描）                                                                |
| Secret scanning push protection | 未启用 | 已启用（人工复核，工具首次误报成功）                                                      |
| Dependabot alerts               | 已启用 | 已启用（未改）                                                                            |
| Dependabot security updates     | 未启用 | 已启用（与既有策略冲突）                                                                  |
| Code scanning default setup     | 未配置 | 已配置；Actions / JavaScript / TypeScript / Python 成功，Java/Kotlin 因自动构建失败被移除 |

### 1. push protection 的假成功

第一次 `gh secure --yes` 输出 `Secret scanning push protection enabled`，但紧接着 `gh secure status` 仍显示 push protection 为 ✗；GitHub API 返回 `secret_scanning: disabled`、`secret_scanning_push_protection: disabled`，Secret scanning 告警端点也返回 404。原因是 Bash 脚本只提交了 push protection，并假定 public 仓库会自动启用基础 secret scanning；实际两者需要分别开启。

随后通过仓库 `PATCH` 同时把 `secret_scanning` 与 `secret_scanning_push_protection` 设为 `enabled`，再用 API 与 `gh secure status` 回读确认。上游已有同款问题：[issue #21](https://github.com/GitHubSecurityLab/gh-secure/issues/21)、[issue #25](https://github.com/GitHubSecurityLab/gh-secure/issues/25)。

**不能只信 `gh secure` 的成功文案，写操作后必须回读平台状态。**

### 2. Java/Kotlin 没有进入 CodeQL 覆盖

[CodeQL 运行 51587022214](https://github.com/walnut-admin/walnut-admin/actions/runs/51587022214) 中，`javascript-typescript`、`actions`、`python` 作业成功；`java-kotlin` 在 38 秒后失败，日志为 `ERROR: Could not detect a suitable build command for the source checkout.`。仓库确实有 Android 原生 Kotlin/Java 代码（含生物识别与安全存储插件）和 `infra/native/android` 下的 Gradle 工程，但默认 setup 的 autobuild 没有构建该嵌套工程。

失败后 GitHub 的 `Adjust Configuration` 作业自动把 Java/Kotlin 从默认扫描语言中移除，默认 setup 现在只列 `actions`、`javascript`、`javascript-typescript`、`python`、`typescript`；因此整次 run 的 `conclusion` 是 `success`，但**这不代表 Java/Kotlin 已被扫描**。若要覆盖，需要另行配置 CodeQL advanced setup 的自定义 Android 构建步骤；本次没有改 workflow。

## 首轮扫描读数（open，as-of）

### Code scanning

首轮为 **38 条 open**，按 GitHub 规则的 `security_severity_level` 是 **30 high / 8 medium**。这是机器规则分级，**不是已确认的 30 个高危漏洞**；未做人工可利用性判断。

| 规则                                         | 规则安全级别 | open 数 |
| -------------------------------------------- | ------------ | ------: |
| `js/path-injection`                          | high         |       9 |
| `js/insufficient-password-hash`              | high         |       8 |
| `js/bad-code-sanitization`                   | medium       |       7 |
| `js/incomplete-sanitization`                 | high         |       4 |
| `js/incomplete-multi-character-sanitization` | high         |       2 |
| `js/insufficient-key-size`                   | high         |       2 |
| `js/unvalidated-dynamic-method-call`         | high         |       2 |
| `js/bad-tag-filter`                          | high         |       1 |
| `js/clear-text-logging`                      | high         |       1 |
| `js/polynomial-redos`                        | high         |       1 |
| `js/prototype-pollution-utility`             | medium       |       1 |

命中集中在 `tooling/scripts/src/ci/check-cycles.ts`（4 条）、`tooling/scripts/src/smoke/dist.ts`（4 条）、`apps/desktop/src/main/loopback.ts`（3 条）、`apps/e2e/scripts/static-server.ts`（3 条）；也进入 `apps/server/libs/**` 的 auth / crypto / identity / sse / utils 等路径，以及小程序请求转换代码。完整逐条位置、数据流和处置状态以 [Code scanning 告警页](https://github.com/walnut-admin/walnut-admin/security/code-scanning) 为准。

### Dependabot

**6 条 open**（2 high / 3 medium / 1 low），均为根目录 `pnpm-lock.yaml` 的 npm 依赖。开启 security updates 后触发了更新任务：两条成功并开出 PR，其余四条报 `security_update_not_possible`。

| 告警 | 级别   | 包                        | Advisory              | 更新结果（as-of）                                                                 |
| ---: | ------ | ------------------------- | --------------------- | --------------------------------------------------------------------------------- |
|  418 | high   | `parse5`                  | `GHSA-wp8c-jm64-5g84` | 未生成 PR；可解析最高 7.3.0，最低修复版本 8.1.1                                   |
|  417 | high   | `http-cache-semantics`    | `GHSA-f27v-pv5m-c5g6` | PR [#61](https://github.com/walnut-admin/walnut-admin/pull/61)：4.2.0 → 4.3.0     |
|  421 | medium | `domutils`                | `GHSA-qx47-vpjg-465w` | 未生成 PR；可解析最高 3.2.2，最低修复版本 4.1.0                                   |
|  420 | medium | `postcss-selector-parser` | `GHSA-67xj-gfww-g738` | 未生成 PR；可解析最高 7.1.7，最低修复版本 7.1.8                                   |
|  416 | medium | `cron-parser`             | `GHSA-r9w7-75q6-r884` | 未生成 PR；可解析最高 4.9.0，最低修复版本 5.10.1                                  |
|  419 | low    | `hono`                    | `GHSA-fchq-xxfc-3c5m` | PR [#60](https://github.com/walnut-admin/walnut-admin/pull/60)：4.13.24 → 4.13.28 |

两条 PR 均未验证、未合并，也未因自动开 PR 自动消除告警；6 条告警在快照时仍为 open。

### Secret scanning

**2 条 open**，均为 `tencent_wechat_api_app_id`（Tencent WeChat API App ID），`validity: unknown`、`publicly_leaked: true`，告警 #1 / #2 均创建于 `2026-12-14T12:24:51Z`。位置涉及小程序配置、文档与测试夹具。

这是开启 secret scanning 后回溯呈现的历史告警，不是本次运行新提交的代码。AppID 通常是公开标识而非 AppSecret，但在 `validity` 仍为 unknown 时不能据此直接忽略；应确认实际值用途后再决定是否 dismiss。本报告不复述任何检测到的值。

## 与现行依赖安全策略的冲突

[依赖安全治理调研（2026-12）](/content/industry-research/dependency-security-governance-research.md) §5.3 明确写着：**不开 Dependabot version updates / security updates**，理由是 pnpm catalog 的锁文件破坏 bug 未关，overrides 有被改写 / 丢弃的实证；仓库采用的是以 [Renovate `vulnerabilityAlerts`](/content/dependencies/security/github-adapters.md) 接安全 PR 的路径，并冻结 `pnpm-workspace.overrides`。

`gh secure --yes` 不读取仓库自身策略，无差别开启了 `Dependabot security updates`，随即触发 Dependabot Updates 并创建 PR #60、#61。**这是现行配置与既有策略的直接冲突。** 本报告不改 GitHub 上的开关、不合并这两条 PR；需要单独决定是回退开关并关闭 / 保留待审 PR，还是先按 [依赖安全长期治理计划](/content/plans/dependency-security-longterm-plan.md) 评估并修订策略，不能在“全绿”状态下默认接受。

## 后续

1. **先处理开关冲突**：在确认 pnpm catalog 锁文件风险前，不要把 Dependabot PR #60 / #61 当作可合并的安全更新；回退 Dependabot security updates 或走独立策略变更，二者择一落痕。
2. **人工 triage CodeQL 38 条**：优先看 30 条 high，尤其是 `js/path-injection`（9 条）与 `js/insufficient-password-hash`（8 条）；报告不做漏洞确认，逐条证据在 GitHub 告警页。
3. **补 Android 的 CodeQL 覆盖**：用 advanced setup 明确在 Android 子工程里构建，或显式接受 Java/Kotlin 不在默认扫描范围。
4. **处理 2 条 Secret scanning 告警**：确认 AppID 用途；若确认非机密，在 GitHub 告警页按对应原因 dismiss，并记录判据。
5. **再跑 `gh secure` 时先 `--dry-run`**，并按需只选功能；不能把它的成功文案或全绿计数当作已生效、已扫描或已安全的证据。

## 未验 / 边界

- 未人工确认任何一条 Code scanning / Dependabot / Secret scanning 告警；规则级别和平台状态不等于经证实的漏洞或密钥泄漏。
- 未用真实带密钥的 push 验证 push protection 阻断行为；只验证了开关已通过 API 设为 enabled。
- Java/Kotlin 没有完整的 CodeQL 分析结果；整体 run 的 `success` 不覆盖这个缺口。
- 未对 Dependabot PR #60 / #61 做代码验证或合并；未修复任何依赖或代码。
- 本文是 2026-12-24 的时点快照，open 数、告警状态和依赖版本之后都可能变化。

## 相关

- 现行依赖安全：[依赖安全治理：三档处置、门禁与对账](/content/dependencies/security/policy.md)
- 历史调研：[依赖安全治理调研（2026-12）](/content/industry-research/dependency-security-governance-research.md)
- 治理计划：[依赖安全长期治理计划（D1–D8）](/content/plans/dependency-security-longterm-plan.md)
- 外部资料：[gh-secure](https://github.com/GitHubSecurityLab/gh-secure) ｜ [官方博客](https://github.blog/security/secure-your-repository-in-two-minutes-gh-secure/) ｜ [GitHub secret scanning 设置说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-security-and-analysis-settings-for-your-repository)
