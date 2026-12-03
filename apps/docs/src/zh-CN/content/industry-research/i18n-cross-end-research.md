# i18n 跨端拆包调研（2026-12）

> **状态：调研 · 2026-12-03 定版（as-of 快照，不随代码维护；2026-12-03 追记定案）。决策上下文——所有者已拍板「拆包方向」
> （重开 ADR 0017 追记的「维持不建」红线），本篇负责把大方案讲清楚；引擎形态推荐案待评审，
> 不是已定案。**
>
> **定位**：industry-research 栏目的专项调研——给「i18n 跨端拆包」提供现状链路、外部模式与方案对比。
> 实施接线（批次、验收、勾选）归 [plans/mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md) 的
> 共享层适配批（P2）；架构侧现状见同目录
> [package-extraction-research.md](package-extraction-research.md)（共享层形态与 platform-any 纯度判据的
> 真源，本篇不重复）。
>
> **读者**：评审与执行「i18n 跨端拆包」的仓库所有者与 agent。
>
> **证据口径**：所有事实与链接均为 **2026-12-03 检索口径**，npm 元数据同日查询；严格区分「官方文档 /
> 官方仓库」与「社区文章 / 个人博客」——前者标注官方来源，后者能核到原文的给链接。版本号与包名
> 引用前请按链接重核；本篇是决策输入，不是长期事实库。
>
> **姊妹篇**：同目录 [mobile-miniapp-selection-research.md](mobile-miniapp-selection-research.md)
> （新端选型事实基线）与 [plans/mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md)（实施细节）——
> 本篇不重复其内容，也不替计划篇排批次。

## 0. 结论先行

**一句话：拆包方向成立，但拆的东西和 ADR 0017 当年设想的不一样——值得共享的不是 i18n 引擎，而是
「key 契约 + 拉取 / 缓存 / 版本协商 + 语言状态机」这一层引擎无关的 core。**

四条支撑结论：

1. **旧判断仍成立，但真源在别处。** 仓内「无可共享语言资产」的旧判断（ADR 0017 追记、
   package-sinking-proposal C9）针对的是「vue-i18n 运行时 + naive 映射」这层，今天依然成立；但三个
   新端共享的真源在**后端数据库**，所以真正值得共享的是引擎无关的 core，而不是某个 i18n 库的封装。
2. **vue-i18n 进微信小程序技术上可行，但集成面有真实成本。** v10+ 默认 JIT 编译，规避了小程序禁用
   `new Function` 的硬限制；代价是构建别名、禁用 unplugin 的 production runtimeOnly、放弃 `d()/n()`
   等 Intl 特性、TabBar / 导航栏标题手动同步。Taro 官方**没有**任何 Vue3 i18n 方案（npm 上无
   `@tarojs/plugin-i18n`，taro-docs 仓库无 i18n 指南页，均已实测核实）。
3. **推荐目标形态（待评审）**：新建 `@walnut/i18n-core`（`packages/platform-any/`，`kind-lib`）放
   key 类型契约 + fetch / cache / `t()` 状态机；三端各自 adapter——admin 与 mobile-app 继续用
   vue-i18n（纯 app 细节），miniapp 默认消费 core 的轻量 reactive `t()`，vue-i18n-JIT 作为可选升级。
   服务端在现有 `GET /system/locale/message/:locale` 上补版本协商（manifest 或 ETag），客户端全量
   拉取 + 本地持久化 + en_US 兜底，天然获得「文案热更新、不发版改文案」能力。
4. **重开 ADR 0017 必须留痕。** 追记原文是「`@walnut/i18n` 未建，且维持不建」（2026-12-01），本次
   决策与其直接冲突，必须补新的 ADR 追记 / 新 ADR 说明 reopened 理由与新形态，否则 turbo tag 门禁
   与文档对账（`check-doc-refs`、`ALLOWED_MISSING_PACKAGES`）会对不上。

## 1. 决策上下文与仓内现状链路

### 1.1 已拍板与待评审的分界

- **已拍板（决策方向）**：两个新端（`apps/mobile-app` / `apps/miniapp`）肯定要国际化；i18n 能拆就拆，
  不满足于 admin 单端现状；技术选型以现代化、成熟、可维护为准。这条方向允许重开 ADR 0017 追记的
  「维持不建」红线。
- **待评审（未定案）**：拆出来的包长什么样（引擎形态、命名、放哪层）、miniapp 是否最终上
  vue-i18n-JIT、版本协商做到哪一档、key 是否按端分命名空间——逐条列在 §7，需所有者拍板；§5 的目标
  架构整体是推荐草案，不是定案。
- **本篇边界**：讲清现状链路、外部模式与方案对比，给出推荐草案；实施接线（批次、验收、回退）归
  plans/mobile-miniapp-plan.md 的共享层适配批。

### 1.2 现状链路（仓内实测）

