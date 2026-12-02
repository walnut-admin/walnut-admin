# UI 包 M1：建包 + 批次 1（A 类透传 + C 类值转换）细致计划

> **定位**：本篇是 [Package 抽离实施计划](./package-extraction-plan.md) §4「M1」的**执行级子计划**——把建包形态、11 个组件的迁移卡、三处同步机制拆到「拿来就能动手」的粒度。主计划负责「M1 要做什么、怎么验」，本篇负责「每一步怎么改、改哪里、预期看到什么」；[ADR 0034](/content/adr/0034-ui-package-phased-rebuild) 的四条决策与主计划 §0 决策 D1 在本篇不重述、不推翻。
> **读者**：执行 M1 的仓库所有者与 agent。步骤按 §5 顺序执行，每步带验证命令与预期。
> **权威边界**：批次拆解与验收口径以主计划为真源；包形态约束以 ADR 0034 为真源；**组件现状以代码为真源**——本篇所有消费面数字均为 2026-12-02 实测口径，执行时如与代码冲突，以代码为准并回改本篇。
> **状态**：**子计划 · 待拍板**（隶属 package-extraction-plan 的 M1，M1 前置 = 短期批已全部实施）。

## 0. 消费面实测（2026-12-02 全量 grep，计划的事实基线）

