# `@walnut/ui-plugin`（plugin 层）

> Walnut Admin 的 UI **插件层**：以三方库为能力核心的封装，**源码直消费**。
> 本包是 [UI 目录组](../README.md) 的 plugin 层成员；六层模型、准入判据与依赖方向矩阵以
> 组容器 README 为真源，本文件只写 plugin 层自己的事实。
> 依赖方向单向：`admin → ui-plugin → { @walnut/ui, @walnut/ui-composite, @walnut/hoc, 平台包 }`；
> 矩阵允许 `ui-plugin → ui-motion`（见组容器 README §4），但本包当前未使用该边。
> 本包不依赖任何 app，也不反向依赖 admin 的目录层。

|               |                                                                                                                                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/ui/plugin`                                                                                                                                                                                                        |
| 平台 / 运行时 | `platform: web` · `type: ui` · `runtime: dom` + `vue`（`package.json` 的 `walnut` 块）                                                                                                                                                   |
| 消费方式      | 纯源码直消费（JIT）：`exports` 直接指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`）                                                                                                                                          |
| 依赖          | 运行期 `@walnut/ui` / `@walnut/ui-composite` / `@walnut/client` / `@walnut/contract` / `@walnut/hoc` / `@walnut/utils` / `@vueuse/core` / `easy-fns-ts` / `lodash-es` / `nanoid`；peer `vue` + `naive-ui` + 每个插件的能力库（optional） |

## 它是什么

`src/components/<Name>/` 下**多数组件三件**（`index.ts` 导出 + `index.vue` 实现 + `types.ts` 类型）；
无自有 props 类型时可省 `types.ts`，子组件放同目录或 `src/`。形态与它在 admin 的原位置逐字一致
（迁移是整目录平移，不是文件重组；Password 额外带 `utils.ts`，CodeMirror 带 `language.ts` /
`phrases.ts`，Tinymce 带 `resource.ts`，JSONEditor 带 `json-editor-dark.css`，OSSUpload 带
`ali-client.ts`）：

| 组件             | 形态                                                                                  | 关键依赖                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CodeMirror       | `vue-codemirror` 编辑器 + 撤销/重做/搜索工具条；文案 / 语言 / 主题走三个座位          | `vue-codemirror` / `codemirror` / `@codemirror/{autocomplete,commands,lang-javascript,search,theme-one-dark,view}`（optional peer）· `@walnut/contract` · `@walnut/hoc` · `@walnut/ui` · `easy-fns-ts` · `naive-ui` |
| CodeMirrorMerge  | `@codemirror/merge` 双栏 JSON diff；暗色主题走 `useUiDarkMode()` 座位                 | `codemirror` / `@codemirror/{lang-json,merge,state,theme-one-dark}`（optional peer）· `@walnut/hoc` · `@walnut/ui`                                                                                                  |
| Cropper          | `cropperjs` 2 的原生自定义元素裁剪器；文案走 `useUiT()` 座位                          | `cropperjs`（optional peer）· `@walnut/client` · `@walnut/hoc` · `@walnut/ui` · `@walnut/ui-composite` · `@walnut/utils` · `@vueuse/core` · `nanoid` · `naive-ui`                                                   |
| ECharts          | `echarts/core` 按需注册的图表容器；暗色 / 语言 / reducedMotion 走三个座位             | `echarts`（optional peer）· `@walnut/hoc` · `@walnut/ui` · `@vueuse/core` · `easy-fns-ts` · `lodash-es`                                                                                                             |
| JSONEditor       | `json-editor-vue` 树形 JSON 编辑；暗色走 `useUiDarkMode()` 座位，暗色 CSS 随包分发    | `json-editor-vue`（optional peer）· `@walnut/hoc` · `@walnut/ui` · `@walnut/ui-composite` · `@vueuse/core`                                                                                                          |
| LocationPicker   | 百度地图 WebGL 选点；`ak` / `akProvider` / `defaultCenter` 由宿主 props 注入          | `@walnut/ui` · `@walnut/ui-composite` · `@walnut/utils` · `@vueuse/core` · `naive-ui`                                                                                                                               |
| Mindmap          | `mind-elixir` 思维导图容器；暗色主题走 `useUiDarkMode()` 座位                         | `mind-elixir`（optional peer）· `@walnut/hoc` · `@walnut/ui` · `easy-fns-ts`                                                                                                                                        |
| OSSUpload        | `ali-oss` 上传（单传 / 分片）；STS 走 `stsProvider` prop，`AliOSSClient` 子路径导出   | `ali-oss`（optional peer）· `@walnut/client` · `@walnut/hoc` · `@walnut/ui` · `@walnut/utils` · `easy-fns-ts` · `lodash-es` · `naive-ui`                                                                            |
| Password         | `n-input` + `n-progress` 口令强度提示；CapsLock 提示复用 composite 件                 | `@zxcvbn-ts/core`（optional peer）· `@walnut/contract` · `@walnut/ui` · `@walnut/ui-composite` · `@vueuse/core` · `naive-ui`                                                                                        |
| PhoneNumberInput | `n-grid` + `n-input` 电话号码输入；国家码选择复用 composite 的 `CountryCallingSelect` | `libphonenumber-js`（optional peer）· `@walnut/ui` · `@walnut/ui-composite` · `naive-ui`                                                                                                                            |
| SignPad          | `signature_pad` 画板 + 水印 + 画笔/颜色/撤销/下载工具条                               | `signature_pad` / `html-to-image`（optional peer）· `@walnut/client` · `@walnut/hoc` · `@walnut/ui` · `@walnut/utils` · `easy-fns-ts` · `naive-ui`                                                                  |
| Tinymce          | `@tinymce/tinymce-vue` 富文本；皮肤 / 语言走座位，脚本地址走 `scriptSrc` prop         | `@tinymce/tinymce-vue`（optional peer）· `tinymce`（optional peer，仅类型；运行时是宿主 public 脚本）· `@walnut/hoc` · `@walnut/ui` · `easy-fns-ts` · `naive-ui`                                                    |