```text
【真源】PG 数据库 sys_locale（seed: apps/server/db/seed/sys_locale.json，约 626 KB）
   key 行模型：一行一个 key（如 menu.title），每语言一列（langId=uuid → 译文）
        │
        ▼  CRUD（admin 语言管理页 views/system/locale、views/system/lang）
【服务端】apps/server/apps/api/src/modules/system/locale/locale.controller.ts
   GET /system/locale/message/:locale?cache=1|0        ← 前端语言包唯一出口
     · 守卫：LockFree/SignFree/JwtFree/CapFree/DeviceFree 全免 + IP 黑名单强制
       （匿名语言包，2026-11 批次 8/B3 注释明确「不上 IpFree」）
     · 未知 locale → 服务端回落 en_US（libs/system/src/locale/locale.service.ts:156-162）
   实现链：locale.service → shared/locale.shared.service.ts
     · Redis 缓存键 SYS_LOCALE_MESSAGES:<LANG>（WalnutAdminConstAppCacheType.SYSTEM）
     · CRUD 提交后 triggerCacheRefresh()（runAfterCommit + fireAndForget，全语言重建）
     · 另有 cron 全量重建 extractLocaleMessagesIntoCacheForCronJob()
     · lang 代号变更 invalidateLocaleMessagesCache()（P2-17）
   注：无版本号 / ETag / 时间戳——响应就是纯 { key: 译文 } map，客户端无法判断「变没变」
        │
        ▼  HTTP
【admin 前端】（vue-i18n 11.4.24，catalog: pnpm-workspace.yaml:545；仅 apps/admin/package.json:101 声明）
   apps/admin/src/locales/index.ts     createI18n({ legacy:false, locale:{} as Locale, messages:{} })
                                       —— i18n 实例是叶子模块，同步「安装」，永不失败
   apps/admin/src/App/src/bootstrap.ts 启动序列（组合根，分 blocking/degraded/optional 三档）：
     'i18n'            blocking   installI18n(app)
     'ui-i18n-seat'    blocking   provide(UI_I18N_SEAT) —— t() 桥接 + te() 判存在 +
                                    别名 ui.confirm.message → app.base.confirm
     'locale-messages' degraded   loadLocaleMessages()，20s 超时；失败 → 界面显 key、提示条告警
     'ui-locale-seat'  blocking   provide(UI_LOCALE_SEAT)（zh_CN/en_US 原值给 @walnut/ui Vendor）
   apps/admin/src/locales/load.ts      loadLocaleMessages() → store.onLoadMessageCache
   apps/admin/src/store/modules/app/app-locale.ts（pinia 状态机）
     · locale 持久化 useAppStorageSync('LOCALE')（const/persistent.ts:10），
       初值 = 浏览器首选语言 → en_US 兜底
     · onLoadMessageCache(locale)：i18n 里已有 → 直接复用；否则 getI18nMsgAPI(locale, cache=1)
     · onLoadMessageNoCache(locale)：cache=0 强制重建（LocaleSelect 的「刷新」按钮）
     · setBaseI18nKeyList：筛出 'app.base.*' 前缀 key（UI 包中性 key 的宿主字典面）
   apps/admin/src/api/system/locale.ts getI18nMsgAPI → GET /system/locale/message/:locale
   apps/admin/src/components/Extra/LocaleSelect/index.vue
     · 语言选项 = 当前语言 message map 本身（key→译文作为下拉项）——「在用字典里挑 key」
     · 「新建」跳 views/system/locale 管理页；「刷新」走 cache=0
   apps/admin/src/App/src/naive/src/locale.ts   naive-ui 组件语言跟随（app 层细节）
   apps/admin/src/App/src/hooks/useAppLocale.ts 用户偏好 → locale 联动
        │
        ▼
【共享契约/包层】
   packages/platform-any/contract/src/i18n.ts   Locale 枚举（zh_CN/en_US）+ LocaleType
   packages/platform-any/contract/src/routes.ts LOCALE/LANG/LANG_LIST_PUBLIC/LOCALE_MESSAGE（52-53、129-130）
   packages/platform-web/ui/base/src/i18n.ts    UI_I18N_SEAT + useUiT()：包层禁 $t
     （lint:ui-layers 机械拦截；未 provide 时 fallback ?? key，不崩）
   注：packages/ 下没有任何 i18n 运行时包；@walnut/ui 目录下无 i18n 子包（与 ADR 追记一致）
```

### 1.3 服务端 i18n 与前端语言包是两套，无交集

服务端自己的国际化是 `apps/server/apps/api/src/i18n/{en_US,zh_CN}/{business,email,index,response}.json`
（nestjs-i18n，2 语言 × 4 文件 254 行 / 92 个叶子键，有 `i18n.generated.d.ts`），只用于服务端错误
消息（`msg` 已译好再下发），admin 不消费这 92 个键。`apps/docs/src/zh-CN/content/backend/architecture.md:33`
的目录树里 `i18n/  # 国际化（zh_CN、en_US）` 指的就是这套 JSON，与前端语言包无交集——这正是
package-sinking-proposal C9 判「双端无共同语言资产」的依据（该文档 §3.1 / §4.4，2026-11-02 评估）。