三个发现机制各自的消费面如下。**demo 视图（views/demo/**）是组件的展示页，不计入「产品消费面」，但迁移后仍必须能渲染**——它们走同一套 resolver / componentMap 机制，改动面统计里分开列。

**模板标签**（`<W组件名>`，admin src 全量，含 demo）：

| 标签           | 处数 | 非 demo 位置                                                                 | demo 位置                    |
| -------------- | ---- | ---------------------------------------------------------------------------- | ---------------------------- |
| `WSelect`      | 10   | components/Extra/TransitionSelect/index.vue（1）                             | demo/UI/Select.vue 等（9）   |
| `WRadio`       | 3    | views/system/menu/useMenuFormSchema.tsx（1，**已有显式 import**）            | demo/UI/Radio.vue（2）       |
| `WDropdown`    | 2    | components/UI/Tree/index.vue（1）                                            | demo/UI/Dropdown.vue（1）    |
| `WTreeSelect`  | 2    | —                                                                            | demo/UI/TreeSelect.vue（2）  |
| `WDynamicTags` | 2    | —                                                                            | demo/UI/DynamicTags.vue（2） |
| `WDatePicker`  | 1    | —                                                                            | demo/UI/DatePicker.vue（1）  |
| 其余 4 个      | 0    | —（`WInputNumber` / `WSwitch` / `WTimePicker` / `WCheckbox` 无任何模板标签） | —                            |

非 kebab 写法（`<w-select>` 类）与动态 `resolveComponent(...)` 全仓 0 处。**真正依赖 vite resolver 的非 demo 点只有 2 处**。

**componentMap**（`apps/admin/src/components/UI/Form/src/components/FormItem/componentMap.ts`）：`BUILT_IN_UI` 表含本批 9 个组件（Checkbox / DatePicker / DynamicTags / InputNumber / Radio / Select / Switch / TimePicker / TreeSelect）；**Dropdown 不在 componentMap**（只走模板标签 + hook）；WithValue 不是表单项（不注册）。

**schema 键**（`Base:<名>`，非 demo、不含 `Form/src/types.ts` 的 2 处类型声明）：Switch 40、Select 18、InputNumber 15、DatePicker 3、TreeSelect 3、Radio 2、DynamicTags 0、TimePicker 0、Checkbox 0。

**显式 import**（非 demo、不含 componentMap）：`WithValueProps` ← ApiSelect + RoleSelect（2 处）；三个 C 类组件的 props 类型 ← Business/Dict/types.ts（3 处）；`useDropdown` ← components/UI/Tree/index.vue（1 处）；`WRadio` default ← views/system/menu/useMenuFormSchema.tsx（1 处）。

## 1. 成品包架构定稿

### 1.1 目录树

形态**镜像 admin 现状**：每个组件本来就是 `index.ts + index.vue + types.ts` 三件（迁移是整目录平移，不是文件重组）；唯一例外是 `HOC/WithValue.tsx`（单文件 `.tsx`，保留单文件形态）。组件全部放在 `src/components/<Name>/` 下——与 admin 的 `src/components/UI/<Name>/` 相比去掉了 `UI` 中间层（包里只有 UI 组件，不再需要分类层）。

```text
packages/platform-web/ui/
├── package.json            ← §1.2 成品内容
├── turbo.json              ← §1.4
├── tsconfig.json           ← §1.5
├── eslint.config.ts        ← §1.6（包内有 .vue，换 vue 预设，同 admin/docs 判据）
├── README.md               ← 参照 client / http 的 README 篇幅（定位 + exports 口径 + 纯净度约束）
└── src/
    └── components/
        ├── DatePicker/     ├── index.ts  ├── index.vue  ├── types.ts
        ├── InputNumber/    （同上三件）
        ├── Switch/         （同上三件）
        ├── DynamicTags/    （同上三件）
        ├── TimePicker/     （同上三件）
        ├── Dropdown/       ├── index.ts  ├── index.vue  ├── types.ts  ├── useDropdown.ts
        ├── TreeSelect/     ├── index.ts  ├── index.vue  ├── types.ts
        ├── Select/         （同上三件）
        ├── Radio/          （同上三件）
        ├── Checkbox/       （同上三件）
        └── HOC/
            └── WithValue.tsx
```

import 说明符约定：组件入口是 `@walnut/ui/components/<Name>/index`（exports 的 `./*` 通配**不**补 `/index`，说明符必须带 `/index` 后缀——与 admin 现状 `@/components/UI/DatePicker/index.ts` 同风格）；包内相对 import 一律不动（exports 只约束跨包说明符，包内相对路径不受影响）。

### 1.2 package.json 成品内容

```jsonc
{
  "name": "@walnut/ui",
  "version": "0.1.24", // 与 versioning.fixed 单组的现行版本一致（建包时以组内实际版本为准）
  "private": true,
  "description": "Walnut Admin 的纯净 UI 组件包：naive-ui 透传与值转换，源码直消费",
  "license": "MIT",
  "type": "module",
  // 两条：一条字面量条目（唯一的 .tsx 文件），一条子路径通配（client / http 同款形态）。
  // 本包是「源码直消费」（ADR 0034 决策 1），不是 contract 那种「source/types/import/require/default
  // 五条件双模」——没有 dist，五条件形态在这里没有对象；lint:exports 的四条不变量
  // （目标存在 / 通配命中 / types 先后 / 与 main 一致）按通配 + 字面量形态校验。
  "exports": {
    "./components/HOC/WithValue": "./src/components/HOC/WithValue.tsx",
    "./*": "./src/*.ts",
  },
  "scripts": {
    "build": "echo 'ui: pure source, no build needed'",
    "lint": "eslint . --concurrency=4",
    "lint:fix": "eslint . --fix --concurrency=4",
    "types:check": "vue-tsc --noEmit", // 有 .vue ⇒ 必须 vue-tsc（admin / docs 同判据，tsrs 不认 .vue）
    "clean": "rimraf dist",
    "clean:all": "rimraf dist node_modules",
  },
  // dependencies = 11 个组件的实际 import 枚举（§2 逐组件卡），不是「看起来需要」：
  // client   ← Dropdown 的 useProps / isInSetup（运行时）
  // contract ← WithValue 的 DictBooleanValueConst（运行时）
  // types    ← WithValue 的 Fn（纯类型 import；仍按主计划口径进 dependencies——批次 2 大概率出现运行时消费，且纯类型依赖留在 deps 不影响正确性）
  // easy-fns-ts ← TreeSelect 的 findPath（运行时）+ 三处类型
  // lodash-es   ← WithValue 的 omit（运行时）
  "dependencies": {
    "@walnut/client": "workspace:*",
    "@walnut/contract": "workspace:*",
    "@walnut/types": "workspace:*",
    "easy-fns-ts": "catalog:",
    "lodash-es": "catalog:",
  },
  // peer（vue + naive-ui）在包内自己做类型检查需要可解析 ⇒ devDependencies 镜像一份，
  // 这是 client 的既有惯例（vue 同款写法）。@types/lodash-es 给 lodash-es 补类型。
  "devDependencies": {
    "@types/lodash-es": "catalog:",
    "@walnut/eslint-config": "workspace:*",
    "@walnut/tsconfig": "workspace:*",
    "naive-ui": "catalog:",
    "rimraf": "catalog:",
    "typescript": "catalog:",
    "vue": "catalog:",
    "vue-tsc": "catalog:",
  },
  "peerDependencies": {
    "naive-ui": "catalog:",
    "vue": "catalog:",
  },
  "engines": {
    "node": ">=24.15.0",
    "pnpm": ">=12.0.0",
  },
  // 与 client / http / types 的自描述元数据同款；目前没有工具消费它，属于包定位的文档化
  "walnut": {
    "platform": "web",
    "type": "ui",
    "runtime": ["dom", "vue"],
  },
}
```

要点：

- **version**：fixed 单组「组长必须恒等于有 version 的包数」由 `versioning-config.test.ts` 机械拦——新包 version 必须与组内现行版本一致（建包时读任一同组包的 version 抄入，不要拍脑袋写 0.1.0）。
- **不设 `test` 脚本**：ADR 0034 Consequences 明文「UI 包暂不设独立测试 runner，验收靠 admin 的 types:check 与生产预览手测；是否需要包级 test 任务留到批次 2 之后」。因此**本包不建 vitest.config.ts**、不登记 `@walnut/vitest-config`。
- **catalog 零新增**：naive-ui / easy-fns-ts / lodash-es / vue / vue-tsc / typescript / rimraf / @types/lodash-es 全部已在 catalog——S1 跑 `pnpm install` 只会改 lockfile 的 importers 段。

### 1.3 依赖决策点显式化

**① Select 的 `naive-ui/es/_internal` 深导入**（Select/index.vue 的 `import type { RenderOption } from 'naive-ui/es/_internal/select-menu/src/interface'`，纯类型）：

- **解析判断（已验证）**：naive-ui 2.45.3 的 package.json **没有 exports 字段**（实测 `apps/admin/node_modules/naive-ui/package.json`），深路径合法；`es/_internal/select-menu/src/interface.d.ts` 实测存在。admin 仓内已有同型先例（ApiSelect 的 `naive-ui/lib/select/src/interface`、TransitionSelect 的 `naive-ui/es/select/src/interface`），本条不是新风险形态。
- **「peer + 源码直消费」下的解析路径**：admin 的 bundler 从**被编译模块的真实路径**向上找 node_modules——`@walnut/ui` 的源码真实位置在 `packages/platform-web/ui/src/**`（Vite 默认解析 symlink 到真实路径），向上命中 ui 包自己的 `node_modules/naive-ui`（devDependencies 镜像装的那份）；pnpm 按同一 catalog 版本链接到 `.pnpm` 里的**同一个实例**，与 admin 消费的 naive-ui 是同一份文件 ⇒ 不存在「peer 双实例」问题（双实例只发生在 dist 消费 + 不同版本解析时；源码直消费 + catalog 锁版本天然规避）。
- **类型检查路径**：ui 包自己的 `vue-tsc` 从包内 node_modules 解析同一深路径 ⇒ 通过。
- **残余风险**：naive-ui 升级若挪动 `_internal` 路径，admin 与 ui 的深导入**同时**红——这是既有的全局风险面（admin 里已有两处同型导入），不是本包新增。

**② `easy-fns-ts` / `lodash-es` 是 dependencies 不是 peer 的理由**：peer 的语义是「消费方必须共享同一实例，否则运行时出错」——vue（组件实例 / reactivity 单例）与 naive-ui（组件库本体 / provide-inject 上下文）满足这个定义；工具型纯函数库不满足。element-plus 的 peer 策略范本正是「peer 仅 vue、其它运行时库一律 dependencies」。设 peer 还会把安装负担转嫁给每个未来消费方。`hoist: false` 下这两个包必须在 ui 包自己的 dependencies 里显式声明，否则包内解析直接失败（幻影依赖立红）。

**③ `@walnut/types` 的纯类型 import 为什么仍进 dependencies**：WithValue 对 `@walnut/types/universal` 是 `import type`（运行时零产物），严格按「实际 import」可以进 devDependencies。按主计划 §4 的依赖清单口径进 dependencies：批次 2（Password / AbsImage 等）大概率出现运行时消费，届时不必改依赖形态；且纯类型依赖放 deps 不会引入错误解析。

### 1.4 包级 turbo.json 成品内容

```jsonc
{
  "extends": ["//"],
  "tags": ["shared", "platform-web"],
  // 与 client 同款：源码直消费、build 是一句 echo——必须显式声明空 outputs，
  // 否则根 build 任务的 outputs 让 turbo 每次刷 "no output files found"。
  "tasks": {
    "build": {
      "outputs": [],
    },
  },
}
```

- `shared` 是必须的：根 turbo.json 的 boundaries 规则 `shared → deny app` 靠它继承「不得依赖 app」；`platform-web` 是分组 tag（`check-turbo-cache.ts` 按 `packages/platform-web/` 前缀强制要求），同时让后端（`backend → deny platform-web`）**结构上不可能**依赖 UI 包。
- 两个 tag 都是小写 kebab、无重复——`check-turbo-cache.ts` 的三条 tag 细则当场过。

### 1.5 tsconfig.json 成品内容

```jsonc
{
  "extends": "@walnut/tsconfig/vue.json",
  "compilerOptions": {
    "types": [],
  },
  "include": ["src/**/*.ts", "src/**/*.d.ts", "src/**/*.tsx", "src/**/*.vue"],
  "exclude": ["node_modules", "dist"],
}
```

与 client 的 tsconfig 逐字同款（vue.json 预设 + 显式 types/include）；`types:check` 脚本用 `vue-tsc`（§1.2）而不是 client 的 `tsrs`——本包有 `.vue`，这是 admin / docs 已确立的判据。

### 1.6 eslint.config.ts 成品内容（包内有 .vue ⇒ 换预设才建本地 config）

```ts
import vueConfig from '@walnut/eslint-config/vue'