表内按源码 import 逐组件校对（`vue` 是所有组件的隐式 peer，未逐行列出）；`codemirror` 在 CodeMirror 行是
`vue-codemirror` 的运行期 peer，宿主装 `vue-codemirror` 时一并安装。

`PhoneNumberInput` 的内嵌子件 `CountryCallingSelect` 已在 B3 批解耦（geo store → `defaultCountry`
prop）并迁入 `@walnut/ui-composite`，因此本包现在直接消费 composite 的组件入口；默认国家码由
宿主经 `defaultCountry` 注入（admin 的三个 auth / otp schema 传 geo store 的
`getCountryCode`），包内不读宿主 store。

`ECharts` 额外暴露 `./components/ECharts/on-demand` 子路径（同目录 `on-demand.ts`）：消费方需要
`echarts.graphic` 一类按需注册后的实例时直接从该子路径取（admin 的 `useChartCard` 就这么用），
它与组件内部共用同一份注册。该文件在 import 时有 `echarts.use([...])` 的副作用，因此本包的
`sideEffects` 从 `false` 改成白名单：ECharts 批先列 `["**/on-demand.ts"]`，B5 的 JSONEditor
暗色 CSS 迁入后扩为 `["**/on-demand.ts", "**/*.css"]`（见组容器 README §5）—— 否则支持
`sideEffects` 的打包器（webpack 等）会把这份注册树或主题变量摇掉。

**Tinymce 的宿主 public 契约**：`tinymce` 脚本**不打包**，运行时由 `@tinymce/tinymce-vue` 按
`scriptSrc` 注入 `<script>`。宿主必须自备 public 资产（admin 为 `apps/admin/public/vendor/tinymce`，
含 skins / plugins / langs / icons，体积与文件数以该目录为判据），组件默认 `scriptSrc` 是站点根相对
路径 `/vendor/tinymce/tinymce.min.js`；第二个消费方把资产放在别处时用 `scriptSrc` 覆盖。
`tinymce` 在 `peerDependencies` 里只为 `RawEditorOptions` 的类型（devDep 装同一版本），
不是运行期 import。

**CodeMirror 的语言词条契约**：`phrasesLoader` prop 未传时，组件在调用点回落到内置
`defaultPhrasesLoader`（`resolvePhrasesLoader()` 的 `props.phrasesLoader ?? defaultPhrasesLoader`）
—— 默认实现仅中文（`zh_CN`）用 `import.meta.glob('/vendor/codeMirror/langs/zh-CN.js')` 尝试取词条，
其它语言返回 `undefined`，组件以 `{}` 兜底（CodeMirror 英文默认文案）。**注意**：`import.meta.glob`
是 Vite 的构建期宏，绝对路径相对**宿主项目根**、`public/` 资产不参与匹配 —— admin 的语言文件在
`apps/admin/public/vendor/codeMirror/langs/zh-CN.js`，内置实现实际命中 0 个模块，迁移前后都显示英文。
宿主要中文词条时用 `phrasesLoader` prop 提供加载器（参数是当前语言码，例如自己 fetch public 文件），
不要指望内置实现能读到 public。

