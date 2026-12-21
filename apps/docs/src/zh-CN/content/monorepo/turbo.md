---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: Turbo 配置随构建链路调整，页内含轮次与日期注记，待收口后转稳定
---

# Turbo

## 概述

Walnut Admin 使用 **Turborepo 2.11** 作为任务编排引擎。它负责解决三个核心问题：(1) 按依赖拓扑顺序执行任务；(2) 缓存构建产物避免重复计算；(3) 只对受变更影响的包执行任务。

## 我们做了什么

### 1. 任务拓扑编排

[`turbo.json`](https://github.com/walnut-admin/walnut-admin/blob/main/turbo.json) 是任务定义的唯一真源
（任务集合随门禁增删而变，本文只摘录主要任务）：

```jsonc
{
  "tasks": {
    "transit": {
      "dependsOn": ["^transit"], // ← 传递节点（没有对应脚本）：把上游**源码**串进哈希
      "inputs": ["$TURBO_DEFAULT$", "!**/*.md"],
    },
    "build": {
      "dependsOn": ["^build"], // ← 关键：先构建所有上游依赖
      "outputs": ["dist/**", ".vitepress/dist/**"],
      "env": ["VITE_*", "MODE"], // 环境变量影响 → 变更时缓存失效
    },
    "build:stage": {
      "dependsOn": ["^build:stage"], // admin 侧 vite build --mode stage
      "outputs": ["dist/**", "dist-staging/**", ".vitepress/dist/**"], // ← staging 落 dist-staging
      "env": ["VITE_*", "MODE"],
    },
    "dev": {
      "dependsOn": ["^build"], // 先构建上游产物（server 运行时 import 双格式 dist 的 ESM 面）
      "persistent": true, // 长期运行（dev server）
      "interruptible": true, // 允许被信号中断（配合 persistent）
      "cache": false, // 不缓存
    },
    "preview": {
      "dependsOn": ["^build"], // 与 dev 同构：本地预览生产构建产物
      "persistent": true,
      "interruptible": true,
      "cache": false,
    },
    "lint": { "dependsOn": [], "cache": true },
    "lint:fix": { "dependsOn": [], "cache": false },
    "types:check": { "dependsOn": ["transit"], "cache": true }, // ← 不挂 ^build，靠 transit 拿上游源码
    "test": { "dependsOn": ["^build"], "cache": true },
    "clean": { "dependsOn": [], "cache": false },
    "clean:all": { "dependsOn": [], "cache": false },
  },
}
```

**`transit` 为什么存在**：本仓多个共享包**不构建**（`build` 只是一句 echo，哪些包属于这一类以各包
`package.json` 的 `build` 脚本为准），下游读到的是它们的**源码**，
而 `types:check` 原本 `dependsOn: []` ⇒ 改依赖包源码时它**不失效**、直接回放旧的类型结论。
`transit` 是没有脚本的传递节点，让「上游的 inputs」沿依赖图逐级并进本 task 的哈希。
实测与取舍见 [Turbo 缓存边界 §4.2](./turbo-cache-boundary)。

**`dependsOn: ["^build"]`** 是核心设计——`^` 前缀表示"拓扑依赖"：Turbo 会自动计算包的依赖图，先执行被依赖的包的 `build`，再执行依赖者的 `build`。

```
依赖图：contract → utils → client → admin
执行序：contract#build → utils#build → client#build → admin#build
```

**`dev` / `test` 也依赖 `^build`**：后端运行时 `import '@walnut/contract'` 走 `exports.import` → `dist/index.js`（见 ADR 0002 / 0033），而 `dist/` 是 gitignore 的构建产物。fresh clone 后直接 `pnpm walnut dev:server` 若缺这一步会 MODULE_NOT_FOUND——因此 `dev` 与 `test` 都先跑一次 `^build`（Turbo 缓存，通常 <1s）。

**`build:stage` 是独立任务**：`pnpm walnut build:stage` = `turbo build:stage --filter=@walnut/admin`，由 admin 的 `build:stage`（`vite build --mode stage`）脚本承载，替代早期 `turbo build -- -- --mode stage` 的三重 `--` 透传（透传参数会泄漏给图中所有任务，且链路脆弱）。

### 2. 构建缓存

Turbo 对每个 task 做 **content-aware hashing**：hash 源码 + 依赖 + 环境变量 → 如果与上次相同 → 直接复用缓存产物。

```jsonc
"build": {
  "inputs": [
    "$TURBO_DEFAULT$",    // 默认 hash 包内所有文件（git 跟踪 + 未被忽略的未跟踪文件）
    "env-local/**",       // 必须显式写——它被 gitignore，而 Vite 的 envDir 就是它
    "!README.md",         // 排除——README 变更不影响构建
    "!**/*.md",           // 排除——Markdown 变更不影响构建
    "!**/tsconfig.tsbuildinfo"  // 排除——增量编译元数据
  ],
  "outputs": ["dist/**", ".vitepress/dist/**"]  // 声明构建产物位置（用于缓存恢复）
}
```

**效果**：没改过的包 → 200ms 从缓存恢复（vs 重新构建的 10-30s）。"CI 中 cache hit 率通常 > 80%" 是**期望值**——CI workflow（`.github/workflows/ci.yml`）已接入，该指标待实测。

> 🧊 **「改哪个文件会让哪个 task 的缓存失效」的完整实测判据表在
> [Turbo 缓存边界](./turbo-cache-boundary)** —— 包括四条已经修掉的缝
> （`build:stage` 漏产物目录导致**缓存命中却一个文件都不产出**、`types:check` 看不到依赖包源码、
> 解密后的 `env-local` 不进哈希、`@walnut/server` 两条构建流程共用一个 `dist`），
> 以及守这些不变量的门禁 `pnpm walnut lint:turbo-cache`（push 前 + CI + 发版电池三处都跑）。

### 3. 环境变量感知

Turbo 2.x 的 **Strict Environment Mode** 要求显式声明 task 依赖哪些环境变量：

```jsonc
"build": {
  "env": ["VITE_*", "MODE"]     // 这些变量变更 → 缓存失效
}
```

```jsonc
// 运行时可见但**不进哈希**的变量。
// ⚠️ `NODE_ENV` 刻意在这里而不是 `globalEnv`：它必须可见（Turbo 严格模式会剥离未声明的
// 变量，而 NODE_ENV 不在 Turbo 的内置放行名单里），但没有任何 task 的**产物**取决于外部
// 传进来的这个值 —— 各工具链自己会设定它（Vite build 强制 production、vitest 强制 test、
// 后端 build 由脚本 `cross-env` 设定）。放进 globalEnv 的实测代价是「同一份代码换个
// NODE_ENV 就跑满 90 个 task」，白扔一整轮缓存。
"globalPassThroughEnv": [
  "CI", "NODE_ENV", "GITHUB_TOKEN", "VERCEL_TOKEN", "TURBO_TOKEN", "TURBO_TEAM"
]
```

`VITE_*` 通配符覆盖所有前端构建时变量（具体变量集合以 `@walnut/vite-config` 的 env schema 为准）。后端环境变量不需要声明——后端在运行时从 `.env` 读取，不影响构建产物。

> 更细的一层：`VITE_*` 是**进程环境**里的变量；Vite 构建时还会从磁盘读 `env-local/.env*`
> （`envDir`），那一份靠 `inputs` 里的 `env-local/**` 进缓存键 —— 两条通道都要管，
> 详见 [Turbo 缓存边界 §4.3](./turbo-cache-boundary)。

### 4. Tag-Based 架构边界

Tag-Based 架构边界（Turbo 2.9 引入时是实验特性，2.11 下依然由 `turbo boundaries` 强制执行）——通过标签声明包的角色并强制依赖方向。2026-12-02（M6）起改为**三轴 tag**：`kind-*`（包的角色）/ `platform-*`（可被谁依赖）/ `layer-*`（预留，仅标记），规则也从清一色 `deny` 升级为 allow 矩阵；2026-12-04（M2）为小程序新增 `platform-mini`：

```jsonc
// 根 turbo.json（2026-12-04：M6 三轴 + platform-mini）
{
  "boundaries": {
    "tags": {
      // 库只能依赖库 / 生成物 / 工具链
      "kind-lib": { "dependencies": { "allow": ["kind-lib", "kind-generated", "kind-tooling"] } },
      // 应用 / 宿主只补一个方向：不能依赖另一个应用
      "kind-app": { "dependencies": { "deny": ["kind-app"] } },
      // 工具链只依赖工具链
      "kind-tooling": { "dependencies": { "allow": ["kind-tooling"] } },
      // 生成物只依赖生成物 / 工具链（devDeps 的配置包是 tooling）
      "kind-generated": { "dependencies": { "allow": ["kind-generated", "kind-tooling"] } },
      // 平台轴：any 只能依赖 any；web 可依赖 web + any；node 可依赖 node + any；mini 可依赖 mini + any
      "platform-any": { "dependencies": { "allow": ["platform-any"] } },
      "platform-web": { "dependencies": { "allow": ["platform-web", "platform-any"] } },
      "platform-node": { "dependencies": { "allow": ["platform-node", "platform-any"] } },
      "platform-mini": { "dependencies": { "allow": ["platform-mini", "platform-any"] } },
    },
  },
}
```

allow 是**传递闭包**语义：未来新增包若漏了 platform tag，会作为传递依赖直接判红（不是静默豁免）。
`layer-*` **只标记、不设规则**：server 的六层是包内概念，硬套到 workspace 包会造第二套语义；它留给
L3/L5 真正把 server lib 升包时启用。轴完整性由 `pnpm walnut lint:turbo-cache` 的两条规则机械守：
`tag-axis-coverage`（每包恰好 1 个 `kind-*` + 1 个 `platform-*` + 0..1 个 `layer-*`）与
`tag-axis-value`（三轴取值白名单，拼错一个字即红）。

各包的标签（2026-12-02 · M6；本表的行数随包数走 —— 判据是「每个 workspace 包一行」，不写死数字）：

| 包                          | 标签                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@walnut/admin`             | `kind-app`, `platform-web`                                                                                                                             |
| `@walnut/docs`              | `kind-app`, `platform-web`                                                                                                                             |
| `@walnut/server`            | `kind-app`, `platform-node`                                                                                                                            |
| `@walnut/e2e`               | `kind-app`, `platform-node`                                                                                                                            |
| `@walnut/desktop`           | `kind-app`, `platform-web`（路线 A：主进程零 workspace node 依赖，Node 能力来自 electron 生态的 npm 依赖）                                             |
| `@walnut/mobile-app`        | `kind-app`, `platform-web`（Capacitor 壳承载浏览器 WebView；`platform-mini` 只给微信小程序 miniapp）                                                   |
| `@walnut/miniapp`           | `kind-app`, `platform-mini`（weapp-vite 7 + wevu 的微信小程序；只消费 `platform-mini` / `platform-any`，误引 platform-web / platform-node 包直接判红） |
| `@walnut/contract`          | `kind-lib`, `platform-any`, `layer-infra`                                                                                                              |
| `@walnut/types`             | `kind-lib`, `platform-any`, `layer-infra`（`walnut.platform` 标 `web`：只有前端消费；tag 表达「可被谁依赖」，元数据表达「实际消费方」）                |
| `@walnut/utils`             | `kind-lib`, `platform-any`, `layer-infra`                                                                                                              |
| `@walnut/client`            | `kind-lib`, `platform-web`                                                                                                                             |
| `@walnut/http`              | `kind-lib`, `platform-any`（2026-12-10 从 platform-web 上收，ADR 0041）                                                                                |
| `@walnut/hoc`               | `kind-lib`, `platform-web`                                                                                                                             |
| `@walnut/ui`                | `kind-lib`, `platform-web`                                                                                                                             |
| `@walnut/ui-composite`      | `kind-lib`, `platform-web`                                                                                                                             |
| `@walnut/ui-motion`         | `kind-lib`, `platform-web`                                                                                                                             |
| `@walnut/ui-plugin`         | `kind-lib`, `platform-web`                                                                                                                             |
| `@walnut/api-types`         | `kind-generated`, `platform-any`, `layer-infra`                                                                                                        |
| `@walnut/tsconfig`          | `kind-tooling`, `platform-any`                                                                                                                         |
| `@walnut/eslint-config`     | `kind-tooling`, `platform-any`                                                                                                                         |
| `@walnut/commitlint-config` | `kind-tooling`, `platform-any`                                                                                                                         |
| `@walnut/vitest-config`     | `kind-tooling`, `platform-any`                                                                                                                         |
| `@walnut/vite-config`       | `kind-tooling`, `platform-any`                                                                                                                         |
| `@walnut/scripts`           | `kind-tooling`, `platform-any`                                                                                                                         |
| `@walnut/release`           | `kind-tooling`, `platform-any`                                                                                                                         |

> `tooling/` 下各包的 workspace 级 `turbo.json` 内容相同（`{"extends": ["//"], "tags": ["kind-tooling", "platform-any"]}`）——
> 预设包是纯 JSON、脚本包由 Node 原生执行，**没有一个**依赖 `platform-web` 或某个 app。
> 旧单轴 tag（`shared` / `pure` / `app` / `frontend` / `backend` / `docs` / `e2e` / `generated` / `tooling`）
> 于 2026-12-02 全部退役；迁移决定与 22 包映射见 [ADR 0017 的 2026-12-02 追记](/content/adr/0017-package-reorganization)。

```bash
pnpm turbo boundaries   # 检查是否有包违反了边界规则（pre-push 与 CI 中强制执行）
```

## 本地缓存的自动回收与并发上限

```jsonc
"cacheMaxAge": "14d",     // 缓存条目最长留 14 天
"cacheMaxSize": "5GB",    // 缓存目录体积上限
"concurrency": "4"        // 同时跑几个 task
```

前两个要 **Turbo 2.10+**（2026-09-23 从 2.9.14 升到 2.11.2 才拿到）—— 在此之前
`.turbo/cache` 只涨不落，要手工清。

`concurrency` 的关键事实：**Turbo 的默认值是 10**，而本仓 12 核、`test` 任务下每个 vitest
进程默认又会按 CPU 数开 worker ⇒ 两级并发乘起来最坏能到 10×12 个进程。收到 4 是把它砍掉一半多。

> ⚠️ **升级时踩到的一条**：`turbo@2.11.3` 当天发布（约 9 小时前），被本仓自己的
> `minimumReleaseAge: 1440`（24 小时成熟期）拦下 —— pnpm 直接拒绝安装并提示三种绕过方式。
> **没有**去动 `minimumReleaseAgeExclude`（那是供应链策略，不为图新而松），而是选了已过成熟期的
> `2.11.2`。这条规矩值得记住：升级先看成熟期，别第一时间改豁免清单。

## 没做什么 / 为什么

### 不配置 Remote Cache（已决定，2026-08-08）

Turborepo Remote Cache（Vercel 托管或自建）可以跨 CI 机器共享缓存，但当前是单人维护、CI 规模小，单机缓存已够用——**已决定不接入**。`globalPassThroughEnv` 保留 `TURBO_TOKEN`/`TURBO_TEAM` 透传，若未来 CI 并行度提升（多台机器同时构建），接入零配置改动。

### 不设 vitest 的 `maxWorkers`（测过，无差异）

参考仓把 `concurrency: 4` 与 vitest 的 `maxWorkers: '50%'` **配套**设（两级并发放一起收敛）。
本仓**只设了前者**，理由是实测：

| vitest `maxWorkers`   | 全仓 `pnpm test --force` 两次 |
| --------------------- | ----------------------------- |
| 不设（默认按 CPU 数） | 11.2s / 9.5s                  |
| `'50%'`               | 9.8s / 9.9s                   |

**没有可辨差异**，而 `@walnut/vitest-config` 自己的定位是「只收敛会漂移的东西，不设聪明的默认值」——
为一个测不出收益的项去改全仓测试语义不划算；何况在 2 核 CI 上 `50%` 会只剩 1 个 worker，反而可能欠配。
真要收敛，正确的触发条件是**观察到 CI 上因争抢导致的超时**，而不是「参考仓这么写了」。

### CI 使用 affected-only

CI（`.github/workflows/ci.yml`）对 `lint` / `types:check` / `test` 使用 `turbo run <task> --affected`——只检查受变更影响的包。`turbo boundaries` 检查全仓（tag 规则与受影响集无关，全量扫描也只需数秒）。

**必须显式给出比较基准**：`--affected` 默认对比"当前分支与默认分支的 merge-base"，而本仓是直接 push main —— merge-base 就是 HEAD 自身，受影响集会算成空集、门禁静默跳过。CI 里通过 `TURBO_SCM_BASE` / `TURBO_SCM_HEAD` 显式指定（PR 用 `base.sha`，push 用 `event.before`，全零时回退 `HEAD^`），并有一道"有文件变更但受影响包为 0 → 失败"的自检。
LINK https://turborepo.dev/docs/guides/skipping-tasks

---

## 常用命令

```bash
turbo build                    # 全量构建
turbo build --filter=@walnut/admin  # 只构建 admin
turbo build --filter=@walnut/admin...  # admin + 其依赖
turbo build --dry              # 看执行计划（不真跑）
turbo dev                      # 启动所有 dev server
turbo boundaries               # 检查架构边界
```

---

## 关键文件

| 文件                                                                            | 作用                                                                                               |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [turbo.json](https://github.com/walnut-admin/walnut-admin/blob/main/turbo.json) | 任务定义 + 缓存 + 边界 + 环境变量                                                                  |
| 各包的 `turbo.json`                                                             | 包级三轴标签声明（`kind-*` / `platform-*` / `layer-*`，如 `"tags": ["kind-lib", "platform-web"]`） |

## 相关 ADR

- [ADR-0012: Frontend-Backend Toolchain Divergence](/content/adr/0012-toolchain-divergence.md)（Decision 3-6）