export default vueConfig()
```

判据：根 eslint.config.ts 用 base 预设且明文「没有 .vue 的包向上找根」；admin / docs 因为有 .vue 而各自建 vue 预设 config——`@walnut/ui` 属于后者。devDependencies 里相应登记 `@walnut/eslint-config`（§1.2 已含）。不复制 admin 的 HTTP seam 等附加段（那是 app 的缝，包里不存在）。

### 1.7 机械登记面清单（S1 逐处动手，这里点名）

| #   | 位置                                                                     | 动作                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `pnpm-workspace.yaml` 的 `packages` 字段                                 | **不动**——`packages/platform-web/*` 通配已覆盖新包                                                                                                                                                                                                                                                                                                            |
| 2   | `pnpm-workspace.yaml` 的 `versioning.fixed`                              | 第一组成员列表加 `'@walnut/ui'`（组长 == 有 version 包数的锁步由 `versioning-config.test.ts` 机械拦；`pnpm change check` 同步验）                                                                                                                                                                                                                             |
| 3   | 包根的 `turbo.json`                                                      | §1.4                                                                                                                                                                                                                                                                                                                                                          |
| 4   | 包根的 `tsconfig.json`                                                   | §1.5                                                                                                                                                                                                                                                                                                                                                          |
| 5   | 包根的 `eslint.config.ts`                                                | §1.6                                                                                                                                                                                                                                                                                                                                                          |
| 6   | `apps/admin/package.json` 的 `dependencies`                              | 加 `"@walnut/ui": "workspace:*"`（admin 是唯一消费方）                                                                                                                                                                                                                                                                                                        |
| 7   | `tooling/commitlint-config/index.ts` 的 `SCOPES`                         | platform-web 段加 `'ui'`（**独立小提交先行**，见 S0）                                                                                                                                                                                                                                                                                                         |
| 8   | `knip.config.ts` 的 `workspaces`                                         | 加 `'packages/platform-web/ui': { project: ['src/**/*.{ts,tsx,vue}'] }`；**刻意不写 entry**（exports 的 `./*` 子路径通配按 client / http 口径推导入口）                                                                                                                                                                                                       |
| 9   | `tooling/scripts/src/ci/check-doc-refs.ts` 的 `ALLOWED_MISSING_PACKAGES` | **删掉 `'@walnut/ui'` 条目**（其理由是「已删除（2026-11）」；包落地后不删则门禁恒真——主计划 §6 风险 8）。必须与建包同一提交（删早了包还没建会红，删晚了门禁恒真）                                                                                                                                                                                             |
| 10  | 文档三处                                                                 | `architecture.md` 的 platform-web 包表加一行（client / http 行旁）、目录树与依赖图示意补 `ui/`、包依赖表加行；`turbo.md` 的包 tags 表加一行（client / http 行旁）；`package-scripts.md` 的「源码直消费」一行补 `@walnut/ui`（顺带把「types:check 用 vue-tsc 的包」注记从 admin / docs 扩为 admin / docs / ui）。建议 `docs(docs)` 独立提交，不夹进 `feat(ui)` |
| 11  | `packages/platform-web/client` 等同组包                                  | **零动作**——fixed 组锁步是组级属性，加成员不改其他成员的任何声明（确认即可）                                                                                                                                                                                                                                                                                  |
| 12  | server 侧                                                                | **零动作**——`verify-deploy-stage.ts` 的 `REQUIRED_STAGE_ARTIFACTS` 判据是「server 的 dependencies 里实际声明的 workspace 包」，ui 不进 server 依赖、不产 dist，清单不受影响（主计划 §6 风险 3 的适用判据核对，非改动项）                                                                                                                                      |

## 2. 逐组件迁移卡（11 张）

通用约定（每张卡不再重复）：

- **迁移动作 = 整目录平移 + 只改 import 说明符**。实现逐字不改（包括 TreeSelect 里 `defineOptions({ name: 'Name' })` 这个现存的怪名字——它只影响 devtools 显示，批次内顺手改会污染 diff；记录在案，留批次 2 之后的清理项）。`@/` 别名在包内不可用（tsconfig 是包自包含的，无 `@` alias），必须改写为包内相对路径或 `@walnut/ui/...`。
- **行数**为 `wc -l`（2026-12-02 实测）；11 个组件合计 600 行。
- **「同步改动点」**指 §3 的三处同步里该组件涉及的条目。

### 2.1 DatePicker（A 类）

- 现路径：`apps/admin/src/components/UI/DatePicker/`（20 行：index.ts 3 + index.vue 13 + types.ts 4）
- import：types.ts ← `naive-ui`（DatePickerProps，类型）；index.vue ← `./types`（类型）
- 消费面：模板标签 1（demo）；componentMap 1 条（`DatePicker`）；schema `Base:DatePicker` 非 demo 3 处（system/deleted、system/log/auth、system/log/operate）
- 迁移动作：整目录平移；import 零改写
- 同步改动点：componentMap 条目改 import 来源；d.ts 的 `WDatePicker` 条目改来源

### 2.2 InputNumber（A 类）

- 现路径：`apps/admin/src/components/UI/InputNumber/`（29 行）
- import：types.ts ← `naive-ui`（类型）；index.vue ← `./types`（类型）
- 消费面：模板标签 0；componentMap 1 条；schema `Base:InputNumber` 非 demo 15 处（DevSettings 五个面板、system/dict/detail、system/lang、system/menu、system/role）
- 迁移动作：整目录平移；import 零改写
- 同步改动点：componentMap；d.ts 无条目（无标签用法，天然不受影响）