### 1.4 ADR 0017 红线原文与本次重开的正当性

红线原文（[ADR 0017](/content/adr/0017-package-reorganization)）：

- §7（2026-07-31）：原计划 `packages/platform-web/i18n/`，迁 `locales/index.ts` + `app-locale.ts` +
  naive 映射 + `useAppLocale`，DI 接口 `LocaleFetcher` / `LocaleCache`；`views/system/lang` 与
  LocaleSelect 不迁。
- 2026-12-01 追记：「`@walnut/i18n`（Step 3.2）：未建，且**维持不建** —— 语言包的运行时真源在后端
  数据库，admin 本地 `messages` 为空，没有可共享的语言资产；本文设想的 `LocaleFetcher` /
  `LocaleCache` 只是单 app 的启动接线。」
- 2026-12-02 追记（turbo 三轴）：现存 22 包清单里无 i18n 包；`platform-any` allow 矩阵 = 只能依赖
  platform-any。新包若进 `platform-web`，Taro 小程序端（无 DOM，但仍可依赖 platform-any）依赖它即
  违规——**这直接约束新包必须放 platform-any**。

**本次重开的正当性**：package-sinking-proposal C9 当初的触发条件是「3+ 前端 app」；本次新增
`apps/mobile-app` / `apps/miniapp` 后该条件已满足。C9 否定的是「旧形态 `@walnut/i18n`（vue 运行时 +
naive 映射）」，那部分判断不变——新包的价值主张换成了「多端共享的**后端字典消费链**」。因此这不是
推翻旧结论，而是按原定的触发条件重开；重开动作本身需补 ADR 追记留痕（见 §6 第 8 条）。

## 2. 关键技术事实

### 2.1 vue-i18n 版本现状

- npm dist-tags（registry.npmjs.org/vue-i18n，2026-12-03 抓取）：**latest = 11.4.25**，
  next = 12.0.0-alpha.16；旧版本带官方弃用注记「v9 and v10 no longer supported, please migrate to v11」。
  仓内在 11.4.24，紧跟 latest，健康。
- v12（alpha）核心 breaking：**移除 Legacy API**（官方迁移文档
  https://vue-i18n.intlify.dev/guide/migration/breaking11 ）。仓里 `legacy: false` +
  `__VUE_I18N_LEGACY_API__: false`（`apps/admin/vite.config.ts:346-353`），已提前符合 v12 形态。
- Vue 3.5 兼容：v9+ 即 Vue 3 专用线，Composition API 为推荐模式；Capacitor WebView 里跑的是标准
  Vue SPA，**无任何额外障碍**（社区惯例即 Ionic / Capacitor + vue-i18n）。

### 2.2 vue-i18n 进微信小程序的四个硬性条件

技术上能跑，但有四个硬性条件（这是方案选型的关键依据）：

1. **运行时禁止 `new Function` / `eval`**：微信小程序运行环境屏蔽动态字符串转代码（社区多方证实）。
   vue-i18n 传统 message compiler 正是用 `new Function` 编译消息——在小程序里会炸。
2. **v9.3+ 的 JIT 编译解决了这个问题，v10 起默认开启**（官方优化文档
   https://vue-i18n.intlify.dev/guide/advanced/optimization ）：JIT 模式把消息编译为 AST、由运行时
   解释执行，不再 `new Function`；官方明说这就是为了 CSP / 受限环境与「从后端动态取消息」场景。
   仓里 11.4.24 默认即 JIT，admin 的 vite define 里没有设 `__INTLIFY_JIT_COMPILATION__`，即吃默认
   值——小程序端沿用同一版本线即可获得同样行为。
3. **必须用完整 esm-bundler 构建**（含 compiler）：`vue-i18n.runtime.esm-bundler.js` 不含编译器，
   运行时喂字符串消息会报「The message format compilation is not supported in this build」。特别注意：
   `@intlify/unplugin-vue-i18n`（11.2.9，2026-12-01 仍在发版，官方维护）**生产构建会自动切
   runtime-only**——后端驱动模式在小程序端**不要装这个插件**（admin 现在也没装，实测无 intlify
   devDeps）。
4. **避免依赖 Intl 的特性**：`d()`（日期）/ `n()`（数字）/ `Intl.PluralRules` 复数在小程序 JS 环境
   （iOS JavaScriptCore 等）支持不完整，小程序端文案只用 `t()` 的字符串与 `{name}` 插值。另外
   TabBar / NavigationBar 文案要手动 `Taro.setNavigationBarTitle`，语言持久化要 `Taro.setStorageSync`。

### 2.3 Taro 官方没有任何 Vue3 i18n 方案

- npm registry 查询 `@tarojs/plugin-i18n` 返回 `{"error":"Not found"}`（2026-12-03 实测）；taro-docs
  仓库（github.com/NervJS/taro-docs，master 分支全树检索）**不存在任何 i18n 指南页**；`@tarojs/taro`
  latest = 4.3.3（2026-12-03 实测）。社区文章推荐的「Taro 官方 i18n 插件」并不存在于 npm，属讹传。
