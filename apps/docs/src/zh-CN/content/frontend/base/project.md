---
docType: reference
owner: frontend
---

# <WPageTitle></WPageTitle>

## 一、配置方案的演变

### 1. 早期配置情况

- 采用 **[ESLint] + [Prettier] + [Husky] + [Lint staged] + Commit lint** 的组合方案。
- 存在问题：配置项繁多，导致整体流程复杂。
- 发现冗余：现代 [ESLint] 已内置诸多 [Prettier] 功能，无需单独安装；[Husky] 配置繁琐复杂，适合超大型多成员项目。

### 2. 现行简化方案（参考 <WBaseLink preset="antfu">antfu</WBaseLink> 大佬推荐）

- **核心工具精简**：保留 [ESLint]（flat config）+ oxlint 双轨，格式化交给 oxfmt；弃用 [Husky]，改用更轻量化的 **[lefthook]**（2026-09-23 起；此前是 simple-git-hooks，见 [ADR 0018](/content/adr/0018-git-hooks-lefthook)）。
- 简化逻辑：`pre-commit` 经 [Lint staged] 跑 `oxlint --fix` → `eslint --fix` → `oxfmt --write`；`commit-msg` 由 `commitlint` 校验 `type(scope): subject`（scope 白名单见 `tooling/commitlint-config/index.ts`）；`pre-push` 收敛为单条 `pnpm prepush` 门禁表。

## 二、当前 [ESLint] 配置文件详情

- 位置：项目根目录下的 <WFrontLink path="/eslint.config.ts">`eslint.config.ts`</WFrontLink>（2026-09-23 起全仓配置文件统一为 `.ts`，不再有 `.mjs`；见 [ADR 0019](/content/adr/0019-tsconfig-presets-and-no-mjs)）。
- 内容：
  - 包含一些对默认规则的 override（重写）。
  - 开启 <WBaseLink preset="unocss">unocss</WBaseLink> 的 [ESLint] 配置，涉及样式顺序等校验规则的设置。
- 优势：相比早期需安装一系列 [ESLint] 插件，采用 <WBaseLink preset="antfu">antfu</WBaseLink> 推荐的方案后，配置过程更简洁轻松。

[ESLint]: https://eslint.org/
[Prettier]: https://prettier.io/
[Husky]: https://typicode.github.io/husky/
[Lint staged]: https://github.com/okonet/lint-staged
[lefthook]: https://lefthook.dev/