**已知边界（默认 phrasesLoader 无单测兜底）**：函数型 prop 不能交给 `withDefaults`（Vue 对
`type === Function` 的 prop 不调用默认工厂，会把工厂本身当成 prop 值），因此默认实现由调用点
`??` 回落。本包没有包级 test runner（见 architecture-todo 的「四包包级 test runner 已决定暂不补」），
这条默认路径没有单测；回归时按「默认参数下 `phrases` 解析为对象（或 `{}`），不能是函数」在
admin 页面冒烟 / 运行时断言验证。

**Cropper 的消费者编译契约**：组件模板用的是 cropperjs 2 的**原生自定义元素**
（`<cropper-canvas>` / `<cropper-image>` / `<cropper-selection>` …）。Vue 模板编译器必须把它们
当自定义元素，否则会按组件解析、运行时静默不渲染。`isCustomElement` 属于**消费者**的构建配置，
不能随包分发：admin 在 `apps/admin/vite.config.ts` 里加了 `tag.startsWith('cropper-')`，
**第二个消费方必须复制这条规则**。组件文档只承诺元素名以 `cropper-` 开头。
`nanoid` 是运行期依赖（组件内生成 id），因此进 `dependencies` 而不是 optional peer。

**JSONEditor 的暗色 CSS 随包**：`.jse-theme-dark` 的主题变量从 admin 的 public
（`/assets/css/json-editor-dark.css` + `useLinkTag`）迁入包内 `JSONEditor/json-editor-dark.css`，
由 `index.vue` 直接 import。规则只作用于 `.jse-theme-dark`，亮色下无副作用；因此 plugin 的
`sideEffects` 白名单必须包含 `**/*.css`（见组容器 README §5），否则支持 `sideEffects` 的打包器
会把主题变量树摇掉。文案走 `useUiT()`（`app.base.checkOrEdit`，英文 fallback `Check/Edit`），
暗色走 `useUiDarkMode()`，`WButton` / `WModal` 分别显式 import 自 base / composite。

**LocationPicker 的宿主注入（`ak` / `akProvider` 二选一）**：百度地图脚本（`window.BMapGL`）由组件
在首次打开时按 AK 动态加载，没有 npm peer。AK 有两种注入方式：`ak`（同步值）或
`akProvider: () => Promise<string>`（异步；组件在加载脚本前 `await`，用于 AK 必须先请求宿主接口的
场景 —— admin demo 传 `async () => { await initBaiduKey(); return getBaiduAK }`，消除「点击早于
网络返回、用空 AK 拼脚本 URL」的竞态）。两者都缺（或解析结果为空串）时 `onOpen` 抛清晰错误，
由 `withErrorBoundary` 接住。`defaultCenter`（`{ lng, lat }`，admin 从 `app-geo-ip` store 取）
也是 prop；包内不 import 宿主 store。
`window.BMapGL` / `__onBMapLoaded` / `BMAP_ANCHOR_TOP_LEFT` 的全局声明随组件住在
`LocationPicker/types.ts`（原在 admin 的 `types/window.d.ts`）。脚本加载 / 初始化失败仍由
`withErrorBoundary` 接住，与迁移前一致。`comp.location.title` 在库语言包里没有条目（迁移前
`$t` 也原样显示 key），因此 `useUiT()` 不额外传 fallback，保持迁移前的渲染结果。

**OSSUpload 的入口契约（ADR 0037 的 ali-oss 例外）**：`index.ts` 只做组件懒加载，**入口不调宿主
API**（迁移前是先 `AliOSSClient.instance.getConfig()` 再 import）。STS 凭证由宿主经
`stsProvider` prop 注入，形状与 admin 的 `getAliSTSTokenAPI` 返回一致：
`() => Promise<{ accessKeyId, accessKeySecret, stsToken, region, bucket }>`；组件在 `onMounted`
里 `setStsProvider()` 并立即 `await getConfig()` 取 token（挂载即取，不是首次上传才请求）。`AliOSSClient` 通过
`@walnut/ui-plugin/components/OSSUpload/ali-client` 子路径单独导出（admin 的 `AvatarUpload`
用它 `getClient()`，在消费点先 `setStsProvider(getAliSTSTokenAPI)`）。错误提示不再由 client
弹 toast：`upload` / `multiUpload` 收可选的 `onError` 回调，组件传 `useUiMessage()` 座位的
`error`；文案走 `useUiT()`（`comp.alioss.*`，带英文 fallback）。

## optional peer 契约（本层最关键的形态）

三方能力库**不进 `dependencies`**，而是同时出现在三处：

1. **`peerDependencies` + `peerDependenciesMeta.<name>.optional: true`** —— 声明「组件需要它，
   但只有用到该组件时才必须装」；