- 官方文档站 docs.taro.zone 当前证书异常（2026-12-03 实测 ERR_TLS_CERT_ALTNAME_INVALID），已改从
  GitHub 源仓库核实。

### 2.4 社区生态弱（最大风险面）

- 社区方案普遍是「直接用 vue-i18n + 自己处理存储 / 切换」，有踩坑帖但无成熟分发包；唯一的专用包
  `taro-vue-i18n-lite` 实测仅 3 star / 6 commits，不可作为依赖。
- 旁证：uni-app（同为 Vue3 编译到微信小程序）生态里 vue-i18n 是事实标准用法，但其已知问题也集中在
  分包 / 运行时接线——说明「能跑」和「跑得省心」之间有距离。
- 结论：**vue-i18n 进小程序是「可行的自担集成」而非「成熟的开箱即用」**。

## 3. 业界模式

### 3.1 后端驱动语言包

- **vue-i18n 官方 lazy-loading 指南**（https://vue-i18n.intlify.dev/guide/advanced/lazy ）给出的
  模式与 admin 现状几乎同构：`loadLocaleMessages` → `setLocaleMessage(locale, data)` →
  `await nextTick()` 再切 locale；官方明确说明把动态 `import()` 换成 fetch / axios 拉后端 JSON 即是
  「后端驱动」形态。admin 的 `onLoadMessageCache` 已是这套模式的带缓存变体，**方向本身就是业界标准**。
- **缓存 / 版本 / 兜底的成熟参照是 i18next 官方后端体系**：`i18next-http-backend`（`loadPath` 可带
  版本参数）+ `i18next-localstorage-backend`（`versions` 选项做缓存失效）+
  `i18next-chained-backend`（本地缓存优先、HTTP 兜底链）——官方文档
  https://www.i18next.com/how-to/cache-and-fallback 、https://www.npmjs.com/package/i18next-http-backend 。
  这验证了本仓建议的「版本号协商 + 本地持久化 + 远端兜底」是主流形态。
- **API 版本化共识**：URI / 查询参数版本 + 语义化版本纪律（minor / patch 不破坏），CDN / 边缘缓存
  语言包（https://redocly.com/blog/api-versioning-best-practices 、
  https://everytranslate.com/blog/api-integration/the-ultimate-guide-to-rest-api-design-patterns-for-translation-services ）。
- **首屏闪烁**：官方与社区口径一致——进页面前 `await loadLocaleMessages`（admin 已在 bootstrap
  'locale-messages' 步骤做，degraded 兜底显 key 也是合理降级）；小程序端无路由守卫，等价物是 app
  的 onLaunch 先读本地缓存语言包、后台静默拉新。
- **热更新 / 灰度**：服务端改库 → Redis 重建 → 客户端下次拉取即得新文案，天然「不发版改文案」；
  灰度可在下发侧按用户 / 百分比选版本，属下发服务能力，不必一期做。

### 3.2 monorepo 共享 i18n 包范式

- 共识形态（i18next 官方讨论 #1604 https://github.com/i18next/i18next/discussions/1604 ；ZET 实践
  https://medium.com/tech-at-zet/streamlining-localization-in-a-monorepo-using-i18n-js-e7c521ff69d4 ）：
  `packages/i18n` 放共享 key / 基础语言资产，各 app 在其上做 namespace 合并与自己的 locale 策略。
- **Paraglide JS 官方 monorepo 指南**（https://paraglidejs.com/monorepo ）与本仓 UI 包既有设计完全
  同向：**locale 策略留在 app；共享层只收 key / 契约，不替 app 决定语言策略**——仓里的
  `UI_I18N_SEAT` / `useUiT()`（`packages/platform-web/ui/base/src/i18n.ts`，fallback ?? key、禁 `$t`、
  lint 机械拦截）正是这条范式，已领先社区口径，**应原样保留、不动**。
- 2025–2026 现代范式补充：编译期 / 类型优先 i18n（Paraglide 把消息编译成 tree-shakeable 函数、键与
  参数全类型安全）是趋势，但其前提是「语言资产在代码仓」，与本仓「真源在数据库」相反——**只借鉴
  其类型安全思想，不引入其运行时**。

### 3.3 类型安全与工具链

- key 类型化主流做法两类：i18next 官方 `CustomTypeOptions` 模块增强 + `i18next-cli types` 生成
  `resources.d.ts`（https://www.i18next.com/overview/typescript ）；独立生成器从 JSON 产出 key 联合
  类型，如 `i18n-types-gen`（https://github.com/maemreyo/i18n-types-gen ，带版本与冲突检测）。
- 本仓已有完全对齐的纪律：生成物 check-in + CI `git diff --exit-code`（`openapi:check`），见
  package-sinking-proposal §4.5「生成物 check-in + CI diff 已是标准」。key 类型真源可直接用 seed
  `sys_locale.json`（或新增 keys 端点）生成进 contract / generated，复用同一套门禁。
