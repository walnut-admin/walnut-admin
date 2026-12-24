---
docType: guide
owner: monorepo
---

# 依赖安全操作手册：新增 / 升级依赖与告警处置

> **这一页回答什么**：新增依赖、升级、收到漏洞告警或到期复核时，按什么顺序做、改哪些账本、跑哪些命令。
> **读者**：进行依赖改动的开发者 / agent，以及负责告警处置与季度复核的维护者。
> **权威边界**：判据与门禁见 [规则：三档处置、账本与门禁](./policy)，命令语法与退出码见 [工具与命令参考](./commands)；本页只写操作顺序。

## 新增依赖 {#add-dependency}

catalog 的常规机制（精确版本、`catalog:` 协议）以 [pnpm Catalog](/content/monorepo/pnpm-catalog) 为准；本页补上安全与验收步骤。

1. **先确认不需要新依赖**：现有依赖或 workspace 内已有实现能解决时，不新增包。
2. **用操作入口落声明并安装**：`pnpm walnut deps add <pkg>@<exact> --to <workspace-package|root> [--dev]`。命令会记录改动快照；遇到年龄 / 信任策略失败会回滚 catalog、manifest 与锁文件，不会自动改例外、override 或快照，也不会自动选 `latest`。
3. **满足供应链护栏**：
   - 年龄冷却：`minimumReleaseAge` 未满足时等待版本成熟；确不得已才在 `minimumReleaseAgeExclude` 加**精确版本**并写明理由与移除条件，不得用范围或名称通配。
   - 构建脚本：默认不加 `allowBuilds`；确实需要时只放行已核验的精确版本，显式写 `true` 并写理由；其他条目保持显式 `false` / `true`。
   - 信任策略：`trustPolicy: no-downgrade` 被触发时优先换有 provenance 的版本；不要整体关闭策略；确需 `trustPolicyExclude` 时只写精确版本并留下审核依据。
   - 传递依赖不得走 git 或 tarball：`blockExoticSubdeps` 保持开启。
4. **本地验收**：`deps add` 成功后会自动跑 `deps verify`；独立复核可再跑一次。它串起 `deps:policy`、catalog↔锁文件锁步、syncpack、dedupe 卫生与 `audit:check`。
5. **按改动面补验证**：改动涉及的构建、类型检查与测试；跨 major 的依赖升级按 [规则页](./policy) 的真实调用面验收。新增依赖若带来已知 critical / high，不要合入；转告警处置流程。
6. **PR 交付**：包含 catalog / manifest / 锁文件改动；不要把例外登记、快照或投影混进无关 PR；若改了账本，按下面的告警处置再跑 `security:sync`。

## 升级依赖 {#upgrade-dependency}

- **普通升级**：用 `pnpm walnut deps upgrade <pkg>@<exact>`（成功后自动跑 `verify`），或先改 catalog 精确版本再 `pnpm install`；不要手改 `pnpm-lock.yaml`。之后按改动面跑构建 / 测试。
- **catalog 与锁文件锁步**：改了声明而忘记安装时，`lint:lockfile` 与 CI 的 frozen install 会变红；不要用 `--no-frozen-lockfile` 掩盖。
- **跨 major**：按真实运行时调用面验证；必要时按规则写 selective override 的四件套注释。Renovate PR 只是可选适配器提供的 PR 入口，验收仍以本地门禁为准（见 [可选适配器：GitHub](./github-adapters)）。
- **override 退役**：上游声明范围已允许修复版本、锁文件也解析到修复版本时，解除对应 override；解除后重跑 `deps verify` 与测试。

## 告警处置 {#alert-triage}

告警可以来自 `audit:check`、OSV 扫描、dependency-review（可选）或 GitHub Dependabot / Renovate（可选）。**入口不同，流程相同；核心流程不依赖 GitHub。**

1. **定位真实副本**：`pnpm -C <importer> why <pkg>`，或读 `pnpm-lock.yaml` 的 `importers:` / `packages:`。同一个包可能有多条 major 并存，必须逐副本与 advisory 的 vulnerable range 对齐。
2. **判可达性**：运行期可达 / 仅构建期 / 仅 docs / 装了不加载。判据要说出链路证据（哪条边、哪个 adapter、哪个 bin）；判不了就按可达处理。
3. **选三档**：
   - 可达且有兼容补丁：**升级**（档一），用 `deps upgrade` 或直接改 catalog / 声明。
   - 可达、范围允许但锁文件不跟：**override**（档二），写精确版本与四件套注释，并做真实验证。
   - 可达但无补丁：换包 / 升父包 / 等上游；暂存真实欠账走 `audit:baseline` 写入 `audit-baseline.json`，并在 PR 里留 review。
   - 确认不可达：**例外登记**（档三），写进 `dependency-exceptions.yaml`，带 `criteria`、`owner`、`review-by`、`reason`、`advisories`。
4. **落账并重新生成投影**：
   - 改例外登记或审计快照后，跑 `pnpm walnut security:sync` 重建 `osv-scanner.toml`。使用 GitHub 适配器时，另跑 `pnpm walnut security:reconcile --emit-triage-rule` 重新生成规则文本投影；它不是核心流程的一部分。不要手改投影。
   - 审计快照只在确认真实可达且暂未修时由 `pnpm walnut audit:baseline --reason "<指针>"` 更新；新增可达欠账不是静默接受的快捷键。
   - 既不是例外、也不是真实欠账的新增命中，按第 3 步继续处置，不能只改快照了事。
5. **验收**：`pnpm walnut deps verify`、`pnpm walnut osv:scan`，以及改动涉及的构建 / 测试。OSV 本地缺工具时 SKIP（退出码 3）；CI 侧缺工具不能读作通过。
6. **GitHub 侧（可选）**：只有使用 GitHub 适配器时，才在本地账本与投影一致后跑 `pnpm walnut security:reconcile` 只读对账；dismiss 只允许针对例外登记覆盖的告警，并在 `dismissed_comment` 写指针。理由映射与操作见 [可选适配器：GitHub](./github-adapters)。**GitHub dismissal 不改变本地账本。**

## 到期与季度复核 {#review}

- **例外登记**：按分组 `review-by` 复核；先删已无命中的条目，再重跑 `pnpm walnut security:sync`；续期前重新按判据确认仍不可达，不为消红改日期。
- **审计快照**：与例外登记同节拍复核；`pnpm walnut audit:check` 提示「快照里已无命中」时删除对应条目。要新增快照条目，只能先证明真实可达、暂时处置不了，并在 `--reason` 留指针后 review。
- **OSV 投影**：`effectiveUntil` 到期后扫描复红是设计信号；按判据复核并处理，不手改 `osv-scanner.toml`，续期通过重新生成投影完成。
- **供应链豁免**：检查 `minimumReleaseAgeExclude`、`trustPolicyExclude` 与 `allowBuilds` 是否仍必要；过期的精确豁免要删除，再跑 `pnpm walnut deps:policy` 与 `deps verify`。
- **可选 GitHub 适配器**：启用时按季度跑 `pnpm walnut security:reconcile` 做集合对账；不使用时跳过，不影响核心复核。
- **优先级与 SLA**：按 [规则 · 优先级与判定因子](./policy) 排序处理。

## 最短验收清单

```bash
pnpm walnut deps verify
pnpm walnut osv:scan
# 仅在改动账本或快照后：
pnpm walnut security:sync
```

首次新增依赖时，`deps add` 会在策略失败时自动回滚；按失败原因修复后重试。不要用 `--no-frozen-lockfile`、关闭策略或加 ignore 绕过。