2. **`devDependencies` 装同一版本（`catalog:`）** —— 只为包内 `vue-tsc` / ESLint 提供类型，
   不构成运行期依赖；
3. **宿主自己装**（admin 的 `package.json` 已装它用到的全部能力库；以该 manifest 为判据，
   本节不抄清单）。

**消费方契约**：用哪个插件组件，就必须装它对应的 optional peer。没装时该组件的 import 链
在构建期解析失败（这是**有意的失败面**：不让宿主在不知情的情况下把三方能力带进 bundle）。
`naive-ui` 与 `vue` 不是 optional —— 本层所有组件都依赖它们，和 base / composite 同口径。

## 准入判据（组级 §3 的落点）

import 了**轻三方能力库**（zxcvbn / signature_pad / html-to-image / libphonenumber 类）→ plugin，
能力库走 **optional peer**。import 了**重三方**（cropperjs / echarts / codemirror / tinymce /
mind-elixir / json-editor-vue 一类）→ 同样进本包（ADR 0037 Decision 3 取代 ADR 0034 的
「重三方留 admin」），三方库同样走 optional peer；宿主 public 资产（tinymce 脚本 / CodeMirror
语言包）与消费者编译配置（cropperjs 的 `isCustomElement`）留在消费方，契约见上文。
**`virtual:*` 等宿主构建期虚拟模块仍留 admin**。

**业务子件必须通过 slot / props 注入**：本层组件不得内嵌读 store / api / locales 的 admin 组件。
允许内嵌**已在下层包内、且不读宿主状态**的组件（`PhoneNumberInput` → composite 的
`CountryCallingSelect`）；宿主状态（geo store 的国家码）走 props。

层内禁止面（由 `pnpm walnut lint:ui-layers` + 包边界共同守）：

- 禁止 `@/store` / `@/router` / `@/api` / `@/locales` / `vue-i18n` / 模板 `$t`；
- 禁止反向依赖 admin；允许依赖 base / composite / motion / hoc（矩阵见组容器 README §4）；
- 禁止 `@walnut/ui/src/...` 深路径，一律走 exports 子路径；
- 源码里的每个裸包说明符都必须在 `dependencies` / `devDependencies` / `peerDependencies`
  之一声明（`lint:ui-layers` 的 `undeclared-dependency` 规则；optional peer 也在这三处之内）；
- 每个非必选 peer 必须**三处齐备**：`peerDependencies` + `peerDependenciesMeta.<name>.optional`
  - `devDependencies`（peer / dev 两处版本同为 `catalog:`）。`vue` / `naive-ui` 两个必选 peer
    不参与核对；缺任一处由 `lint:ui-layers` 的 `optional-peer-manifest` 规则报出。

## 导出面

只有一条子路径通配，**没有桶入口**（与 base / composite / motion 同口径）：

| 入口  | 指向       | 说明                                                                       |
| ----- | ---------- | -------------------------------------------------------------------------- |
| `./*` | `src/*.ts` | 逐文件子路径；组件入口必须写成 `@walnut/ui-plugin/components/<Name>/index` |

`./*` 通配**不补 `/index`**：说明符要带 `/index` 后缀，例如
`import WPassword from '@walnut/ui-plugin/components/Password/index'`。包内相对 import 不受 exports 约束。

## i18n

本层**不 import `vue-i18n`**，模板也禁止 `$t`。Password 的 CapsLock 文案走 base 包
`@walnut/ui/i18n` 的 `useUiT()` 座位（key `comp.password.capslock`），由宿主在
`apps/admin/src/App/src/bootstrap.ts` 的 `ui-i18n-seat` 步骤 provide；CapsLockTooltip 本身只收
`tooltipText` prop。PhoneNumberInput 的占位文案走同一座位（key
`comp.phoneNumberInput.placeholder`，带英文 fallback）。SignPad 没有用户可见文案。

## 纯净度约束

- **能力库只走 optional peer**：轻三方（`@zxcvbn-ts/core` / `signature_pad` / `html-to-image` /
  `libphonenumber-js`）与重三方（`ali-oss` / `json-editor-vue` 等）都不在 `dependencies`，
  也不在别的层的包里。
- **平台包与轻工具才是 `dependencies`**：`@walnut/*` 与 `@vueuse/core` / `easy-fns-ts`。
- **`@/` 别名禁入包**：包内只用相对导入，admin 侧只能走上面的 exports 说明符。
- **不产 dist、不进后端**：`platform-web` turbo tag 让 `backend` 结构上不可能依赖本包。

## admin 侧的三处发现机制

