---
docType: reference
owner: monorepo
---

# pnpm Catalog

## 概述

Walnut Admin 使用 **pnpm catalog + `catalogMode: strict`** 集中管理所有外部依赖版本。全部外部依赖的版本号在 `pnpm-workspace.yaml` 的 `catalog:` 段落中统一定义（判据：该段的键数；条目随增删变化，以该段为准），所有 `package.json` 只能写 `"catalog:"` 引用，不允许直接写版本号。

## 我们做了什么

### 1. 启用 `catalogMode: strict`

```yaml
# pnpm-workspace.yaml
catalogMode: strict
```

这是 pnpm 10.12+ 的原生强制机制。如果任何 `package.json` 中写了直接版本号（如 `"vue": "^3.5.34"`）而非 `"catalog:"`，`pnpm install` 会直接报错失败。

**收益**：

- **版本漂移零容忍** —— 不允许 `pnpm add` 不带 `--save-catalog` 引入新依赖
- **运行时强制** —— 比 ESLint 规则更强，不依赖开发者记得这条规范
- **一行配置** —— 零维护成本

### 2. 版本锁死为精确版本

```yaml
catalog:
  vue: 3.5.34 # ✅ 精确，没有 ^ 或 ~
  # ✅ 精确；包面是 TNB（npm 别名 + 桥接串），不是 stock 6.0.3 —— 见下方「关键配置」
  typescript: npm:typescript-native-bridge@6.0.3-bridge.19.tsgo.7.0.2
```

**不允许**使用 semver range（`^`、`~`、`>=`）。所有依赖版本精确锁死，确保所有环境（开发机、CI、部署）安装到完全相同的版本。

### 3. 内部包使用 `workspace:*` 协议

```jsonc
// apps/admin/package.json
{
  "dependencies": {
    "@walnut/contract": "workspace:*", // pnpm workspace 内部包
    "@walnut/utils": "workspace:*",
    "vue": "catalog:", // 外部包走 catalog
  },
}
```

`workspace:*` 在开发时通过 pnpm symlink 指向本地包，发布时自动替换为实际版本号。`catalog:` 用于外部 npm 包。

### 4. 与 Dependabot/Renovate 配合

将 `pnpm-workspace.yaml` 加入 Dependabot 的监控范围后，catalog 依赖更新可以**一键提 PR**——改一行 catalog，所有包同步到位。不再需要跑 N 个 package.json 逐个改版本号。

> 注：版本升级仍以 catalog 变更与人工批次为主；`deps` 操作入口、校验命令与可选 Renovate 的边界见 [依赖安全](/content/dependencies/security/) 章节。

## 没做什么 / 为什么

### 现状：依赖全量进 catalog

当前是**全量 catalog**——不仅多包共用的依赖，连 NestJS 全家桶、阿里云 SDK、docs 专用插件等单包独有依赖也都在 `catalog:` 段落中集中管理。catalog 实际承担了"全部外部依赖版本的单一事实来源"角色，配合 `catalogMode: strict` 保证没有任何 `package.json` 直接写版本号。

### 不用 Named Catalogs

pnpm 的 named catalogs（`catalogs:` 而非 `catalog:`）支持分组管理——比如 `catalogs.legacy` 和 `catalogs.modern` 各自锁定不同版本。Walnut Admin 不需要——所有包的依赖版本完全统一，没有"部分包锁定不同版本"的场景。

---

## 关键配置

```yaml
# pnpm-workspace.yaml（精简示例）
packages:
  - 'apps/*'
  - 'packages/platform-any/*'
  - 'packages/platform-any/sdk/*' # SDK 目录组容器（sdk/sign → @walnut/sign-sdk）
  - 'packages/platform-web/*'
  - 'packages/generated/*'
  - 'tooling/*'

catalogMode: strict

catalog:
  vue: 3.5.34
  typescript: npm:typescript-native-bridge@6.0.3-bridge.19.tsgo.7.0.2
  eslint: 10.3.0
  turbo: 2.11.2
  # ... 231 条目（键数以 pnpm-workspace.yaml 为准；2026-11-28 清点）
```

## 添加新依赖的流程

```bash
# 1. 查最新精确版本
npm view <包名> version

# 2. 编辑 pnpm-workspace.yaml，在 catalog 段按字母序插入
#    '新包名': 1.2.3

# 3. 在目标 package.json 中引用
#    "新包名": "catalog:"

# 4. 安装
pnpm install
```

---

## 相关 ADR

- [ADR-0011: Dependency Governance & Release Pipeline](/content/adr/0011-dependency-governance-release.md)
- [ADR-0012: Frontend-Backend Toolchain Divergence](/content/adr/0012-toolchain-divergence.md)（Decision 5: Strict Hoisting）
- [依赖安全：三档处置、账本与门禁](/content/dependencies/security/policy) — 升级、override 与例外登记的处置判据
