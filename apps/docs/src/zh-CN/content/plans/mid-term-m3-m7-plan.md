# 中期批次 M3-M7 实施计划（探索与决定定版）

> **定位**：本篇把 M3-M7 五项的探索结论与已拍板决定落成可执行条文。**M2 已升级为「UI 层级架构专项」**，见 [ui-layer-architecture-plan.md](./ui-layer-architecture-plan.md)（2026-12-02 用户拍板：`@walnut/ui` 现有 10 个组件横跨多层，需先做分层架构再迁批次 2）。
> **读者**：执行批次的仓库所有者与 agent。
> **权威边界**：批次定位与验收口径以 [package-extraction-plan.md](./package-extraction-plan.md) 为准；本篇是其 §4 M3-M7 的执行级细化。所有数字为 2026-12-02 实测口径。
> **状态**：**M3–M6 已实施，M7 不做**（2026-12-02 用户确认：M5 按推荐只记录盲区；M6 形态 A + 升 allow）。

## 0. 决定摘要

| 批次 | 结论                                                                                                                                                      | 用户拍板          |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| M3   | `useAppDark` 与 `openOAuthWindow` 参数化迁 `@walnut/client`；`openExternalLink` 与 `useCountdown` 不迁                                                    | 按推荐            |
| M4   | contract barrel 用**测试断言**钉键集；8 包补 `sideEffects`（hoc 用 CSS 白名单）；深路径禁令经共享常量接进 base/vue/nest + server COMMON；发布模拟本轮不做 | 按推荐            |
| M5   | **零代码改动**，记录 `.d.ts` 盲区与同层互引的核对结论                                                                                                     | 只记录盲区        |
| M6   | tag 形态 A（kebab：`kind-app` / `platform-web`）；按 C0-C5 分步升 allow                                                                                   | 形态 A + 升 allow |
| M7   | **不做**（adapter 无包内消费者，纯架空）                                                                                                                  | 按推荐            |

## 1. M3 · hooks 参数化迁 `@walnut/client`

> **实施状态（2026-12-02）**：已实施。client 新增 `packages/platform-web/client/src/hooks/web/useDarkMode.ts`（`createDarkMode` / `useDarkMode`）与 `packages/platform-web/client/src/browser/window/open.ts`（`openOAuthWindow` 逐字保留 features 串、不加 `noopener`）；admin 的 `apps/admin/src/hooks/app/useAppDark.ts` 改为模块顶层共享单例 wrapper（路径与导出名不变），`apps/admin/src/utils/window/open.ts` 只保留 `openExternalLink`。

### 1.1 迁移清单与实测依据