与 base / composite 相同，三处必须同时成立（漏一处的症状是**构建全绿、页面静默不渲染**）：

1. **vite resolver**：`apps/admin/vite.config.ts` 的 `UI_PACKAGE_COMPONENTS` 按 `W<组件名>`
   找到本包入口（模板标签用）；
2. **`components.d.ts`**：`apps/admin/types/generated/components.d.ts` 的条目来源同步改写；
3. **componentMap / 显式 import**：Password 与 PhoneNumberInput 走 Form 的 componentMap；
   SignPad 只走模板标签；类型消费方（Form 的 `types.ts`、demo 页）改成本包的 exports 说明符。

## 迁移史

- 2026-12-02 P4：建包；从 admin 迁入 Password（`Extra/`）与 SignPad（`Vendor/`），实现逐字未改，
  只补显式 import（naive 组件、`@walnut/ui-composite` 的 CapsLockTooltip、`@walnut/ui` 的 Icon）
  并把三方能力库改为 optional peer。PhoneNumberInput 因 `CountryCallingSelect` 的 `@/store`
  依赖阻断，留 admin（见上文）。
- 2026-12-03 B3：从 admin 迁入 PhoneNumberInput。`libphonenumber-js` 按 optional peer 三处登记；
  `$t` 改 `useUiT()` 带英文 fallback；内嵌的 `<WCountryCallingSelect>` 改为显式 import
  `@walnut/ui-composite/components/CountryCallingSelect/index`；naive 的 grid / input 改显式 import。
- 2026-12-03 B4：Vendor 第一批开始。`Mindmap` 从 admin 的 `Vendor/` 迁入，`mind-elixir` 按
  optional peer 三处登记；`isDark` 改走 `@walnut/ui/theme` 的 `useUiDarkMode()` 座位。
  `CodeMirrorMerge` 随迁入，`codemirror` / `@codemirror/{merge,lang-json,state,theme-one-dark}`
  按 optional peer 三处登记，暗色同样走主题座位。
  `ECharts` 随迁入，`echarts` 按 optional peer 三处登记，暗色 / 语言 / reducedMotion 分别走
  theme / locale / accessibility 三个座位；`on-demand` 子路径保留，`lodash-es` 进 `dependencies`。
  `Tinymce` 随迁入，`@tinymce/tinymce-vue` 与 `tinymce`（类型）按 optional peer 登记；皮肤 /
  语言改走 theme / locale 座位，硬编码的脚本地址改为 `scriptSrc` prop（默认值不变）。
  `Cropper` 随迁入，`cropperjs` 按 optional peer 登记、`nanoid` 进 `dependencies`；`@/locales`
  改走 `useUiT()` 座位，`n-space` 与 base / composite 子件改显式 import。
  `CodeMirror` 随迁入，`vue-codemirror` / `codemirror` / 6 个 `@codemirror/*` 按 optional peer
  登记；`$t` / locale / isDark 改走 `useUiT` / `useUiLocale` / `useUiDarkMode` 座位，public
  语言文件加载改为 `phrasesLoader` prop（默认实现保持原 `/vendor/codeMirror` 路径）。
- 2026-12-03 B5：Vendor 第二批收尾。`JSONEditor` 从 admin 的 `Vendor/` 迁入，`json-editor-vue`
  按 optional peer 三处登记；暗色 CSS 从宿主 public 迁入包内（`json-editor-dark.css`），
  `isDark` / `$t` 改走 `useUiDarkMode` / `useUiT` 座位，`WButton` / `WModal` 显式 import。
  `LocationPicker` 随迁入（无 npm peer）：`ak`（或异步 `akProvider`）与 `defaultCenter` 改 props，
  宿主 store 读取移到 admin demo，百度地图全局类型随组件迁入 `types.ts`。`OSSUpload` 随迁入，`ali-oss` 按 optional
  peer 三处登记；**入口副作用反模式修复**——入口不再 `getConfig()`，STS 改 `stsProvider` prop、
  组件 `onMounted` 立即取 token，`AliOSSClient` 单独导出到
  `@walnut/ui-plugin/components/OSSUpload/ali-client`（admin 的 `AvatarUpload` 改走该子路径）。
  admin 的 `components/Vendor/` 目录至此清空。

## 相关

- [UI 目录组（组级规则真源）](../README.md)
- [base 子包](../base/README.md)（`@walnut/ui`）
- [composite 子包](../composite/README.md)（`@walnut/ui-composite`）
- [motion 子包](../motion/README.md)（`@walnut/ui-motion`）
- [ADR 0034：`@walnut/ui` 分批重建](../../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md)
- [UI 层级架构计划](../../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)