### 2.3 Switch（A 类）

- 现路径：`apps/admin/src/components/UI/Switch/`（31 行）
- import：types.ts ← `naive-ui`（类型）；index.vue ← `./types`（类型）+ `naive-ui`（NSwitch，运行时具名导入）
- 消费面：模板标签 0；componentMap 1 条；schema `Base:Switch` 非 demo 40 处（DevSettings 七个面板、me/tabs/preference 三页、system/menu）——**本批消费面最大的键**（2026-11 事故的主角）
- 迁移动作：整目录平移；import 零改写
- 同步改动点：componentMap；d.ts 无条目

### 2.4 DynamicTags（A 类）

- 现路径：`apps/admin/src/components/UI/DynamicTags/`（21 行）
- import：types.ts ← `naive-ui`（类型）；index.vue ← `./types`（类型）+ `naive-ui`（NDynamicTags，运行时）
- 消费面：模板标签 2（demo）；componentMap 1 条；schema `Base:DynamicTags` 非 demo 0 处（仅 demo/form/baseForm）
- 迁移动作：整目录平移；import 零改写
- 同步改动点：componentMap；d.ts 的 `WDynamicTags` 条目改来源

### 2.5 TimePicker（A 类）

- 现路径：`apps/admin/src/components/UI/TimePicker/`（21 行）
- import：types.ts ← `naive-ui`（类型）；index.vue ← `./types`（类型）+ `naive-ui`（NTimePicker，运行时）
- 消费面：模板标签 0；componentMap 1 条；schema `Base:TimePicker` 非 demo 0 处（仅 demo）
- 迁移动作：整目录平移；import 零改写
- 同步改动点：componentMap；d.ts 无条目

### 2.6 Dropdown（A 类，唯一依赖 `@walnut/client`）

- 现路径：`apps/admin/src/components/UI/Dropdown/`（94 行：index.ts 5 + index.vue 47 + types.ts 14 + useDropdown.ts 28）
- import 逐文件：
  - index.vue ← `./types`（类型）、`@walnut/client/hooks/core/useProps`（useProps，**运行时**）、`vue`（ref）
  - types.ts ← `@walnut/client/hooks/core/useProps`（IHooksUseProps，类型）、`naive-ui`（DropdownProps，类型）
  - useDropdown.ts ← `@walnut/client/types/vue-ref`（IDeepMaybeRef，类型）、`.`（组件类型，**类型-only 环回**——与 index.ts 的 `export * from './useDropdown'` 构成类型环，无运行时边，madge 门禁不受影响）、`@walnut/client/browser/shared`（isInSetup，**运行时**）、`vue`（shallowRef / watchEffect）
  - index.ts ← `./index.vue`（default）+ `export * from './useDropdown'`
- 消费面：模板标签 2（Tree/index.vue 1 + demo 1）；componentMap **0 条**；显式 import 2 处（Tree/index.vue 的 useDropdown + demo/UI/Dropdown.vue 的 useDropdown）
- 迁移动作：整目录平移；`@walnut/client` 的三个子路径说明符**逐字保留**（client 是 peer 组合里的合法依赖，说明符不因搬家而变）；改写的只有两个 admin 侧消费点的 `@/components/UI/Dropdown` 说明符
- 同步改动点：componentMap 无条目；d.ts 的 `WDropdown` 条目改来源；Tree/index.vue 与 demo/UI/Dropdown.vue 的 import 改写（随本卡提交）

### 2.7 TreeSelect（A 类，唯一依赖 `easy-fns-ts` 的 A 类件）

- 现路径：`apps/admin/src/components/UI/TreeSelect/`（129 行）
- import：types.ts ← `naive-ui`（类型）；index.vue ← `easy-fns-ts`（Recordable / StringOrNumber / TreeNodeItem 类型 + **findPath 运行时**）、`naive-ui`（TreeSelectInst 类型）、`./types`（类型）、`vue`（computed / nextTick / onMounted / ref / useTemplateRef / watch）
- 消费面：模板标签 2（demo）；componentMap 1 条；schema `Base:TreeSelect` 非 demo 3 处（system/menu、system/user、system/role）
- 迁移动作：整目录平移；import 零改写（easy-fns-ts 说明符不变）
- 同步改动点：componentMap；d.ts 的 `WTreeSelect` 条目改来源

### 2.8 WithValue（C 类 HOC，Select / Radio / Checkbox 的公共底座）

- 现路径：`apps/admin/src/components/HOC/WithValue.tsx`（109 行，单文件 `.tsx`）
- import：`@walnut/types/universal`（Fn，类型）、`easy-fns-ts`（BaseDataType / StringOrNumber，类型）、`vue`（ExtractPropTypes / PropType / defineComponent / ref / watch）、`@walnut/contract`（**DictBooleanValueConst，运行时**——根入口 import；admin 侧经 `source` 条件吃 src barrel，ui 包消费面同为前端 bundler，本批逐字保留根入口 import，是否改子路径 `@walnut/contract/dict` 留给 M4 的 barrel 治理统一裁决）、`lodash-es`（omit，运行时）
- 消费面：非组件——无模板标签、无 componentMap 条目；显式 import 2 处（ApiSelect / RoleSelect 的 `WithValueProps`）；包内被 Select / Radio / Checkbox import
- 迁移动作：单文件平移到包内 `src/components/HOC/WithValue.tsx`；**package.json 的 exports 追加字面量条目**（`"./components/HOC/WithValue": "./src/components/HOC/WithValue.tsx"`——`./*` 通配只认 `.ts`，没有这条则跨包解析失败）；ApiSelect / RoleSelect 的说明符改 `@walnut/ui/components/HOC/WithValue`
- 同步改动点：exports 条目（本卡独有）；d.ts 无条目

### 2.9 Select（C 类）

- 现路径：`apps/admin/src/components/UI/Select/`（64 行）
- import：index.ts ← `./types`（类型）、`@/components/HOC/WithValue`（WithValue，**运行时，需改写**为 `../HOC/WithValue`）、`./index.vue`；index.vue ← `easy-fns-ts`（Recordable 类型）、`naive-ui`（SelectOption / SelectProps 类型 + **`naive-ui/es/_internal/select-menu/src/interface` 的 RenderOption 类型——深导入，§1.3①**）、`./types`（类型）、`vue`（useAttrs）
- types.ts ← `naive-ui`（类型）+ `@/components/HOC/WithValue`（WithValueProp 类型，**改写**为 `../HOC/WithValue`）
- 消费面：模板标签 10（TransitionSelect 1 + demo 9，**本批标签用量最大**）；componentMap 1 条；schema `Base:Select` 非 demo 18 处（DevSettings、me/tabs/preference、system/dict/detail、system/locale、system/menu、system/role）；显式 import：Dict/types.ts 类型 1 处
- 迁移动作：整目录平移；两处 `@/` 改包内相对路径；TransitionSelect 的 `<WSelect>` 由 resolver 接管（零改动），可选改显式 import
- 同步改动点：componentMap；d.ts 的 `WSelect` 条目改来源；Dict/types.ts 类型说明符改写（可随本卡或与 Radio/Checkbox 合并提交）