| 对象                                                                              | 决定         | 依据（2026-12-02 实测）                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useAppDark` 的 `isDark` + `toggleDark`（admin `hooks/app/useAppDark.ts`，62 行） | **迁**       | 依赖仅 `@vueuse/core`（`useDark` / `createSharedComposable`）、`vue.nextTick`、client 既有 `useSharedPreferredReducedMotion`、`AppConstPersistKey.DARK_MODE`。无 i18n / theme store / pinia。唯二 app 专属物 = storageKey 字面量 |
| `openOAuthWindow`（admin `utils/window/open.ts` 内 7 行）                         | **迁**       | 只调 `window.open` + 固定 features 串；1 个消费文件                                                                                                                                                                              |
| `openExternalLink`（同文件其余 21 行）                                            | **不迁**     | `safe=true` 时拼 `mainoutConst.openExternal.path`，路由图是 app 专属；10 个消费方加「路由参数」是纯管道                                                                                                                          |
| `useCountdown`（98 行）                                                           | **本轮不迁** | 模块级单例 Map 被两个消费方共享（改 client 后各持一份拷贝、并发写互相覆盖）+ i18n 文案。触发条件：第二个前端 app 需要倒计时，或 client 确定与 i18n 无关的文案回调范式                                                            |

### 1.2 API 与落点

```ts
// 形态示意，类型以实施终稿为准
interface UseDarkModeOptions {
  storageKey: string // 必填，由 app 注入（admin 传 AppConstPersistKey.DARK_MODE）
  valueDark?: string
  valueLight?: string
  reducedMotion?: MaybeRefOrGetter<boolean> // 默认 useSharedPreferredReducedMotion()
  disableTransition?: boolean // 默认创建时 reduced-motion 快照（与现状逐字一致）
  transitionDuration?: number // 默认 500
  onChanged?: (isDark: boolean) => void
}
interface DarkModeController {
  isDark: WritableComputedRef<boolean> // 必须可写：App 层 watcher 会写它
  toggleDark: (e?: MouseEvent) => void
}
export function createDarkMode(options: UseDarkModeOptions): DarkModeController
export function useDarkMode(options: UseDarkModeOptions): DarkModeController // createSharedComposable
```

- 落点：client 包的 `src/hooks/web/useDarkMode.ts`（`web/` 是既有「碰 DOM 的 composable」机制轴目录）+ `src/browser/window/open.ts`（对齐 `browser/window/base64.ts`）。`package.json` 无需改动。
- admin wrapper 保持**路径与两个命名导出不变** → 14 个消费文件零改；实际改动仅 3 个 admin 文件（wrapper、`open.ts` 拆分、`other.vue` 1 处 import）。
- **红线**：`isDark` 必须原样导出 `WritableComputedRef`——任何「包一层 ref + watch」都会改变 naive `getTheme` 的依赖图（admin 无测试，只能人工冒烟兜底）。`openOAuthWindow` **不加 `noopener`**（调用方靠返回窗口 `close()`）。

### 1.3 测试与验收

- client 测试：`useDarkMode.test.ts` 8 条（初始态 / 翻转与持久化 / 无 VT 回退 / stub VT 后 clipPath 形状与 pseudoElement / reduced-motion 回退 / onChanged / 自定义 key / auto 语义）+ `open.test.ts` 2 条（features 串逐字、不含 noopener）。
- jsdom 实测缺 `startViewTransition` / `Element.prototype.animate` / `matchMedia`，测动画需同时 stub；只断言 clipPath 形状，不锁半径数值。
- 验收：`pnpm --filter @walnut/client test|types:check|lint`、admin `types:check|lint`、全量 `prepush`；冒烟：暗色切换（html class / naive 主题 / reduce-motion 下无扩散）、刷新持久化、OAuth 弹窗 600×900 且 SSE 成功后自动 close。

## 2. M4 · 包治理

### 2.1 contract dist barrel → 测试断言（方案 ③）

- **实测**：`build-barrel.ts` 只处理 `.cjs`（`readdirSync` 全量 re-export）；ESM 的 `dist/index.js` 是 tsdown 从 `src/index.ts` 生成的选择性 barrel；根入口是主流用法（admin 68 value / server 124 value），子路径另有大量消费。
- **改动**：在 `contract/__tests__/dist-exports.test.ts` 的 CJS 与 ESM 用例各加一条断言——**`dist/index.cjs` / `dist/index.js` 的键集 == `src/index.ts` 的运行时导出集**。现有「键集 == 各子模块并集」断言保留（一个抓产物漂移、一个抓 barrel 偏离公共 API）。
- README 的「已知限制」段改为「通配生成 + 测试钉住键集」。
- 不选 ①（文档化禁令，根入口是主流用法）与 ②（再造一份清单，多一个漂移点；留给 L7 发布化）。

### 2.2 `sideEffects` 逐包结论

| 包                                               | 结论                                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| contract / types / utils-core / http / api-types | `false`（纯 `export const` / `.d.ts` / 纯函数 / 构造器内 `axios.create` / 纯 re-export）                  |
| client                                           | `false`（`localStorage` 与 `ref(true)` 是导出初始化，非外部副作用）                                       |
| **hoc**                                          | **`["**/*.css"]`**——`import './hoc.css'` 是真实视觉依赖，标 `false` 会把 spinner / 淡出样式 tree-shake 掉 |
| ui                                               | `false`；README 写明触发条件「一旦组件出现 `<style>` 改白名单」                                           |

验证：`pnpm --filter @walnut/admin build` 后 `grep walnut-hoc-spin apps/admin/dist` 必须命中。

### 2.3 深路径说明符禁令（关键落点）

- **陷阱**：只放根 `eslint.config.ts` 会静默失守——admin/docs/ui 走 vue 预设、server 走 nest 预设都不经过根配置；且 server 的 `layer()` 会**整体覆盖** `no-restricted-imports`。
- 方案：在 `@walnut/eslint-config` 新建 `workspace-specifiers.ts` 导出共享常量，接进 ①`base.ts` ②`vue.ts` ③`nest.ts` 的 patterns ④`apps/server/eslint.config.ts` 的 `COMMON_IMPORT_PATTERNS`。
- 模式（已用 minimatch + ESLint `Linter` 实测）：`['@walnut/**/src', '@walnut/**/src/**']`、`['@walnut/**/dist', '@walnut/**/dist/**']`、`['**/packages/**']`（注意：`../**/packages/**` 匹配不到 `../../packages/...`）。
- 负向自测：永久单测（`workspace-specifiers.test.ts`，5 合法 + 4 非法）+ 三次集成注入（utils / admin / server libs 各一次必须红）。
- **不做**：`require()` / 动态 import 的扩展（当前 0 处，需要时再加 `no-restricted-syntax`）。

### 2.4 发布模拟：本轮不做

contract/utils `dts: false`、`types` 指 src，没有 `dist/*.d.ts` 可 typecheck；`publint` / `attw` 均显式关闭。触发条件：L1（UI 发 npm）或 L7（发布化）——届时同时开 `dts: true`、`types` → dist，再加打包后 `tsc`。

### 2.5 编排

先 2.3（守卫，独立低风险）→ 2.1 与 2.2 可并行（文件不相交）→ 全量验证。按三个提交走。

## 3. M5 · server 六层边界核对（零代码改动）

### 3.1 核对结论（已实测）

| 项               | 结论                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 层名单 ↔ 磁盘    | 32 = 32，零差异；两份 drift spec 16 tests 全绿                                                                                                                           |
| 禁上行机制       | `eslint.config.ts` 的 `rank(target) <= rank(source)`（同 rank 合法）+ 未登记 lib fail-closed + 相对路径逃逸由 `local/no-cross-lib-relative-import` 补 + 动态 import 全禁 |
| 盲区 1：`.d.ts`  | **结构存在、当前零违规**：`nest.ts` 把 `**/*.d.ts` 放进全局 ignore（注释自认盲区）；26 个 `.d.ts` 里 7 条跨 lib import **全是 `import type` 且全部向下/同层，向上 0 条** |
| 盲区 2：同层互引 | 28 条同层边 / 17 个 lib 对，都是合法工具互引；**环 0 个**——`madge` 已在 prepush 与发版电池中守着                                                                         |
| lint             | 0 error（3 条既有 warning，与本批无关）                                                                                                                                  |

### 3.2 处置（用户拍板：只记录盲区）

- 本批**不改任何文件**，上述结论即交付物；`pnpm -C apps/server lint` / 两份 drift spec / `madge` 作为复核命令。
- 若未来出现 `.d.ts` 向上 import 的实际案例，再按备选方案补：在 `lib-registration.drift.spec.ts` 加静态断言（fs 扫 `.d.ts` + 复用 `LAYER_MATRIX` 判方向 + 负向自测），**不放开 ESLint 对 `.d.ts` 的 ignore**（会让 antfu 规则集跑到 26 个 ambient 文件上，噪音不可控）。
- **不引入 dependency-cruiser**。

## 4. M6 · turbo tag 分轴（形态 A + 升 allow）

### 4.1 形态决定：A（连字符）

| 维度        | A（`kind-app` / `platform-web`） | B（`kind:app`）                                   |
| ----------- | -------------------------------- | ------------------------------------------------- |
| 门禁改动    | **零**（`tag-shape` 正则不变）   | 改正则 + `PLATFORM_GROUPS` + 约 16 处测试 fixture |
| 平台 tag 名 | 一个不改，现有 6 条规则继续匹配  | 全部改冒号形态                                    |

### 4.2 三轴映射（19 包）

| 包                       | kind           | platform      | layer                 |
| ------------------------ | -------------- | ------------- | --------------------- |
| admin / docs             | kind-app       | platform-web  | —                     |
| server / e2e             | kind-app       | platform-node | —                     |
| contract / types / utils | kind-lib       | platform-any  | layer-infra（仅标记） |
| client / hoc / http / ui | kind-lib       | platform-web  | —                     |
| api-types                | kind-generated | platform-any  | layer-infra（仅标记） |
| 7 个 tooling             | kind-tooling   | platform-any  | —                     |

**layer 轴只标记、不设规则**：server 的六层是包内概念，硬套到 workspace 包会造第二套语义；且 allow 模式下未标记的传递依赖会直接判红。`layer-*` 留给 L3/L5 真正把 server lib 升包时启用。

### 4.3 allow 矩阵（已用传递闭包校验）

| 规则 key       | allow                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------- |
| platform-any   | `["platform-any"]`                                                                                 |
| platform-web   | `["platform-web", "platform-any"]`                                                                 |
| platform-node  | `["platform-node", "platform-any"]`                                                                |
| kind-tooling   | `["kind-tooling"]`                                                                                 |
| kind-generated | `["kind-generated", "kind-tooling"]`（devDeps 的 tsconfig/eslint-config 是 tooling，不能只许自身） |
| kind-lib       | `["kind-lib", "kind-generated", "kind-tooling"]`                                                   |
| kind-app       | 保留 `deny: ["kind-app"]`（补 app 缺口，当前 0 条 app→app 边）                                     |

### 4.4 步骤（C0-C5，每步独立绿可回滚）

1. **C0** `docs(adr)`：ADR 0017 追记基线（19 包 / 5726 文件 / no issues）+ 形态 A 决策 + allow 矩阵。
2. **C1** `chore(turbo)`：19 个 `turbo.json` 换三轴 tags；根规则按新 key 保留原 deny 语义；同批加 `tag-axis-coverage`（每包恰好 1 kind + 1 platform + 0..1 layer）与 `tag-axis-value`（白名单）门禁 + 测试（防 `platform-webb` 静默逃逸）。
3. **C2** `feat(turbo)`：platform-any 升 allow。
4. **C3** `feat(turbo)`：kind-tooling + kind-generated 升 allow。
5. **C4** `feat(turbo)`：platform-web + platform-node 升 allow；加 kind-app deny。
6. **C5** `feat(turbo)`：kind-lib 升 allow；删被 allow 覆盖的冗余 deny；更新 turbo.md 与 ADR 0012 追记。

每步后：`pnpm walnut lint:turbo-cache` + `pnpm exec turbo boundaries` + 与 C0 快照（`turbo query` 导出的 `.turbo/boundaries-before.json`）diff，允许边必须零变化。

### 4.5 风险

- allow 是**传递闭包**语义：未来新增包若漏 platform tag，会作为传递依赖直接判红（不是静默）。
- `@walnut/types` / `@walnut/api-types` 的 `walnut.platform` 元数据是 `web`，但 tag 必须是 `platform-any`（e2e/server 依赖它们）——tag 表达「可被谁依赖」，元数据表达「实际消费方」，不自动同步。
- `build/image/server/turbo.json` 是非 workspace 副本，本次不动。

## 5. M7 · naive 强耦合 hook 的 adapter（不做）

### 5.1 评估结论

- 三个 hook 的耦合是**四重**的：`window.$message` 全局单例 + pinia store（placement/inst）+ i18n 默认文案 + 构建期 env title。「解耦 naive」只能拿掉第一层。
- **UI 包零需求**：已迁 10 个 + 批次 2 六个候选中，`useMessage|useNotification|useDialog|$message|$dialog|$notification` 全部零命中；交互全为自包含（form-item status / n-tooltip / n-result / 内联文案变更）。
- 全仓 54 个消费文件全在 `apps/admin`；`packages/platform-web/**` 零调用。
- 做 adapter = 把「window 全局」换成「inject 全局」并新增「未 provide 时静默降级」的失败模式，**包内无消费者**，不会改善包纯净度。

### 5.2 重新评估的触发条件（任一）

1. 出现**具体的** `@walnut/ui` 组件需要宿主消息能力（须写明组件名与场景，不接受「将来可能」）。
2. 出现第二个前端 app 或 npm 消费者，且需要同一套消息/确认能力。
3. 包内组件需要 i18n/宿主上下文时，**优先评估 i18n 契约**而非消息 adapter——那才是当前 B 类迁移的真实阻塞点，且可用同一个 inject 机制承载两类能力。

## 6. 执行顺序建议

M3、M4、M5、M6 相互独立（文件不相交），可并行推进；M6 的 C1 会改全部 19 个 `turbo.json`，建议单独一波避免与其它批的提交交织。M2（UI 层级架构专项）见 [ui-layer-architecture-plan.md](./ui-layer-architecture-plan.md)，不排在本篇顺序内。

## 7. 相关文档

- [Package 抽离实施计划](./package-extraction-plan.md) —— 上级文档（§4 M3-M7 的原始条文）
- [UI 层级架构计划](./ui-layer-architecture-plan.md) —— M2 专项（分层模型、包粒度、`$t` 归属）
- [M1 UI 包细致计划](./ui-package-m1-plan.md) —— 已实施的批次 1
- [HOC 包实施计划](./hoc-package-plan.md) —— `@walnut/hoc` 与统一乐观壳
- [ADR 0034 UI 包分批重建](/content/adr/0034-ui-package-phased-rebuild) / [ADR 0035 纯度准入](/content/adr/0035-platform-any-purity-admission) / [ADR 0036 契约上收](/content/adr/0036-contract-uplift-cipher-uuid-separator)
