# Infra 配置架构

本文档说明 NestJS + SWC 的配置架构设计。

## 目录结构

```
infra/
├── nest/           # Nest CLI 配置文件
│   ├── dev.json    # 开发环境
│   ├── stage.json  # 预发布环境
│   └── prod.json   # 生产环境
├── swc/            # SWC 编译器配置
│   ├── dev.swcrc   # 开发环境
│   ├── stage.swcrc # 预发布环境
│   └── prod.swcrc  # 生产环境
└── README.md       # 本文档
```

## 环境差异

> ⚠️ **产物目录按画像分离**（2026-09-23）：`prod` → `dist/`、`stage` → `dist-stage/`。
> **不要**把两者改回同一个目录 —— turbo 缓存命中时**不真跑构建**，而是按任务键把声明的
> `outputs` 重放回盘上；两条流程声明同一个产物面时，后跑的那次（含缓存重放）决定盘上留的是
> 哪一版，**且不会报错**。更直接的一层：`deleteOutDir: true` 会先把对方的产物**删掉**再写。
>
> ⚠️ **`outDir` 的真源是 tsconfig，不是 `nest/<环境>.json`**（2026-09-23 实测踩到）：
> 在 `nest/stage.json` 的顶层与项目级都写 `compilerOptions.outDir: "dist-stage"` 后，
> Nest 的 **SWC builder 完全忽略它** —— 编译产物照旧落 `dist/`（因为
> `apps/server/tsconfig.json` 里写着 `outDir: "./dist"`），**只有 `assets[].outDir` 生效**；
> 而 `deleteOutDir: true` 照样把 prod 的 `dist` 删了。正确做法是给 staging 一份自己的
> tsconfig（`apps/api/tsconfig.app.stage.json`，只覆盖 `outDir` 与 `tsBuildInfoFile`），
> 再让 `nest/stage.json` 的 `tsConfigPath` 指向它。
>
> 路径的**四处**同源声明（改一处必须改其余）：
> ① `apps/api/tsconfig.app.stage.json` 的 `outDir`（**真源**）；
> ② `nest/stage.json` 的 `tsConfigPath`（顶层与 `projects.api` **两处都要改**）与三条 `assets[].outDir`；
> ③ `package.json` 的 `start:stage`；
> ④ 根 `turbo.json` 的 `build:stage.outputs`。
> 门禁 `pnpm walnut lint:turbo-cache` 会顺着 `tsConfigPath → extends` 链把 `outDir` 解出来核对这些。
>
> ⚠️ 另：`nest/*.json` 由 **Nest CLI 按严格 JSON 解析**（不是 JSONC）—— **别在里面写注释**，
> 否则构建直接报 `Expected property name or '}' in JSON`。所以本节的说明放在这里而不是配置里。

### 开发环境 (dev)

- **sourceMaps**: 启用（便于调试）
- **inlineSourcesContent**: 启用
- **watchAssets**: 启用（静态资源热更新）
- **minify**: 禁用

### 预发布环境 (stage)

- **sourceMaps**: 启用（便于排查问题）
- **inlineSourcesContent**: 禁用
- **watchAssets**: 禁用
- **minify**: 禁用
- **产物目录**: `dist-stage/`（内部仍是 `apps/api/src/` —— 那由 Nest monorepo 的 `root` 决定）

### 生产环境 (prod)

- **sourceMaps**: 禁用
- **watchAssets**: 禁用
- **minify**: 启用（基础压缩）
- **产物目录**: `dist/`

## 静态资源处理

静态资源通过 Nest CLI 的 `assets` 配置处理：

| 资源目录      | 说明                 | 输出路径（prod / stage）                                      |
| ------------- | -------------------- | ------------------------------------------------------------- |
| `i18n/**/*`   | 国际化文件           | `dist/apps/api/src/i18n` · `dist-stage/apps/api/src/i18n`     |
| `public/**/*` | 静态文件（图片等）   | `dist/apps/api/src/public` · `dist-stage/apps/api/src/public` |
| `views/**/*`  | 模板文件（邮件模板） | `dist/apps/api/src/views` · `dist-stage/apps/api/src/views`   |

### strip root 与 `assets[].outDir` 的关系

Nest CLI 的 assets manager 把 **tsconfig 的 effective rootDir** 当 strip root：
目标路径 = `outDir` + （源文件绝对路径去掉 strip root 后的剩余段）。这里有两个必须同时成立的约定：