### 2.10 Radio（C 类）

- 现路径：`apps/admin/src/components/UI/Radio/`（46 行）
- import：index.ts ← `./types`、`@/components/HOC/WithValue`（**改写**）；index.vue ← `./types`；types.ts ← `naive-ui`（类型）+ `@/components/HOC/WithValue`（**改写**）
- 消费面：模板标签 3（demo 2 + system/menu 的 tsx 1，后者**已有显式 import**）；componentMap 1 条；schema `Base:Radio` 非 demo 2 处（system/menu、layout 顶栏切换角色弹窗）
- 迁移动作：整目录平移；两处 `@/` 改包内相对路径；useMenuFormSchema.tsx 的 `import WRadio from '@/components/UI/Radio'` 改 `@walnut/ui/components/Radio/index`（随本卡提交）
- 同步改动点：componentMap；d.ts 的 `WRadio` 条目改来源

### 2.11 Checkbox（C 类）

- 现路径：`apps/admin/src/components/UI/Checkbox/`（36 行）
- import：与 Radio 同构（index.ts / types.ts 各一处 `@/components/HOC/WithValue` 改写）
- 消费面：模板标签 0；componentMap 1 条；schema `Base:Checkbox` 非 demo 0 处（仅 demo）；显式 import：Dict/types.ts 类型 1 处
- 迁移动作：整目录平移；两处 `@/` 改包内相对路径
- 同步改动点：componentMap；d.ts 无条目；Dict/types.ts 类型说明符改写

## 3. 三处同步机制（本批最大风险面）

admin 有三套彼此不认识的组件发现机制。**迁出一个组件必须三处同时成立**，漏任何一处的症状是**构建全绿、页面静默不渲染**（2026-11 事故，`Base:Switch` 曾 63 处 schema 不渲染——现口径 40 处非 demo）。

### 3.1 componentMap（schema 驱动的表单项注册表）

逐条目改法——import 来源从 admin 别名改包说明符，key、`satisfies` 约束、懒加载形态全部不动：

```ts
// before（9 条同型，此处以 Checkbox 一条为例）
const before = { Checkbox: () => import('@/components/UI/Checkbox') }
// after
const after = { Checkbox: () => import('@walnut/ui/components/Checkbox/index') }
```

九条清单：Checkbox、DatePicker、DynamicTags、InputNumber、Radio、Select、Switch、TimePicker、TreeSelect。Dropdown / WithValue 不在表中。说明符带 `/index` 后缀的原因见 §1.1。字面量 import 保证缺文件当场红（vue-tsc 与 vite build 双门），这正是 2026-11 事故后补的机械守卫，改写后守卫继续生效。

### 3.2 vite resolver（模板标签解析）

**决策：两者结合（选项三）。**

- **扩 resolver**：在 `apps/admin/vite.config.ts` 的 `WalnutAdminComponentResolver` 里加一张**静态映射表**（不是再开一个 glob——pnpm 布局下 glob 包目录既脆又把 node_modules 拉进扫描面）：

```ts
// 迁入 @walnut/ui 的组件：admin glob 看不到包内组件，这里按名字面量映射。
// 映射指向包内组件入口（带 /index 后缀，理由见 M1 计划 §1.1）。
const UI_PACKAGE_COMPONENTS: Record<string, string> = {
  Checkbox: '@walnut/ui/components/Checkbox/index',
  DatePicker: '@walnut/ui/components/DatePicker/index',
  DynamicTags: '@walnut/ui/components/DynamicTags/index',
  Dropdown: '@walnut/ui/components/Dropdown/index',
  InputNumber: '@walnut/ui/components/InputNumber/index',
  Radio: '@walnut/ui/components/Radio/index',
  Select: '@walnut/ui/components/Select/index',
  Switch: '@walnut/ui/components/Switch/index',
  TimePicker: '@walnut/ui/components/TimePicker/index',
  TreeSelect: '@walnut/ui/components/TreeSelect/index',
}
```

`resolve` 里的查找顺序不变：先查 admin glob 的 `componentMap`，未命中再查 `UI_PACKAGE_COMPONENTS`——**迁移前映射是休眠的**（admin 源码里的同名组件先命中），组件迁出后自动切换到包来源。因此这张表可以在建包批一次性加全 11 个名字（含尚未迁移的），后续每个迁移提交不需要再动 vite.config.ts。

- **显式 import 并存**：非模板消费**本来就必须显式**（useDropdown / WithValueProps / props 类型 / tsx 里的 WRadio），这是「结合」中不可省的一半；产品代码里仅剩的 2 处 resolver 依赖标签（Tree 的 `<WDropdown>`、TransitionSelect 的 `<WSelect>`）**建议**顺手改显式 import（编译期可见优于运行期解析），但不作硬性要求——resolver 已保证它们不破。

**选型依据（量化，2026-12-02 实测）**：

| 选项             | 改动面                                                      | 后果                                                                                                 |
| ---------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 只扩 resolver    | vite.config.ts 一处                                         | 非模板消费（useDropdown 等 4 类）仍必须显式 import——「只扩 resolver」根本没有覆盖它们的路径；不成立  |
| 全部显式 import  | 10 个文件 20 处标签补 import，其中 18 处在 demo             | demo 是低维护展示区，为迁包翻 8 个 demo 文件不成比例；且这些标签的 d.ts 声明直接消失，模板失去类型面 |
| **结合（推荐）** | vite.config.ts 一处 + demo 零改动 + 产品代码 2 处建议显式化 | 存量标签全部继续工作；显式 import 覆盖非模板面；d.ts 新来源条目照常生成                              |

**残余风险自查法**：静态映射表漏名字的失效方式与旧 glob 一模一样（resolver 返回 undefined → 运行期 `Failed to resolve component` 警告，构建不红）——拦它的门禁是 §3.3 的 d.ts diff 审阅 + §6 冒烟（一个组件同时出现在 componentMap 与映射表两张清单里，逐张卡核对即可）。不做「blind fallback」（`W<名>` 未命中就盲指包路径）——那会把所有未知 W 标签变成构建期模块解析错误，改变未知组件的失败语义，影响面不可控。