- 语言包 schema 校验：`@intlify/eslint-plugin-vue-i18n`（官方，npm 可查）提供 missing-key / message
  语法校验，对「本地零语言文件」的本仓用处有限；更有用的是**下发侧**校验（服务端已有 DTO 校验）
  与 CI 对账脚本。

## 4. 候选方案对比

### 4.1 方案 A：每端各用各的 i18n 库 + 共享 key 契约

admin / mobile 用 vue-i18n，miniapp 用自写轻量 `t()`；共享层只有 key 类型 + 约定。

- **依赖面**：最轻。共享包零运行时依赖（key 类型 + 常量），不背 vue-i18n，不背存储。
- **风险面**：拉取 / 缓存 / 版本协商 / 兜底逻辑在两三种「方言」里各写一份，三端行为漂移（缓存键、
  fallback 语义、key 缺失处理不一致）；「同一 key 同一文案」无机制保障，只靠评审。
- **维护面**：改一处语言包策略要改三处；类型契约是唯一粘合剂，测试面分散。

### 4.2 方案 B：三端统一 vue-i18n

miniapp 也装 vue-i18n 11，JIT 默认，全量从后端拉。

- **依赖面**：miniapp 多背 vue-i18n 完整 esm-bundler（含 compiler，约几十 KB gzip 级，主包 2MB 限制
  下可承受但不白给）；Taro 构建链需配 define / alias，且**不得**引入 unplugin（其生产 runtimeOnly
  会打断后端消息）。
- **风险面**：调研证实「能跑」但集成点全是自担——JIT 默认值依赖版本纪律（未来若降级 / 升 v12 需复核
  feature flags）、`d()/n()` 禁用、TabBar 标题手动、分包场景参考 uni-app 的坑（#3968 类）。每个 Taro
  大版本升级都要回归验证 vue-i18n 兼容性。
- **维护面**：三端一个引擎，认知成本最低，`$t` / `useI18n` 心智统一；但小程序端的「黑盒度」最高
  ——出了问题调试的是 intlify 运行时而非自家代码，且社区无成熟 Taro + vue-i18n 分发包可依。

### 4.3 方案 C：共享引擎无关 core + 各端薄 adapter（推荐）

core：key 类型契约 + fetch / cache / 版本协商 + reactive 语言状态 + `t()`；vue-i18n 只是 admin /
mobile 的 adapter 细节，miniapp 用 core 自带轻量 `t()`。

- **依赖面**：core 零运行时依赖（platform-any，storage / fetch 注入），vue-i18n 只在两个 WebView 端
  出现；miniapp 端增量约几 KB（一个 reactive map + 插值函数）。
- **风险面**：core 的 `t()` 表达力低于 vue-i18n（复数、日期数字格式化需自补或明确不支持——小程序端
  本来就要避开 Intl，损失极小）；「一套语义、两种引擎」需要 conformance 测试钉住（同一批 key 在
  两引擎下行为一致）。
- **维护面**：拉取 / 缓存 / 版本 / 兜底只写一次；各端 adapter 是薄接线（几十行）；引擎升级互不牵连。
  **多端一致性有机制保障**（同一 core 同一策略）。

**对比结论**：B 的唯一优势是引擎统一的心智成本，代价是把最不可控的运行时（小程序 + 第三方库 +
构建链）绑进核心链路；A 的一致性保障太弱。**推荐 C**，它与本仓既有形态（seat 模式、契约包、平台
分层、DI 注入）完全同构，是 A 和 B 的合取最优。

## 5. 推荐目标架构草案（待评审）

> **本节全部是推荐案，尚未定案——评审对象。** 拍板前的实施接线不要在计划篇之外预先展开；若评审
> 改选 A 或 B，§4 的对比判据可直接复用。

### 5.1 共享包形态：`@walnut/i18n-core`（`packages/platform-any/i18n/`）

turbo 标签：`kind-lib` / `platform-any`（进 2026-12-02 追记的 allow 矩阵第一行）；ADR 0002 双模消费。

**放什么：**

- **key 契约**：`MessageKey` 联合类型 + `Locale` / `LocaleType` re-export（真源仍是 contract 的
  `i18n.ts`，core 转出口避免双定义）；类型由 seed / 服务端生成（见 5.2），生成物 check-in + CI diff
  门禁。
- **语言状态机**（reactive，纯 Vue reactivity，无 DOM）：`createI18nCore({ fetcher, storage,
  fallbackLocale, defaultLocale })` 返回 `{ locale, setLocale, loadLocale, t, te, messages,
  availableLocales }`；内部实现「已加载判断 → 缓存优先 → 远端拉取 → 失败保留旧包 / 显 key」——即把
  `apps/admin/src/store/modules/app/app-locale.ts` 的语义上收，store 样板留在 app。
- **拉取与缓存策略**：`LocaleFetcher` / `LocaleCache` 接口（ADR 0017 §Remaining Checklist 已画过
  雏形，本次正式兑现）；版本协商（manifest 或 ETag）实现于 core，存储实现注入。