1. **`apps/server/tsconfig.json` 不写 `rootDir`**（这是根配置的约束，别在这里加）：
   api 的 tsconfig 覆盖 `apps/api/src` 与全部 `libs/*/src`，TypeScript 推断出的公共源目录是
   `apps/server/`，与 SWC 的产物布局（`dist/apps/api/src/...`、`dist/libs/*/src/...`）同根。
   曾把根配置显式写成仓库根（从 `apps/server/` 出发的 `../../`），导致 assets 的剩余路径多出
   一段 `apps/server/apps/api/src` 前缀、拷进 `dist/apps/api/src/apps/server/...`：
   HTTP 仍 200，但静态文件每次请求 ENOENT。
   **2026-11-29 起 api 的 tsconfig 也显式写 `"rootDir": "../../"`**（cli / worker 原本就有）——
   这不会改变 strip root：`../../` 从 `apps/api/` 解析出来就是 `apps/server/`，正是根配置的推断值。
   显式写的目的是让 per-app 独立类型检查（`tsrs -p apps/api/tsconfig.app.json`）不再因 TS7 的
   `rootDir` 默认值报 TS6059（ADR 0032）。**根配置仍然不写 `rootDir`。**
2. **api 的三条 `assets[].outDir` 是产物根（`dist` / `dist-stage`），不是 `dist/apps/api/src`**。
   资源 glob 本身在 `apps/api/src` 下，strip 之后剩余段已含 `apps/api/src`；outDir 再写
   `dist/apps/api/src` 会重复一层。

`pnpm build` / `pnpm build:stage` 构建末尾会跑
`node infra/scripts/verify-build-assets.ts <dist 根>` 机械核对
`public/favicon.ico`、`public/images/demo.png`、`i18n/en_US/index.json`、
`views/template/mailer/welcome.hbs` 是否落盘，并同时断言 **产物里没有未改写的
`@walnut-server/…` / `@/…` 导入（`require(...)` 与 `from '…'` 两种形态）**、**每个 lib 的
`dist/libs/<name>/src/index.js` 存在**、**api / worker 的入口 `main.js` 存在且是 ESM 语法**、
**`package.json` 的 `type` 是 `module`**、**dist 下相对 specifier 全部带 Node ESM 可解析扩展名
（跳过 `public/**`）**。
**升级 Nest CLI 后先跑构建**：断言红了说明 strip root / outDir / paths 注入 / 产物格式契约变了，
按上面的约定重新对齐，而不是把断言删掉。

## 路径映射

路径别名的**唯一真源**是 `apps/server/tsconfig.json` 的 `compilerOptions.paths`：

- `@/*` → `./apps/api/src/*`
- `@walnut-server/<lib>` → `./libs/<lib>/src`
- `@walnut-server/<lib>/*` → `./libs/<lib>/src/*`

**三份 `infra/swc/*.swcrc` 不写 `jsc.paths` / `jsc.baseUrl`**（2026-11-29，ADR 0032）：Nest CLI 12
的 SWC builder 会自动把 tsconfig 的 `paths` + `pathsBasePath` 注入 `swcOptions`
（`@nestjs/cli/lib/compiler/defaults/swc-defaults.js`），`.swcrc` 里再手抄一份没有消费者，而且
两份表会互相掩盖错误。别名漏注入由构建末尾的 `verify-build-assets.ts` 断言（产物里不允许残留
`@walnut-server/…` / `@/…` 的导入）。

产物**模块格式**同理只有一处真源：`package.json` 的 `"type": "module"` + 根 `tsconfig.json` 的
`module: esnext` / `moduleResolution: bundler`。Nest CLI 12 在 ESM 项目且 tsconfig module ≥ ES2015
时自动给 SWC `module: { type: 'es6', resolveFully: true }`，并把 `paths` 别名与无扩展名相对导入
改写成带 `.js` 的完整 specifier（目录导入改写成 `/index.js`）。**三份 swcrc 也不许写顶层
`module`**：`.swcrc` 会 deepMerge 覆盖这份自动配置，漏删的后果是 `type: module` 包里产出 CJS、
启动即 `exports is not defined`（`alias-table.drift.spec.ts` 机械守这条）。

## 构建输入（`filenames`）

三份 `infra/nest/*.json` 的 `compilerOptions.builder.options.filenames` 固定为 4 条：

