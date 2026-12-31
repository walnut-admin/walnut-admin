# @walnut/vite-config

## 0.4.6

## 0.4.5

## 0.4.4

## 0.4.3

### 性能

- [`0aaa87e`](https://github.com/walnut-admin/walnut-admin/commit/0aaa87e03cb0a693d5664cb46635e11ef1b8a8f9) by @Zhaocl1997 **admin** 启用 chunkImportMap 与 inlineChunks 优化首屏与回访加载
- [`e1f2807`](https://github.com/walnut-admin/walnut-admin/commit/e1f28070e6fd89beef1eb89119f14ede398d9fcc) by @Zhaocl1997 **tooling** 为 Iconify 虚拟模块插件增加 hook filter

## 0.4.2

## 0.4.1

### 新功能

- [`c675f67`](https://github.com/walnut-admin/walnut-admin/commit/c675f67c6e97d5b3d7ef809d4494f8a6387f5138) by @Zhaocl1997 **tooling** add docs-home gate and Sentry-free build configuration

## 0.4.0

## 0.3.2

## 0.3.1

## 0.3.0

## 0.2.8

## 0.2.7

## 0.2.6

## 0.2.5

### 修复

- [`4b7553a`](https://github.com/walnut-admin/walnut-admin/commit/4b7553a4fa1bafbf839fd2ed52b82128e04065bb) by @Zhaocl1997 **pnpm** 升级 pnpm 至 12.26.0 修复 CVE-2026-145650

## 0.2.0

### 新功能

- [`7e8f438`](https://github.com/walnut-admin/walnut-admin/commit/7e8f438fffb5a344ad4bb7c95b199af2e953dfbb) by @Zhaocl1997 **tooling** 抽出 admin 构建配置层为共享包 @walnut/vite-config
- [`350fdf1`](https://github.com/walnut-admin/walnut-admin/commit/350fdf1b1dcb30c5256d6d496071040677f9b285) by @Zhaocl1997 **tooling** vite-config legacy 现代产物目标调新（modernTargets）
- [`0ed610a`](https://github.com/walnut-admin/walnut-admin/commit/0ed610aba261e5910f2180ab7154b33e2bf814c7) by @Zhaocl1997 **docs** C03——markdown 纳入 oxfmt 格式化面（225 文件，HTML 终审零正文变化）

### 修复

- [`0e2362b`](https://github.com/walnut-admin/walnut-admin/commit/0e2362bd6578fda66f6db59f2d9263aafff9c982) by @Zhaocl1997 **admin** 死枚举清理与 dts 注释收口；utils-core 补 drift 测试
- [`e189fe1`](https://github.com/walnut-admin/walnut-admin/commit/e189fe1445d72b4e6b8831431d4c294849c740d6) by @Zhaocl1997 **admin** vite-plugin-checker 1.1.0 + publicHoist bridge + vueTsc 单 checker
- [`276254a`](https://github.com/walnut-admin/walnut-admin/commit/276254a70a71e0153866a9ac7620b36c688a3f53) by @Zhaocl1997 **admin** vite.config 对齐原生 loader 兼容形态，iconfont SVG 清脏属性
- [`4504406`](https://github.com/walnut-admin/walnut-admin/commit/45044065974fe13195df8ba2c731985142204732) by @Zhaocl1997 **tooling** 消掉两处 type-aware 真实缺陷（诊断消息链与异步 forEach 陷阱）
- [`97246b0`](https://github.com/walnut-admin/walnut-admin/commit/97246b0809b0c26e562fd5fd580f8151d491956f) by @Zhaocl1997 **tooling** 压缩插件 threshold 1024——1KB 以下产物不再预压缩
- [`334378b`](https://github.com/walnut-admin/walnut-admin/commit/334378b479d5f482e6b0d291ab375f2d96304f60) by @Zhaocl1997 **tooling** dev 缺省 outDir 空串导致 Vite 8 关闭整个 src 的 HMR——缺省改 dist
- [`a2db455`](https://github.com/walnut-admin/walnut-admin/commit/a2db455f295e25c77a3fadfdf0642e311a48943d) by @Zhaocl1997 **tooling** vite-config 单测对上游损坏 ESM dist 的隔离——stub + iconify/tools 回退 5.0.11
- [`9ef62b2`](https://github.com/walnut-admin/walnut-admin/commit/9ef62b24dd60853fd91b2478892a27dbdcc497ee) by @Zhaocl1997 **tooling** ESM stub 的参数属性撞 erasableSyntaxOnly——改显式字段

### 重构

- [`75f0703`](https://github.com/walnut-admin/walnut-admin/commit/75f0703e73f309ed79faa2b4513ff92f22aacd89) by @Zhaocl1997 **tooling** 全仓启用 noUncheckedIndexedAccess 并清零（三刀约 990 处）

### 基建（CI / 构建 / 部署）

- [`82c39f2`](https://github.com/walnut-admin/walnut-admin/commit/82c39f21c7fd89edeb2539734657e2839d9ba9fd) by @Zhaocl1997 **pnpm** 全仓 tsconfig 移除 baseUrl，admin paths 改相对写法（TS7/tsrs/type-aware 前置）
- [`396320b`](https://github.com/walnut-admin/walnut-admin/commit/396320b42e12214f7e5bf9b8652e7c9f8f64c97d) by @Zhaocl1997 **tooling** oxfmt 正式接入，ESLint 拆除 stylistic，format:check 进门禁三表
- [`6086088`](https://github.com/walnut-admin/walnut-admin/commit/60860886f37d45c7997e076de794973eaa162319) by @Zhaocl1997 **pnpm** tsrs 影子接线（types:check:tsrs report-only），server tsBuildInfo 分离
- [`6e0e68d`](https://github.com/walnut-admin/walnut-admin/commit/6e0e68db007611fdc41a46f6be2687d884bc2857) by @Zhaocl1997 **pnpm** tsrs 整批转正——types:check 主脚本切换，影子面退役
- [`25cd245`](https://github.com/walnut-admin/walnut-admin/commit/25cd245cb7b041c44683bb714affe69ab5c5fca6) by @Zhaocl1997 **admin** vue-tsc 3.3.14（修 JSONEditor handler 类型+dts 缩减竞态），oxlint 进 prepush
- [`e5d145a`](https://github.com/walnut-admin/walnut-admin/commit/e5d145a17525c7792174944755205dfb8cc57c0d) by @Zhaocl1997 **server** 清理依赖与兼容再导出层（raw-body/tencentcloud/6 处兼容层）