- **兜底语义**：key 缺失 → `fallback ?? key`（与 `useUiT` 同口径）；locale 拉取失败 → en_US 包
  （与服务端回落一致）+ 降级上报回调。

**不放什么：**

- vue-i18n 本体、naive-ui 映射、`document.querySelector('html')`（DOM 依赖，破 platform-any 纯度，
  [ADR 0035](/content/adr/0035-platform-any-purity-admission) 红线）、任何 UI 组件、语言管理页面、
  语言切换 Select、router / axios / store——全部留 app 或 app 侧 adapter。
- 任何语言文案本身（仓里本来就没有，这条红线继续成立）。

### 5.2 key 类型生成链路

真源二选一（建议前者起步）：seed `sys_locale.json` 直接生成；或服务端新增 `GET /system/locale/keys`
（key 列表 + 每语言完整度）。生成脚本放 `tooling/scripts`，产物进 `packages/generated/i18n-keys`（仓里
已有 generated 组，`@walnut/api-types` 是先例）。CI 复用 `openapi:check` 同款 diff 门禁。这样三端
写 key 即有补全与编译期拼写检查，也把 admin 现在运行时筛 `'app.base'` 前缀
（`app-locale.ts:89`）升级为类型面契约。

### 5.3 后端接口增量（增量演进，不动现有契约）

- **保持**：`GET /system/locale/message/:locale?cache=1|0` 全量 per-lang map（一行一个 key 的 DB 模型
  天然适配全量下发；包 626 KB seed / 两语言，全量完全可行；Redis 缓存与提交后重建已就绪；匿名面已
  按「IP 强制」收口）。
- **补（一期最小）**：在响应或新端点提供**版本协商**——`GET /system/locale/manifest`
  （`[{ lang, hash/version, updatedAt }]`），客户端 core 先查 manifest、本地缓存 hash 相同则零下载；
  或直接 ETag / If-None-Match。这是 i18next 官方缓存链同款形态，也让「灰度 / 热更」有挂点。
- **可选二期**：分组按需（`?prefix=mobile.`）——只有当语言包规模大到全量下发成为负担时才做；DB
  按前缀查询，成本很低。
- **新端接入确认**：该端点已 LockFree / SignFree / JwtFree / CapFree / DeviceFree，小程序 `wx.request`
  直连只需配合法域名，无新增鉴权工作；`sys_lang` 表加语言 = 加一行 seed，三端同享。

### 5.4 三端接线方式

- **apps/admin**：保留 `locales/index.ts`（vue-i18n 实例、叶子模块语义不变），新增
  `@walnut/i18n-core` 的 vue-i18n adapter：core 的 `loadLocale` 拉到 map 后
  `i18n.global.setLocaleMessage(locale, map)`；`useAppStoreLocale` 退化为 core 状态的 pinia 镜像
  （或直接删 store、bootstrap 步骤改调 core）。`UI_I18N_SEAT` / `UI_LOCALE_SEAT` 接线不变（`te()`
  桥接语义由 adapter 保留）。
- **apps/mobile-app**：与 admin 完全同模式（标准 Vue SPA + vue-i18n），存储 adapter 用 WebView
  localStorage（或 Capacitor Preferences）；初始语言用 `navigator.languages` → en_US 兜底（core 已
  内置该语义）。
- **apps/miniapp**：默认 adapter 直接消费 core 的 `t()`（Taro setup 里 `app.provide` 到
  `UI_I18N_SEAT` 同款座位，或直接 import core 单例）；语言持久化注入 `Taro.setStorageSync`，拉取
  注入 `Taro.request` 封装；TabBar / 导航标题由 app 层在 `setLocale` 回调里手动刷新。
  **vue-i18n-JIT 保留为可选升级**：若所有者更看重引擎统一，按 §2.2 的四个条件接线（esm-bundler、
  无 unplugin、禁 Intl 特性、define JIT flags），届时 admin / mobile / miniapp 三端收敛为单引擎。

## 6. 迁移注意点（admin 从 `messages: {}` 空态过渡）

1. **启动分档语义必须原样保留**：`bootstrap.ts` 里 'i18n'（blocking）/ 'locale-messages'（degraded +
   20s 超时，失败显 key 进页面）的行为是可诊断性设计的核心（见该文件 2026-10-08 判据注释），core
   的降级语义要与其对齐，不能把语言包拉取升成 blocking。
2. **`te()` 桥接**：`ui-i18n-seat` 步骤用 `i18n.global.te(resolvedKey)` 判 key 存在，core 需暴露等价
   `te`，否则 UI 包 fallback 链（`ui.confirm.message` → `app.base.confirm` 别名）会静默退化成显 key。
3. **LocaleSelect 的「选项 = message map」反查**：切换器直接把当前语言的 map 当选项列表用，core 的
   `messages` 必须保持同形（`Record<locale, Record<key, string>>`），否则该组件与语言管理页
   （`views/system/locale`）的联动要同步改。
4. **`baseI18nKeyList` 前缀筛选**：`'app.base.*'` 的运行时筛选应随迁移升级为生成类型（如
   `UiMessageKey` 子集），顺带消掉 `isBaseI18nKey` 的 `endsWith` 弱匹配。