### 3.3 components.d.ts（提交进仓的生成物）

**真实再生成流程**：这份 d.ts 的唯一产出者是 unplugin-vue-components 插件，在真实的 `pnpm dev` / `pnpm build` 期间扫描写出（`pre*` 钩子不生成它）；配置了 `syncMode: 'append'`——**声明只增不减**，删除 / 挪走的组件会留下陈旧条目（现状已有实证：`WCheckbox` 在 d.ts 里有一条声明，但全仓 0 处 `<WCheckbox>` 标签——就是历史上某次删除后没清理的陈旧条目）。

执行口径：

1. **每个迁移提交顺手机械改 d.ts**：把该组件的条目来源手工改成新说明符（`@walnut/ui/components/<Name>/index`），两处都要改（`declare module 'vue'` 的 GlobalComponents 块 + 底部 `For TSX support` 的 `declare global` 块）。不改的后果是**响的**：陈旧条目指向已删除的 `@/components/UI/...` 文件，vue-tsc 直接报模块不存在——这是好事（强制收口），但会让中间提交的 types:check 变红，所以按提交粒度同步改。
2. **S5 跑一次真实 `pnpm dev`（或 `pnpm build`）让插件重写校验**：git diff 应为**空或仅注释性抖动**——因为手工改写用的说明符与 resolver 返回值逐字一致。diff 非空时逐行审，找出手工改写与插件产出的偏差。
3. **预期终态 diff**（相对迁移前）：7 个条目改来源（`WDatePicker` / `WDynamicTags` / `WDropdown` / `WTreeSelect` / `WSelect` / `WRadio` / `WCheckbox`——注意 `WCheckbox` 现条目本来就是陈旧的，改后变成指向包来源的真条目）；`WInputNumber` / `WSwitch` / `WTimePicker` 本来就没有条目（无标签用法），**不应出现**；若生成中出现这仨名字，说明插件把包内组件误当全局组件扫描了，停下来排查（预期不会：unplugin 的 include/exclude 按模块真实路径过滤，包源码经 workspace symlink 解析到真实路径后不在 node_modules 下）。
4. 新来源条目的形态：

```ts
declare module 'vue' {
  export interface GlobalComponents {
    WDatePicker: (typeof import('@walnut/ui/components/DatePicker/index'))['default']
  }
}
```

（`declare global` 块同型改写。）`For TSX support` 块由 `dtsTsx: true` 维护，两块必须同步。

## 4. admin 侧善后

**原目录删除清单**（每张迁移卡提交时即删，不留转发壳——componentMap 与显式 import 同提交改写，转发壳只会制造「两个真源」）：

```text
apps/admin/src/components/UI/DatePicker/
apps/admin/src/components/UI/InputNumber/
apps/admin/src/components/UI/Switch/
apps/admin/src/components/UI/DynamicTags/
apps/admin/src/components/UI/TimePicker/
apps/admin/src/components/UI/Dropdown/
apps/admin/src/components/UI/TreeSelect/
apps/admin/src/components/UI/Select/
apps/admin/src/components/UI/Radio/
apps/admin/src/components/UI/Checkbox/
apps/admin/src/components/HOC/WithValue.tsx
```

**`W` 前缀约定不变**：`<W<目录名>>` 的注册名来自 vite resolver（目录名去 `W` 前缀匹配），与组件 `defineOptions` 的 name（`WCompUIDatePicker` 一类）无关——迁移后两套名字都不改，schema、模板标签、d.ts 声明的名字零变化。组件 `defineOptions` 里的怪名（TreeSelect 的 `name: 'Name'`）原样保留，记入清理候选。

**批次边界**：`@/const/transition` **不随本批上收**——它的消费方 TransitionSelect（`Extra:`）与 WTransition（`Extra:`）都是 B 类纯展示件，属 M2；`ValueOfAppConstTransitionName` 的去留在 M2 跟着 Transition 一起定。同理 Form / Table / CRUD / Tree 的任何部分不在本批（ADR 0034 决策 4：永不整体迁）。admin 侧留守但**必须改写 import** 的文件全名单：Form/src/types.ts（9 条类型）、Dict/types.ts（3 条类型）、ApiSelect 与 RoleSelect（WithValueProps）、Tree/index.vue（useDropdown + 可选显式化 WDropdown）、TransitionSelect（可选显式化 WSelect）、useMenuFormSchema.tsx（WRadio default）、demo/UI/Dropdown.vue（useDropdown）。

## 5. 步骤编排

每步一个提交；S1–S4 期间每步提交后跑该步的验证命令再进下一步。**执行前置**：短期批（S1–S6）已全部实施、`pnpm install` 干净、`git status` 干净。

**S0 · commitlint scope 登记（独立小提交，先于一切）**

- 改 `tooling/commitlint-config/index.ts`：SCOPES 的 platform-web 段（client / http 行旁）加 `'ui'`。
- 提交：`chore(commitlint-config): SCOPES 登记 ui 包 scope`。
- 验证：`pnpm walnut lint:root` 绿；`pnpm exec commitlint --echo "chore(ui): probe"` 之类探针不再报 scope 非法（或直接依赖后续 S1 提交通过钩子证明）。

**S1 · 建包 + 第一批 3 个纯透传组件（`feat(ui)` 提交）**

把「三处同步」在最小面上当场走通一遍，是本计划的防呆设计——建包与首批判次同一提交，exports 通配才有命中文件（lint:exports 的 `exports-glob-matches` 要求至少命中一个）。

1. 按 §1.2–§1.6 建包骨架：package.json（exports 此刻只有 `./*` 一条，WithValue 的字面量条目到 S3 才加）、turbo.json、tsconfig.json、eslint.config.ts、README。
2. 按 §1.7 登记面：versioning.fixed、admin dependencies、knip（doc-refs 豁免条目删除也在此提交）。
3. 迁移 DatePicker / InputNumber / Switch（三张卡 §2.1–§2.3）：整目录平移 + 删原目录 + componentMap 三条改写 + d.ts 三条手工改源（Switch / InputNumber 无条目，只有 DatePicker 一条）。
4. vite resolver 加 `UI_PACKAGE_COMPONENTS` 静态映射（11 名全量，含未迁移的 8 个——休眠无副作用）。
5. `pnpm install`（lockfile 的 importers 段出现新包，catalog 零变化）。
6. 提交：`feat(ui): 建立 @walnut/ui 包并迁移 DatePicker/InputNumber/Switch`。