```json
["apps/api/src", "apps/cli/src", "apps/worker/src", "libs"]
```

`apps/api/src` 放在首位（约定：dev 的主入口写在最前）。**别再用「Nest 的 watch 只递归盯
`filenames[0]`」解释这条** —— 2026-11-30 的 P2 实测（ADR 0033 Decision 6）推翻了这个假设：
Nest CLI 12 的 watch 覆盖**全部四条** filenames，`libs` 下新增 / 修改 / 删除文件都会触发
重编译与自动重启。`libs` 是目录递归
（`@swc/cli` 会遍历子目录），`libs/**/*.spec.ts` 由 tsconfig 的 `exclude` 挡掉；`nest build api`
再用 `exclude` 挡掉 `apps/cli/**`（纯工具、不进镜像），cli 只在 `openapi:export` 里单独构建。
三份 nest 配置的 `projects` 只有 api / cli / worker 三个 application 块 —— 每个 lib 的
`tsconfig.lib.json` 与 library project 块已删除（没有 `nest build <lib>` 的调用点）。

三份 `infra/swc/*.swcrc` 只负责语法转换与压缩（`jsc.parser` / `jsc.transform` / `minify`）；
**产物格式（ESM）不归它们管** —— `type: module` 与 tsconfig 的 `module` 一起触发 Nest CLI 注入
`module: { type: 'es6', resolveFully: true }`（见「路径映射」最后一段），`.swcrc` 里写 `module`
只会把它覆盖回 CJS。构建末尾的 `verify-build-assets.ts` 会断言 package type、相对 specifier
扩展名与入口 ESM 语法；这三条红都说明配置漂移，先对齐配置再排查运行期。

## 性能对比

| 编译方式         | 首次启动 | 热更新 | 适用场景   |
| ---------------- | -------- | ------ | ---------- |
| ts-node (原配置) | 30-60s   | 5-10s  | 兼容性最好 |
| SWC              | 5-10s    | 1-2s   | **推荐**   |

## 故障排查

### 1. 静态资源未复制

先跑 `pnpm build`（末尾的 `verify-build-assets.ts` 会列出缺失清单）。检查 `assets` 的
`include` 是否相对 `sourceRoot`、`outDir` 是否为产物根（`dist` / `dist-stage`）：

```json
{
  "include": "i18n/**/*",
  "outDir": "dist",
  "watchAssets": true
}
```

若产物里出现 `apps/server/apps/api/src/...` 这样的嵌套目录，说明 strip root（effective
rootDir）又跑回仓库根了 —— 去掉 `apps/server/tsconfig.json` 里的 `rootDir` 显式声明即可恢复
推断（见上节「strip root 与 `assets[].outDir` 的关系」）。

### 2. 路径解析失败

先看 `apps/server/tsconfig.json` 的 `compilerOptions.paths`（唯一真源）里有没有这个别名，再看
`pnpm build` 末尾的 `verify-build-assets.ts` 是否报「产物仍含未改写的编译期别名导入」。**不要去
`.swcrc` 里补 `jsc.paths`** —— 那张表已删除，补回去只会制造第二真源。

### 3. 装饰器元数据丢失

确保 SWC 配置包含：

```json
{
  "jsc": {
    "transform": {
      "legacyDecorator": true,
      "decoratorMetadata": true
    }
  }
}
```

### 4. `exports is not defined` / `ERR_MODULE_NOT_FOUND`（ESM 产物）

`apps/server` 是 `"type": "module"`，dist 里的 `.js` 必须由 Node 当 ESM 加载：

- 启动报 `exports is not defined` / `module is not defined`：产物被编成了 CJS。先查三份 `.swcrc`
  是否又出现顶层 `module` 键（deepMerge 覆盖 Nest CLI 的 es6 配置），再查 tsconfig 的 `module`
  是否被改回低于 ES2015；
- 报 `Cannot find module '…/x'` 且 specifier 无扩展名：Nest CLI 的 `resolveFully` 没生效 —— 同
  上面的配置检查；构建末尾的 `verify-build-assets.ts` 本应在此前就红；
- 报 `package.json` 的 `type` 不是 `module`：不要改 node 参数绕过，按本节恢复配置真源。

## 命令速查

```bash
# 开发模式（SWC）
pnpm dev

# 构建预发布
pnpm build:stage

# 构建生产
pnpm build
```