5. **模块互引纪律**：现设计刻意让 i18n 实例是叶子（`locales/index.ts` 注释、`locales/load.ts` 拆分
   避环）；引入 core 后同理——core 不许 import 任何 store / axios，fetcher 由 app 注入，否则会复刻
   `locales ↔ app-locale` 的环。
6. **持久化键迁移**：现键 `'LOCALE'`（`AppConstPersistKey.LOCALE`）只存语言码，迁移时新增的「语言包
   缓存」键应带版本（参照 i18next localstorage-backend 的 versions 思路），并利用仓里现成的 storage
   migration 机制（`setupStorageMigrations`）。
7. **渐进式落地**：先 core + admin 接入并跑通现有双语言，再开 mobile / miniapp——避免「拆包」与「新端
   首版」在同一变更面里互相放大风险（与 ADR 0017 的「每步改 → 验 → 提交」原则一致）。
8. **文档与门禁同步**：重开决策要回写 ADR 0017（新追记引用新 ADR）、`check-doc-refs.ts` 的
   `ALLOWED_MISSING_PACKAGES`（此前按 C9 摘掉了 `@walnut/i18n`）、`package-sinking-proposal.md` C9
   结论（其触发条件「3+ 前端 app」现已满足，这正是重开的正当性）、turbo 三轴表加新包一行。

## 7. 开放问题（需所有者拍板）

1. **key 命名空间策略（需所有者拍板）**：三端是否共用同一批 key（「同一 key 同一文案」），还是按端
   前缀（`app.*` / `mobile.*` / `miniapp.*`）分域？DB 模型两者都支持，但影响生成类型与下发分组
   设计。语言管理页需不需要按端筛选？
2. **miniapp 是否最终上 vue-i18n-JIT（需所有者拍板）**：core 自带轻量 `t()`（推荐，依赖最小）vs
   单引擎统一（认知最省，集成自担）。建议一期轻量 `t()`、留升级开关，但这是可辩护的双向选择。
3. **版本协商形态（需所有者拍板）**：manifest 端点 vs ETag vs 响应内嵌 hash，一期做到哪一档；灰度
   下发是否列入二期。
4. **小程序语言切换的产品语义（需所有者拍板）**：只跟随微信系统语言（`Taro.getAppBaseInfo().language`），
   还是提供应用内切换？后者才需要 TabBar / 导航标题热刷与完整切换 UI。
5. **服务端 nestjs-i18n 的 92 个键（需所有者拍板）**是否长期维持「与前端字典无交集」现状
   （package-sinking-proposal §4.4 的判断）——若未来错误消息也要多端自定义渲染，才考虑上收 contract，
   现在不动。
6. **新包命名（需所有者拍板）**：`@walnut/i18n`（沿用 ADR 0017 的名字，便于文档连续性，但与「维持
   不建」追记字面冲突，必须靠新追记消歧）vs `@walnut/i18n-core`（名实相符：引擎无关）。建议后者，
   前者留给未来的 platform-web adapter。

## 追记（2026-12-03）：形态评审定案

> 本节**只追加**：前文 §0–§7 的调研内容与「待评审」分界按 as-of 快照保留、不改写；本节记录所有者
> 2026-12-03 第二轮拍板的定案，覆盖 §5 的推荐草案与 §7 的六个开放问题。

**形态定案：方案 C（评审通过）。** 引擎无关 core 包（`@walnut/i18n-core`，platform-any）承载 key 契约与
拉取 / 缓存 / 版本协商 / 语言状态机；admin 与 mobile-app 用 vue-i18n adapter，miniapp 用 core 的轻量
`t()`。§5 的推荐目标架构整体转为定案形态（不含尚需实测的实现细节）；vue-i18n-JIT 不再作为 miniapp
的默认升级路径，将来若重开须另做评审。

### §7 六问对答

| §7 问题              | 定案                          | 说明                                                                                                                                                                                                          |
| -------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. key 命名空间      | **混合（公共域 + 端私有域）** | 公共文案进公共域单点维护；端特有文案按端分域（`mobile.*` / `miniapp.*`）；key 类型按域生成；语言管理页按域筛选。该决策同时是将来「分组按需下发」的基础。                                                      |
| 2. miniapp 引擎      | **core 轻量 `t()`**           | 不上 vue-i18n-JIT；单引擎统一不作为一期目标。                                                                                                                                                                 |
| 3. 版本协商形态      | **manifest 端点一期**         | `GET /system/locale/manifest`；ETag 作备选；灰度下发二期。                                                                                                                                                    |
| 4. 小程序语言切换    | **应用内切换（v1 就做）**     | **所有者选择、不是调研推荐项**：切换 UI + TabBar / 导航栏标题热刷（`Taro.setNavigationBarTitle` 逐页刷新）+ 用户偏好持久化（`Taro.setStorageSync`）。core 的 `setLocale` 通道与 TabBar 刷新钩子本就为此设计。 |
| 5. nestjs-i18n 92 键 | **维持「与前端字典无交集」**  | 不并入 contract；只有错误消息需要多端自定义渲染时再评估。                                                                                                                                                     |
| 6. 新包命名          | **`@walnut/i18n-core`**       | 名实相符（引擎无关）；`@walnut/i18n` 留给未来的 platform-web adapter。                                                                                                                                        |