- 验证：`pnpm walnut boundaries` / `lint:turbo-cache` / `lint:exports` / `lint:lockfile` / `syncpack:lint` / `check-doc-refs` 全绿；`pnpm test`（根，versioning-config.test.ts 锁步用例绿）；admin 目录 `pnpm types:check` 绿；`pnpm --filter @walnut/admin build` 绿且无 `Failed to resolve component` 警告。
- **关键观察点（本包唯一真正的未知数）**：包内 .vue 经 workspace symlink 被消费时，unplugin-vue-components 与 NaiveUiResolver 是否照常处理（判断依据：Vite 默认解析 symlink 到真实路径，包源码不在 node_modules 下）。症状若出现（`n-date-picker` 不渲染 / 警告），在本步停下排查，不要继续 S2。

**S2 · TreeSelect + Dropdown（`feat(ui)` 提交）**

1. 迁移 §2.6 / §2.7 两卡；componentMap 一条（TreeSelect）；d.ts 的 `WTreeSelect` / `WDropdown` 两条改源。
2. admin 侧 import 改写：Tree/index.vue 与 demo/UI/Dropdown.vue 的 useDropdown 说明符改 `@walnut/ui/components/Dropdown/useDropdown`；Tree 的 `<WDropdown>` 标签此步**顺手改显式 import**（§3.2 建议，编译期可见）。
3. 提交：`feat(ui): 迁移 TreeSelect 与 Dropdown 进 @walnut/ui`。

- 验证：admin `types:check` 绿；打开 system/user 或 system/role 页（TreeSelect schema）与任一 Table 页右键（Tree 的 WDropdown）确认渲染。

**S3 · WithValue（`feat(ui)` 提交）**

1. 迁移 §2.8 卡：单文件平移 + package.json exports 加字面量条目 + ApiSelect / RoleSelect 说明符改写。
2. 提交：`feat(ui): 迁移 WithValue HOC 并登记 exports 字面量条目`。

- 验证：`pnpm walnut lint:exports` 绿（字面量目标存在）；admin `types:check` 绿；打开含 ApiSelect / RoleSelect 的表单页（system/user 的新增 / 编辑）确认下拉渲染。

**S4 · Select + Radio + Checkbox（`feat(ui)` 提交）**

1. 迁移 §2.9–§2.11 三卡：componentMap 三条 + 两类 `@/` 改写（包内相对化 + Dict/types.ts 三条类型说明符）+ useMenuFormSchema.tsx 的 WRadio default import 改写 + d.ts 三条改源（WSelect / WRadio；WCheckbox 的陈旧条目改成真条目）。
2. 提交：`feat(ui): 迁移 Select/Radio/Checkbox 值转换组件`。

- 验证：admin `types:check` 绿。

**S5 · d.ts 真实再生成 + diff 审阅（`feat(admin)` 或并入 S4 后的独立小提交）**

1. 跑 `pnpm --filter @walnut/admin dev`（或 build）让插件重写 d.ts；`git diff types/generated/components.d.ts` 预期**空或仅注释抖动**（§3.3 流程 2）；非空则逐行审并修正手工改写偏差。
2. 有 diff 就提交（`chore(admin): components.d.ts 与插件产出对齐`），无 diff 不产生提交。

- 验证：diff 审阅结论记进提交说明（哪些条目改了来源、哪些不该出现的名字没出现）。

**S6 · admin 全量验证 + 文档登记**

1. `pnpm --filter @walnut/admin build` → `pnpm --filter @walnut/admin preview`（端口 8080）跑 §6 冒烟清单。
2. 全仓门禁按 §7 逐条跑。
3. 文档三处登记（§1.7 #10，`docs(docs)` 独立提交）；主计划批次表的 M1 勾选由主文档维护者随推进更新。

- 提交：`docs(docs): 架构页与 turbo 页登记 @walnut/ui`。

## 6. 手动冒烟清单（不可省——静默断渲染没有任何构建门禁能拦）

按「schema 键 + 所在视图文件」给口径（本 admin 的菜单路由由后端 seed 驱动，文件路径是稳定锚点；页面名即 seed 菜单名）：

| #   | 组件              | 打开哪                                                                                     | 用什么验证                                                                                     |
| --- | ----------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| 1   | Switch            | 个人中心偏好（me/tabs/preference/theme、layout、accessibility）与系统设置 DevSettings 面板 | `Base:Switch` 的开关渲染并可切换（非 demo 消费 40 处的最大面）                                 |
| 2   | Select            | 同上两处（me/tabs/preference/basic 等）+ system/locale、system/role、system/dict/detail    | `Base:Select` 下拉展开、选中回显                                                               |
| 3   | InputNumber       | DevSettings（app/tab/header/footer/menu 面板）+ system/lang、system/role、system/menu 表单 | `Base:InputNumber` 步进与回显                                                                  |
| 4   | DatePicker        | system/deleted、system/log/auth、system/log/operate 的筛选区                               | `Base:DatePicker` 日期选择                                                                     |
| 5   | TreeSelect        | system/user、system/role 的筛选区与 system/menu 的表单                                     | `Base:TreeSelect` 树选择（含 multiple 的级联 / 半选回显——TreeSelect 逻辑最重，多选场景必测）   |
| 6   | Radio             | 顶栏切换角色弹窗（layout/default/TheHeader/src/switchRole.vue）与 system/menu 表单         | `Base:Radio` 单选；按钮组形态（button: true）在 menu 表单里确认                                |
| 7   | DynamicTags       | views/demo/UI/DynamicTags.vue（demo 页）                                                   | 标签增删回车交互                                                                               |
| 8   | TimePicker        | views/demo/UI/DatePicker.vue 同页（demo 表单含 TimePicker）                                | 时间选择                                                                                       |
| 9   | Checkbox          | views/demo/UI（demo 表单）                                                                 | 多选组                                                                                         |
| 10  | Dropdown          | 任一 Table 页（system/user 列表）右键 / 操作列                                             | `WDropdown` 弹出菜单出现并可关闭（Tree/index.vue 的 hook 链路）                                |
| 11  | WithValue（间接） | system/user 新增 / 编辑（ApiSelect）与 RoleSelect 出现的表单                               | 值转换正确：字符串 / 数字 / 布尔字典值（`sys_shared_status` 的 'true'/'false' 协议）回显不串型 |

冒烟判定口径：组件**出现且可交互**；「空白但无报错」即 §9 的静默断渲染症状，立即按 §9 自查法回查。

## 7. 验收门禁（主计划 M1 验收段的命令逐条 + 预期）