**配套小项（按建议落地）**：miniapp 的 tsconfig 预设 = `ts.json`（无 DOM）；schemas 包名定为
`@walnut/schemas`（platform-any 纯 TS），首个消费面 = 新端表单校验。实施侧落在
[mobile-miniapp-plan.md](../plans/mobile-miniapp-plan.md) 的 D8 / D9 / D12–D14 与批内默认值。

## 相关文档

- [mobile-app / miniapp 实施计划](../plans/mobile-miniapp-plan.md) —— 共享层适配批（P2）、批次与验收
- [mobile-app / miniapp 跨端选型调研](./mobile-miniapp-selection-research.md) —— 新端选型的事实基线
- [package 抽离调研](./package-extraction-research.md) —— 共享层形态、platform-any 纯度判据
- [package 下沉提案](/content/plans/package-sinking-proposal) —— C9 原始判断与触发条件
- [ADR 0017 package 重组](/content/adr/0017-package-reorganization) —— 「维持不建」追记的出处
- [ADR 0035 platform-any 纯度准入](/content/adr/0035-platform-any-purity-admission) —— core 的零平台
  API 门槛
- [monorepo 架构地图](/content/monorepo/architecture) —— 「我要加 X 放哪」判据

## 引用来源

均为 2026-12-03 抓取 / 检索；官方与社区分组。

### 官方

| 主题                        | 来源                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| vue-i18n 版本 / 弃用注记    | npm registry：https://registry.npmjs.org/vue-i18n                                                                       |
| vue-i18n 优化（JIT 编译）   | https://vue-i18n.intlify.dev/guide/advanced/optimization                                                                |
| vue-i18n 懒加载             | https://vue-i18n.intlify.dev/guide/advanced/lazy                                                                        |
| vue-i18n v11 breaking       | https://vue-i18n.intlify.dev/guide/migration/breaking11                                                                 |
| unplugin-vue-i18n           | https://www.npmjs.com/package/@intlify/unplugin-vue-i18n                                                                |
| i18next 缓存与兜底链        | https://www.i18next.com/how-to/cache-and-fallback                                                                       |
| i18next http-backend        | https://www.npmjs.com/package/i18next-http-backend                                                                      |
| i18next TypeScript key 类型 | https://www.i18next.com/overview/typescript                                                                             |
| Paraglide monorepo 指南     | https://paraglidejs.com/monorepo                                                                                        |
| Lingui monorepo 指南        | https://lingui.dev/guides/monorepo                                                                                      |
| API 版本化最佳实践          | https://redocly.com/blog/api-versioning-best-practices                                                                  |
| 翻译服务 REST API 模式      | https://everytranslate.com/blog/api-integration/the-ultimate-guide-to-rest-api-design-patterns-for-translation-services |
| Capacitor / OTA 国际化      | https://capgo.app/blog/app-internationalization                                                                         |
| Ionic Vue + vue-i18n        | https://www.smalldigits.com/blog/expand-your-apps-reach-multilingual-support-in-ionic-vue-with-vue-i18n                 |
| Taro 无官方 i18n 插件       | npm registry `@tarojs/plugin-i18n` 返回 Not found；`@tarojs/taro` latest 4.3.3；taro-docs 仓库无 i18n 指南页            |

### 社区

| 主题                             | 来源                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------- |
| 微信小程序禁 eval / new Function | https://damodev.csdn.net/687f2c84bb9d8e0ecec24bd5.html                                            |
| vue-i18n runtime-only 踩坑       | https://blog.csdn.net/krico233/article/details/130992807                                          |
| vue-i18n#381（runtime build）    | https://github.com/intlify/vue-i18n/issues/381                                                    |
| Taro3.x 国际化方案（掘金）       | https://juejin.cn/post/7217704608033800252                                                        |
| uni-app 分包 $i18n 问题          | https://github.com/dcloudio/uni-app/issues/3968                                                   |
| taro-vue-i18n-lite（3 star）     | https://github.com/Moonlightwsn/taro-vue-i18n-lite                                                |
| i18next 共享包讨论 #1604         | https://github.com/i18next/i18next/discussions/1604                                               |
| ZET monorepo i18n 实践           | https://medium.com/tech-at-zet/streamlining-localization-in-a-monorepo-using-i18n-js-e7c521ff69d4 |
| i18n-types-gen                   | https://github.com/maemreyo/i18n-types-gen                                                        |
| type-safe i18n 方法              | https://simonboisset.com/en/blog/i18n-type-safe-approach                                          |
| CVE-2024-52809（compiler XSS）   | https://advisories.gitlab.com/npm/@intlify/core/CVE-2024-52809                                    |