| 命令                                       | 预期                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `pnpm walnut boundaries`                   | 绿——新包 tags `shared` + `platform-web`，后端依赖被结构禁止                              |
| `pnpm walnut lint:turbo-cache`             | 绿——包级 turbo.json 存在、extends / tags 合法、platform-web 组前缀 tag 命中              |
| `pnpm walnut lint:exports`                 | 绿——`./*` 通配命中包内文件；S3 后字面量条目目标存在                                      |
| `pnpm walnut syncpack:lint`                | 绿——workspace 引用 `workspace:*`、其余 `catalog:`                                        |
| `pnpm walnut lint:lockfile`                | 绿——catalog ↔ pnpm-lock 锁步（新包只动 importers）                                       |
| `pnpm walnut check`                        | 绿——ESLint 轨（ui 本地 vue 预设）+ 类型 + 测试 + oxlint + oxfmt                          |
| `pnpm walnut check-doc-refs`               | 绿——且 `ALLOWED_MISSING_PACKAGES` 已无 `@walnut/ui` 条目（包已真实存在，门禁不再是恒真） |
| admin `pnpm types:check`（admin 目录执行） | 绿——d.ts 新旧条目均指向真实文件                                                          |
| `pnpm --filter @walnut/admin build`        | 绿——chunk 产物正常，无组件解析警告                                                       |
| §6 冒烟清单                                | 全部通过（生产 preview 下逐条勾）                                                        |
| `pnpm prepush`                             | 全绿——它是以上静态面的门禁表真源，最终以它为准                                           |

全批基线（主计划 §7，不再逐条展开）：`pnpm lint` / `pnpm types:check` / `pnpm test` / `pnpm prepush`。

## 8. 回滚策略（按提交粒度）

- **S0（scope 登记）**：独立无害，可单独 revert 或永不回滚。
- **S1（建包 + 首批 3 组件）**：revert 该提交即回到迁移前——包目录消失、admin dependencies 回退、lockfile 回退、doc-refs 豁免条目恢复（同一提交内原子）、componentMap 三条回退、d.ts 三条回退。零残留。
- **S2–S4（每批组件一个提交）**：每提交内的改动是自洽闭环（目录迁出 + componentMap 条目 + 该组件的 import 改写 + d.ts 条目），`git revert <提交>` 单独回滚该批组件，不影响已迁移的其他组件。这是每批控制在 2–3 个组件的原因之一：回滚粒度与渲染风险面成正比。
- **S5（d.ts 对齐）**：revert 即回到手工态，无功能影响。
- **S6（文档登记）**：纯文档，任意回滚。
- **回滚后的共同注意点**：revert S2–S4 任一批后，`components.d.ts` 与 componentMap 由 revert 自动还原；但若 S5 之后有新的 dev/build 运行，插件 append 可能重新写回包来源条目——revert 后**不要**再跑 admin dev/build，先核对 d.ts 干净。彻底放弃 M1 时按 S4 → S3 → S2 → S1 逆序 revert。

## 9. 风险与红线回顾

1. **静默断渲染（最高风险，2026-11 真实事故）**：三处同步漏一处的症状与自查法——症状：构建 / 类型检查全绿，页面组件区域空白，控制台 `Failed to resolve component: W<名>`（resolver 漏）或 Form schema 项不渲染（componentMap 漏）。自查三步：① 该组件名在 componentMap 与 `UI_PACKAGE_COMPONENTS` 两张清单里的说明符都指向存在的文件；② d.ts 两块（GlobalComponents + declare global）都有该组件且来源一致；③ §6 清单逐条肉眼过。三步都过仍有空白时，先看浏览器控制台而非构建日志。
2. **peer 双实例**：vue / naive-ui 只设 peer、消费方（admin）经同一 catalog 版本解析——源码直消费形态下 ui 包的源码被 admin 的 bundler 直接编译，根本不存在「包自带一份 vue」的路径；双实例风险只在将来 dist 化（L1 触发条件）时重新评估。ui 包 devDependencies 里的 vue / naive-ui 镜像只为自身类型检查，不进消费方图。
3. **components.d.ts diff 审阅**：`syncMode: 'append'` 让声明只增不减——每提交手工同步 + S5 插件重写对账的双保险见 §3.3；`WCheckbox` 的现存陈旧条目证明「不看 diff 会积累垃圾」。预期外的新名字（尤其 `WInputNumber` / `WSwitch` / `WTimePicker` 不该出现）= 排查信号。
4. **`@/` 别名禁入包**：包 tsconfig 无 `@` alias，`@/` 是 admin 专属——迁移卡里所有 `@/components/HOC/WithValue` 改包内相对路径是硬动作；反过来 admin 侧也不得反向 import 包内相对路径（`@walnut/ui/src/...` 形态），只能走 exports 说明符。knip 对 admin 的 `src/components/**` 豁免不受影响（包不在该目录下）。
5. **重三方禁入**：echarts / codemirror / tinymce / @zxcvbn-ts 类一律不进 dependencies（纯净度硬约束，ADR 0034 决策 2）；本批 11 个组件的 import 枚举（§1.2 注释）就是准入名单，批次 2 迁入新组件时按实际 import 重新枚举、不预抄。
6. **主计划 §6 的其余风险对照**：风险 5（解析口径）——ui 是 `exports` 直指 src 的纯 bundler 包，**不得进后端 dependencies**（boundaries 的 platform-web tag 已结构禁止）；风险 3（verify-deploy-stage）——ui 不产 dist、不进 server 依赖，清单零动作（§1.7 #12 已核对判据）；风险 8（doc-refs 豁免）——删条目与建包同提交。
7. **执行中的新增红线**：迁移提交里**不做顺手重构**（实现逐字搬、只改 import 说明符）；TreeSelect 的 `name: 'Name'`、WithValue 的 contract 根入口 import 等既有瑕疵原样保留并记录，清理留给后续批次——混入重构会让 revert 粒度失效，回滚策略（§8）直接作废。

## 10. 相关文档

- [Package 抽离实施计划](./package-extraction-plan.md) —— 上级文档：M1 的批次定位、验收口径与 §6 风险清单
- [ADR 0034 UI 包分批重建](/content/adr/0034-ui-package-phased-rebuild) —— 源码直消费 / 纯净度 / 批次划分 / 永不整体迁四条决策
- [Package 抽离调研](../industry-research/package-extraction-research.md) —— 业界纯净度样本（element-plus peer 策略 / soybean 源码直消费）与判据来源
- [架构地图](/content/monorepo/architecture) —— 包表与「我要加 X，该放哪」的现行判据
- [Turbo 与包边界](/content/monorepo/turbo) —— tags 语义与 boundaries 规则
