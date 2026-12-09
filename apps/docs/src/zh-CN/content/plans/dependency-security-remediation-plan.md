# 依赖安全整改实施计划（Dependabot 对账 + 治理常态化）

> 状态：**已实施**（2026-12-04）。基线日期 **2026-12-04**，数据快照来自 GitHub Dependabot
> alerts API（`state=open`）。各批提交：批 1 `f1ccfed0` ｜ 批 2 `6c558c08` ｜ 批 3 `1eb6fb86` ｜
> 批 4 `55872685`+`1c48b2d4`+`24be408d` ｜ 批 5 `94895939` ｜ 批 6 `58a66d0e` ｜ 批 7
> `51d61bc8`+`c1b5495f` ｜ 批 8 `5659237a`+`0a55224f`+`aa695a93`+`e5b1e09c` + merge `4412215e`。
> 实施后以 `pnpm audit` / `pnpm walnut audit:check` 的输出为准，本文读数只作基线对照。
>
> **2026-12-10 追记**：文中 Taro 依赖链（miniapp → `@tarojs/*` / webpack5-runner 等）是
> 2026-12-04 基线的历史记录。miniapp 已于 2026-12-09–10 迁移到 weapp-vite 并完成 Taro 退场
> （判据见 `apps/miniapp/MIGRATION-PLAN.md` 与
> [dependency-security-longterm-plan](./dependency-security-longterm-plan.md) §4.3），这些条目
> 不再代表现状；各行的处置结论仍作为当时的判据保留。

## 0. 背景与定位

### 0.1 这轮要解决什么

GitHub 侧 Dependabot alerts 积累到 **207 条 open**（severity 口径：critical 9 / high 74 /
medium 95 / low 19，按 (包 × GHSA) 单元计）。逐条看下来不是「207 个洞」：

- 其中 **85 单元早已在 `pnpm-workspace.yaml` 的 `auditConfig.ignoreGhsas` 登记接受**
  （docs 站专用副本 / 构建期工具链 / 装了不加载三类判据，见 §1.1）——Dependabot 不知道
  pnpm 的接受清单，所以 GitHub 侧一直开着；
- 剩下 **112 单元是真实的待办欠账**（critical 9 / high 50 / medium 47 / low 6）；
- 另外暴露了**治理闭环缺口**：接受清单在 pnpm 侧、告警看板在 GitHub 侧，两边没人对账，
  「已接受」和「真欠账」混在同一张 207 的列表里。

所以本计划是三件事：**① 清账**（112 单元逐包处置）、**② 复核**（85 已接受项有无漂移）、
**③ 常态化**（范式落 MD + 门禁防新增，§5/§6）。

### 0.2 对账方法（可复现，附录用）

1. **抓取**：`GET /repos/walnut-admin/walnut-admin/dependabot/alerts?state=open&per_page=100`。
   注意该端点**不支持 `page` 参数**（400），必须用响应 `Link` 头的 `rel="next"` 游标翻页。
   认证：本地 git credential store 里的 PAT 实测可用（alerts 端点要求
   `security_events` / repo admin 权限；`gh` CLI 已安装但未 `gh auth login`，走 `curl` + credential）。
2. **去重**：单元键 = `(dependency.package.name, security_advisory.ghsa_id)`；跨 importer 的
   同一告警按条计（alert 数），处置按单元计。manifest 一律是 `pnpm-lock.yaml`
   （workspace 单锁），「哪个 app 在用、直连还是传递」必须回本地锁文件查。
3. **对账**：从 `pnpm-workspace.yaml` 提取 `auditConfig.ignoreGhsas` 全部 GHSA id
   （2026-12-04 实测 80 条登记），与单元集合求交 → 接受 85 单元 / 未覆盖 112 单元。
4. **本地上下文**：锁文件 v9 的 `importers:` 段给出直连关系（`specifier`/`version` 两行结构），
   `packages:` 段给出解析副本集（同包多 major 共存是常态，逐版本对 `vulnerable_range` 判命中）。

### 0.3 基线读数（2026-12-04）

| 口径                          | 读数                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dependabot open alerts        | 207 条 / 197 单元 / 51 包                                                                                                                                          |
| severity（单元）              | critical 9 ｜ high 74 ｜ medium 95 ｜ low 19                                                                                                                       |
| scope（alert 条）             | runtime 180 ｜ development 27                                                                                                                                      |
| auditConfig 已登记（单元）    | 85（13 包：axios 20、undici 18、vite 11、mermaid 11、dompurify 5、brace-expansion 5、launch-editor 3、sharp 3、lodash/lodash-es 各 2、svgo 2、esbuild 2、katex 1） |
| 未覆盖欠账（单元）            | 112（40 包：critical 9 ｜ high 50 ｜ medium 47 ｜ low 6）                                                                                                          |
| `pnpm audit`（含现有 ignore） | high 84 ｜ moderate 102 ｜ low 20 ｜ critical 9（2 072 deps）                                                                                                      |
| 无补丁版本单元                | 8（decompress、adm-zip、html-minifier、git-clone、hbs 等族）                                                                                                       |
| 实施后读数（2026-12-04）      | audit 可见面 19 → 1（仅 hbs 残余）｜ ignore 面 24 → 42 ｜ GitHub 侧预期 ~164 条随 push 重扫自动关闭、~33 条合法留存（可网页手动 dismiss，非必须）                  |

> 读数差异说明：Dependabot 与 `pnpm audit` 用的是同一份 GitHub advisory DB，但计数口径不同
> （Dependabot 按「告警」去重、pnpm 按「advisory × 解析副本」计），两边数字对不上是正常的，
> 对账一律以 (pkg, GHSA) 集合为准，不比总数。

## 1. 治理现状盘点

### 1.1 已有资产（这轮的地基，别重建）

| 资产               | 位置                                                                                      | 状态                                                                                                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| catalog 集中管版本 | 根 `pnpm-workspace.yaml`（`catalog:` strict，syncpack 强制）                              | ✅ 运行中 —— 升级一处生效全仓，是清账的主力通道                                                                                                                                                            |
| overrides 钉版范式 | 同文件 `overrides:` 段                                                                    | ✅ 成熟 —— 每条带链路上下文 + GHSA 引用 + 钉版理由 + 验收标准（body-parser/devalue/engine.io/fast-uri/ip-address/moment/mongoose/nodemailer/preview-email/sanitize-html/simple-git/uuid/zod 等 15 条先例） |
| 接受登记簿         | 同文件 `auditConfig.ignoreGhsas`（80 条）                                                 | ✅ 带判据：①仅 docs 站 ②仅构建期 ③装了不加载；**真实可达不许登记**；文件尾「残余」三条（glob/minimatch/hbs）是「真实可达且处置不了」的显式留痕                                                             |
| 供应链龄期闸       | 同文件 `minimumReleaseAge: 1440`（24h）+ `minimumReleaseAgeExclude`（Babel 一条，带理由） | ✅ 运行中                                                                                                                                                                                                  |
| 构建脚本闸         | 同文件 `allowBuilds`（默认拒绝，白名单 2 条带理由）                                       | ✅ 运行中                                                                                                                                                                                                  |
| 严格依赖形态       | `hoist: false` + workspace `catalog:`/`link:` 协议                                        | ✅ 运行中                                                                                                                                                                                                  |

### 1.2 缺口（这轮要补的）

1. **GitHub 侧与 pnpm 侧无对账闭环**：85 条已接受项在 GitHub 看板上继续报警，真欠账被淹没。
2. **无 audit 门禁**：`pnpm audit` 不在任何一道闸里（prepush / CI 都没有），新增带洞依赖不会被发现。
3. **无 PR 增量闸**：没有 `dependency-review`（GitHub 原生 PR 依赖 diff 检查）。
4. **无 Dependabot 告警处置 SOP**：dismiss/reopen 无流程、无理由留痕约定。
5. **范式只存在于 overrides 注释里**：三档处置（升级/钉版/接受）的判据散在文件内注释，
   没有「新人拿到一条告警该走哪条路」的成文指引。

### 1.3 对账结论

- **207 不是 207 个洞**：85 已接受（待复核漂移，§3）+ 112 真欠账（§2）。
- **严重度集中**：critical 9 单元集中在 8 个包（websocket-driver / decompress / cross-spawn /
  minimist / swiper / shell-quote / piscina / @xhmikosr/decompress），多半是「旧副本挂在
  工具链上」而非运行时可达——但这正是要逐单元判据化的原因，不许按 severity 一刀切。
- **多副本共存是主要形态**：51 个包里大量同包多 major（glob 6 个版本、postcss 4 个、
  got 4 个、debug 5 个），处置必须逐副本对 `vulnerable_range`，一概升 catalog 不成立。

## 2. 未覆盖 112 单元逐包处置（分域分析结论）

> 本节由 5 个分域只读分析（critical 批 / 构建链批 / 服务端链批 / 桌面杂项批 / 补漏批）产出，
> 每单元给：链路、可达性、处置（升级→目标版本｜override 钉版｜上游 major 批次｜换包｜
> 接受登记→判据｜无补丁→策略）、依据、工作量/风险/验收。所有推荐目标版本均已核对
> `minimumReleaseAge` 24h 龄期。

### 2.1 critical 批（18 单元 / 8 包）

| 包@已装版本                 | 单元 | 链路与可达性                                                                                                                                                                     | 处置                                                                                                                                                                | 验收要点                                                                                |
| --------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| websocket-driver@0.7.5      | 6    | miniapp Taro → webpack-dev-server@4 → sockjs/faye-websocket + server(dev) → @compodoc/live-server → faye-websocket；全链 dev/构建期，不进产物                                    | override `0.8.3`（6 条全修；父包都是开放下限 range；0.8.3 发布于 2026-12-01 满 24h）                                                                                | miniapp `taro build` + dev server 冒烟；锁内单副本                                      |
| cross-spawn@7.0.6           | 2    | 广谱 dev 面：cross-env / electron-builder / eslint / execa 系 / wds→default-gateway / @tarojs-helper / MCP SDK；**Windows spawn 是实际触发面，本仓主力环境恰是 win32**，必须修   | override `7.1.2`（patched 7.1.0 当天连发 7.1.1/7.1.2，取含回归修复版；树内单副本，父包均 ^7）                                                                       | server build+单测、desktop 打包冒烟（electron-builder 真实 spawn 链）、release bin 干跑 |
| minimist@0.0.8              | 2    | miniapp → miniprogram-automator → jimp@0.6.8 → @jimp/core → mkdirp@0.5.1（exact 钉 0.0.8）；两条 range 均只命中 0.0.8 副本，**1.2.8 副本不在 range、无需动作**                   | override `1.2.8`（统一到树上事实标准版本，mkdirp bin 仅 CLI 参数解析）                                                                                              | miniapp 自动化测试冒烟；锁内 minimist 仅剩 1.2.8                                        |
| shell-quote@1.10.0          | 1    | launch-editor@2.14.1 ← miniapp wds4 + 根 node-modules-inspector；dev 期点击「打开编辑器」才执行                                                                                  | override `1.12.0`（patched 1.11.0+，1.x 最新；launch-editor 声明 ^1.8.4 容纳）                                                                                      | miniapp dev server 冒烟                                                                 |
| piscina@4.9.3               | 1    | server(dev) → @swc/cli → piscina（Nest CLI swc 编译 worker）；不随 server 运行时出包                                                                                             | override `4.9.4`（advisory 补丁版，2026-08-28；@swc/cli 声明 ^4.3.1 容纳）                                                                                          | Nest CLI swc 构建 + server 单测                                                         |
| @xhmikosr/decompress@11.1.3 | 1    | server(dev) → @swc/cli → @xhmikosr/bin-wrapper → downloader → decompress（swc 二进制下载解压，输入源固定 GitHub release）                                                        | override `11.1.4`（补丁版，2026-08-05；父包 ^11.1.3 容纳；与 decompress@4 同 GHSA 的 fork 修复线）                                                                  | 干净 install + server build（swc 解压路径）                                             |
| swiper@11.1.15              | 1    | miniapp **dependencies** → @tarojs/components@4.3.3 exact 钉 11.1.15；**本批唯一产物打包面**（H5 端 Swiper 真打包进产物）                                                        | override 跨 major `12.1.4`（patched ≥12.1.2；「升父包」不可行——最新 Taro 仍钉 11.1.15）；**单列批次，编不过即回退转 Taro 上游跟踪**                                 | weapp + H5 双端全量 build + 轮播组件页面人工回归                                        |
| decompress@4.2.1            | 4    | miniapp → @tarojs/cli → download-git-repo → download@7 → decompress@4.2.1（上游 2020 年后无发版，终版即 4.2.1）；仅 Taro git 模板脚手架路径触达，**装了不加载 + 输入开发者自选** | **接受登记** 4 条 GHSA（判据②+③）；备选硬修：npm 别名 `decompress: npm:@xhmikosr/decompress@11.1.4`，须先验证 fork 11.x 对 CJS 消费者 download@7 的兼容性，单独立项 | 登记条目带链路+判据注记；`taro build` 全程无 decompress 加载                            |

**小结（18 单元）**：override 钉版（range 内低风险）13 ｜ override 跨 major（需真实回归，
单列批次）1 ｜ 接受登记 4 ｜ 升级父包无可行项。全部推荐目标版本已核过 24h 龄期。

### 2.2 构建 / webpack 工具链批（20 单元 / 7 包）

**关键映射校正**：本批严重度实况与 alert 表略有出入（postcss 2 high+3 medium、webpack 1 medium+2 low、serialize-javascript 1 high+1 medium+1 low），以 open-units.json 为准；**多副本判命中是本批核心**——postcss 全部 5 条告警只命中 7.0.39 远古副本、webpack 3 条只命中 5.91.0，其余副本全部干净。

| 包@已装版本                                                       | 单元 | 链路与可达性                                                                                                                                                                                                    | 处置                                                                                                                                                                        | 验收要点                                                                                                                       |
| ----------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| postcss@7.0.39                                                    | 5    | miniapp(dev) → @tarojs/webpack5-runner → miniprogram-simulate（声明 `^7.0.23`，全仓唯一 7.x 副本）；dev 期组件单测进程内加载，不进产物                                                                          | override `postcss: 8.5.34`（miniapp 直连同款版本，2026-11-27；**顺带把 8.5.23/33/34 四副本收敛成单副本**）；simulate 只用 parse/stringify 基础面，跨 ^7→8 兼容              | miniapp build + 组件单测（simulate 真实跑）+ docs build sanity                                                                 |
| webpack@5.91.0                                                    | 3    | miniapp **direct dev**（catalog）+ @tarojs/webpack5-runner **peer 精确钉 5.91.0**；GHSA-4vvj 的 DOM clobbering gadget 在 weapp 无 DOM 不可达，SSRF 需 buildHttp 本仓未用                                        | override `webpack: 5.105.4` + catalog 同步改（**只改 catalog 不够**——runner peer 精确钉会单独装回 5.91.0；5.105.4 已在 @nestjs/cli/unplugin 链稳定使用，覆盖全部 3 条补丁） | miniapp 全量 build（loader/vue-loader/html-webpack-plugin 链真实执行）；风险中——偏离 Taro 模板对拍版本，catalog 注释需同步改写 |
| serialize-javascript@6.0.2                                        | 3    | miniapp(dev) → copy-webpack-plugin@12 + css-minimizer-webpack-plugin@6（均 ^6.0.2）；构建期序列化缓存元数据                                                                                                     | override `serialize-javascript: 7.1.4`（2026-10-23，覆盖全部 3 条补丁；纯 CJS、`serialize()` API 面 6→7 未变，跨 major 低风险）                                             | miniapp build（两个 webpack 插件真实执行）                                                                                     |
| terser@5.49.0                                                     | 1    | 广布单副本：vite@8 optional dep（admin/desktop/mobile-app/client/vite-config）+ vite@5（docs）+ terser-webpack-plugin + htmlnano；构建期 minify，sourcemap 泄漏面不进产物 runtime                               | override `terser: 5.51.4`（2026-11-20，同 major 补丁线，全消费方 ^5 范围内）                                                                                                | admin + miniapp + docs 各 build 一次（覆盖三类消费者）                                                                         |
| webpack-dev-server@4.15.2                                         | 6    | miniapp(dev) → @tarojs/webpack5-runner / @tarojs/taro（wds4 唯一消费者）；仅 `taro dev` 长驻 dev server 加载，本机监听不出包                                                                                    | **接受登记** 6 条 GHSA（判据②）；补丁全在 5.2.x/6.x，**4.x 无补丁版本**，跨 major 改 dev server 内核不属「顺手修」；复评触发 = Taro 升级批次                                | 登记后重跑 audit 归入 ignored                                                                                                  |
| webpack-dev-middleware@5.3.4                                      | 1    | miniapp(dev) → wds4 dependencies（^5.3.1，唯一副本）；dev 期中间件                                                                                                                                              | **接受登记**（判据②，与 wds 同批同注释）；补丁只在 7.4.6/8.x，wdm 7/6 重构了 Context 结构，wds4 的 HMR 依赖其内部状态，跨两个 major 大概率破坏且 build 无法验证             | 同上                                                                                                                           |
| http-cache-semantics@3.8.1                                        | 1    | miniapp(dev) → @tarojs/cli → download-git-repo → download@7 → got@8 → cacheable-request@2.1.4（**精确钉 3.8.1**）；**装了不加载**——只在 `taro init` 模板下载路径执行，且 ReDoS 需攻击者控制远端模板服务器响应头 | **接受登记**（判据③字面命中）；不推荐 override——强推 4.2.0 跨 major 无自动化验收手段；复评触发 = 启用 taro 模板下载功能                                                     | 重跑 audit 归入 ignored                                                                                                        |
| postcss@8.5.23/33/34、webpack@5.105.4、http-cache-semantics@4.2.0 | 0    | 各自干净（≥ 全部补丁阈值）                                                                                                                                                                                      | 无安全处置；前两者随 override 顺带 dedupe 收敛                                                                                                                              | 一次验收覆盖                                                                                                                   |

**小结（20 单元）**：override 钉版 / catalog 升级 12（postcss 5 + webpack 3 + serialize-javascript 3 + terser 1）
｜ 接受登记 8（wds 6 + wdm 1 判据②；hcs 1 判据③，挂「Taro 升级批次」上游跟踪）。
一个 PR 可完成：4 条 override + 1 处 catalog 同步 + 8 条登记（统一验收：miniapp build + 组件单测 +
admin build + docs build + lockfile 复核旧副本消失）。

### 2.3 服务端运行链批（24 单元 / 10 包）

| 包@已装版本              | 单元           | 链路与可达性                                                                                                                                                                                                                                                                                             | 处置                                                                                                                                                                                                                                                                                                         | 验收要点                                                                                                                 |
| ------------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| hono@4.13.0              | 9              | 根(dev) → node-modules-inspector@2.3.3 → @modelcontextprotocol/sdk（声明 hono ^4.11.4）；**server/Nest 完全不碰 hono**——是依赖分析工具的 MCP server 子树；仅本地跑 inspector 时进程内加载                                                                                                                | **catalog `node-modules-inspector` 2.3.3 → 2.7.0**（2026-09-16；2.7.0 整个移除 MCP 集成，依赖树零 hono/零 MCP SDK）——**根治，且连带清 @hono/node-server 2 + 他批 MCP SDK 4，一个 catalog 改动共 15 单元**；fallback：override `hono: 4.13.23`（范围内）                                                      | `pnpm dlx node-modules-inspector` 打开 UI 渲染正常                                                                       |
| @hono/node-server@2.1.0  | 2              | 同上子树（SDK 声明 ^1.19.9 \|\| ^2.0.5）                                                                                                                                                                                                                                                                 | 随 inspector 升级直接消失；fallback override `2.1.11`（2026-11-20，范围内）                                                                                                                                                                                                                                  | 同上（一次验收覆盖）                                                                                                     |
| morgan@1.11.0            | 2              | server(dev) → @compodoc/compodoc → @compodoc/live-server（^1.10.0）；`gen:doc -s` 文档预览的日志中间件，dev 期                                                                                                                                                                                           | override `morgan: 1.12.1`（2026-09-11，同 major 补丁，两条一次清；不值得为此升 compodoc 2.0.0）                                                                                                                                                                                                              | `pnpm gen:doc` + `-s` 预览冒烟                                                                                           |
| glob@13.0.6              | 2（#333+#334） | **已知运行期残余本体**：server(dep) → @nestjs-modules/mailer@3.0.2 → glob（**精确钉 "13.0.6"**）；HandlebarsAdapter require('glob')，真实运行时出包                                                                                                                                                      | **selective override `'glob@13.0.6': '14.0.7'`**（2026-11-29 已发布——旧口径「只有 ≥14.0.2 可修」过时；只匹配 mailer 精确声明，不碰 stylus/js-beautify/compodoc 的 10.x/13.x 声明；**顺带闭环 minimatch@10.2.6 残余**——glob 14 自带 minimatch 11.0.9 干净副本）。**这是 §2 全部批次里唯一的运行时可达修复项** | server build + 1064 单测 + **一封真实邮件渲染**（HandlebarsAdapter 走 glob 模板发现路径，验证 glob.sync 调用面跨 13→14） |
| glob@10.2.6              | 1（#359）      | miniapp(dev) → @tarojs/cli → @tarojs/plugin-doctor@0.0.13（**精确钉 "10.2.6"**）；构建期诊断                                                                                                                                                                                                             | selective override `'glob@10.2.6': '10.5.0'`（in-major，#359 修复版即 10.5.0；漏洞面在 glob CLI `-c` 参数，plugin-doctor 只当库用）                                                                                                                                                                          | miniapp build 跑通                                                                                                       |
| glob@10.5.0 / 11.1.0     | 1（#333 余量） | 10.5.0：vite → stylus（构建期 CSS 编译）+ mjml → js-beautify（不加载）；11.1.0：mjml-cli（不加载）。10.x 线无 #333 补丁，stylus 的 glob 10→13 跨 major 破坏 callback API，不能跟 mailer 一起抬                                                                                                           | **接受登记**（判据②构建期 + ③不加载）；随批次 A 落地后登记余量                                                                                                                                                                                                                                               | 登记 audit 核对                                                                                                          |
| minimatch@10.2.6 / 9.0.9 | 2              | 10.2.6：mailer → glob 运行期（**随 glob override 自动消失**）+ nestjs-cli/electron-builder/@vue/test-utils 等构建/dev 副本（残留）；9.0.9：@swc/cli、@electron/universal、stylus→glob10 子依赖等构建期（9.x 无补丁，跨 11 破坏 glob7→minimatch^3 绑定，禁全局 override）                                 | 运行期副本随 glob 批次闭环；**残留副本接受登记**（判据②③）；可选后续按 specifier 逐链抬 11.0.9（本批不做）                                                                                                                                                                                                   | 登记 audit 核对 + server/desktop 构建正常                                                                                |
| js-yaml@3.15.0           | 2              | docs(dev) → vitepress-plugin-pagefind → @sugarat/theme-shared → gray-matter（^3.13.1）；仅 docs 站构建。**4.3.2 与 5.5.0 副本不在 range，无需动**                                                                                                                                                        | selective override `'js-yaml@^3.13.1': '3.15.2'`（2026-08-26，in-major 补丁，两条 high 一次清；不全局 override——会打到 4.x/5.x 消费者）                                                                                                                                                                      | docs build 通过（gray-matter front-matter 解析）                                                                         |
| got@8.3.2 / 9.6.0        | 1              | miniapp(dev) → @tarojs/cli → download-git-repo → download@7（got@8，脚手架模板下载，日常 build 不触发）+ latest-version → package-json@6（got@9，CLI 版本检查）；**11.8.6/14.6.6 干净**。override 不可行——package-json/download 依赖 got 8/9 旧 API（`json:true` got 10 起移除），跨 major 必断 taro CLI | **接受登记**（判据②）；上游 @tarojs/cli 已是最新、声明链冻结于 2018-2020                                                                                                                                                                                                                                     | 登记 audit 核对 + `taro` CLI 命令冒烟                                                                                    |
| phin@2.9.3               | 1              | miniapp(dev) → miniprogram-automator → jimp@0.6.8（^2.9.1）；dev/e2e 期真机截图比对图像处理（3.7.1 副本干净）；2.x 无补丁                                                                                                                                                                                | **接受登记**（判据②）；可选 selective `'phin@^2.9.1': '3.7.1'` 但跨 major、jimp 0.6.8 的 options API 兼容未验证，验收成本高于收益                                                                                                                                                                            | miniapp e2e 截图用例不回归                                                                                               |
| smol-toml@1.7.1          | 1              | 根(dev) → knip@6.29.0（^1.7.0）；仅仓库体检时加载，输入自家 toml                                                                                                                                                                                                                                         | override `smol-toml: 1.9.1`（2026-10-09，in-major 补丁零风险）                                                                                                                                                                                                                                               | `pnpm knip` 跑通 0 异常                                                                                                  |
| hbs@4.4.0                | 1              | server **直连**（main.ts `setViewEngine('hbs')`，随 server 启动注册）；mailer 模板实际走 handlebars（4.7.10 已在树内、CVE 全补），不经 hbs；**无补丁（上游已死），与既有残余口径一致**                                                                                                                   | **残余保持**（真实可达、不登记）；新增出路：评估移除 `setViewEngine('hbs')` 或换直用 handlebars——**属代码改动，开独立代码级任务，本批不动**；文件尾注释补充此出路                                                                                                                                            | 若做移除改造：邮件发送 E2E + 1064 单测（独立任务验收）                                                                   |

**小结（24 单元）**：catalog 升级 11（inspector，连带清他批 4）｜ selective override 8（glob 运行期 2 +
glob@10.2.6 1 + morgan 2 + js-yaml 2 + smol-toml 1；其中 glob 运行期项是全计划唯一的真实运行时可达修复）
｜ 接受登记 5 ｜ 残余保持 1（hbs，另开代码级任务）。#333 同时落在 override（运行期副本修复）与
登记（构建/不加载副本）两组。**本批把文件尾两条已知残余（glob/minimatch）直接闭环**，残余注释随之改写。

### 2.5 补漏批（22 单元 / 3 包）

> 对账时发现的批次分配遗漏（90 ≠ 112），补派分析覆盖。

| 包@已装版本                           | 单元 | 链路与可达性                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 处置                                                                                                                                                                                                                                                     | 验收要点                                                                                             |
| ------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| tar@7.5.24                            | 19   | 全仓单副本、三条父链全是 devDeps：desktop → electron-builder@26.18.1 → dmg-builder/app-builder-lib（^7.5.7）与 @electron/rebuild → node-gyp（^7.5.4）、mobile-app → @capacitor/cli@9.0.0（^7.5.3）；**构建期/dev 期**（桌面打包、Capacitor 构建），不进任何产物运行时。**19 条全部真命中**——是上游 2026-11-28 集中发布 8.0.x 修复波次的配套通告（7.5.24 发布于 11-26，7.x 线止于此、无回补），非历史宽范围误判；含 Windows path 覆写 RCE 一条（GHSA-mpg7，本仓开发机恰是 win32） | override 跨 major `tar: 8.0.2`（19 条 patched 最大交集；2026-11-28 满 24h；engines node ≥22 ≤ 本仓 Node 24）。**若打包验证不过，fallback = 19 条整体接受登记**（判据②，sharp 同型先例，注释写明 electron-builder/@capacitor 构建链）                     | `pnpm -r why tar` 单副本 8.0.2 + desktop electron-builder 打包 + mobile-app Capacitor 构建各跑通一次 |
| dompurify@3.4.12                      | 2    | 单副本，唯一父链 mermaid@11.8.0（docs 站构建/预览期）——与已接受 5 条同一副本，这两条 GHSA（hrxw/qm7q）不在原登记内                                                                                                                                                                                                                                                                                                                                                               | **随 mermaid 批次消除，但必须显式补 override `dompurify: 3.5.1`**——pnpm 升 mermaid 时会复用锁内满足 `^3.3.3` 的旧解析 3.4.12（body-parser 先例实证过），不钉则不消失；3.5.1（2026-12-02 满 24h）同时覆盖两条（另一条只要求 ≥3.4.18），避免 3.4.18 中间态 | `pnpm -C apps/docs why dompurify` = 3.5.1 + docs build + mermaid 图页面预览正常                      |
| @babel/core@7.28.6 / 7.29.7 / 7.29.17 | 1    | **三副本中仅 7.28.6 命中**（range `<=7.29.0`）：server(dev) → @compodoc/compodoc → @babel/preset-env → @babel/core@7.28.6；dev 期文档生成。miniapp 直连的 7.29.17 与 desktop/tooling 的 7.29.7 均干净——**catalog 直连升一档解决不了本单元**（直连本来就是干净版）                                                                                                                                                                                                                | override `'@babel/core': 7.29.17`（与 catalog 现值一致零冲突，全部父包 ^7 范围容纳；顺带三副本收敛为一，zod 同款范式；未来 compodoc 升级后可移除）                                                                                                       | `pnpm -C apps/server why @babel/core` 唯一副本 + compodoc 生成 + server build/单测                   |

**小结（22 单元）**：override 钉版 20（tar 19 跨 major 需打包冒烟 + @babel/core 1）｜
随 mermaid 批次消除 2（需伴 override）。无「不命中」单元；tar fallback 路线已定义。

### 2.4 桌面 / 杂项批（28 单元 / 11 包）

| 包@已装版本                      | 单元 | 链路与可达性                                                                                                                                                                                                          | 处置                                                                                                                                                                                                                                                                  | 验收要点                                                        |
| -------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| adm-zip@0.5.18                   | 8    | miniapp(dev) → @tarojs/cli（模板 zip 解包，dev 期显式执行）。**修正：并非无补丁**——8 条中 7 条 patched 0.6.0/0.6.1；唯一标 NONE 的 GHSA-vwc7 range 上界 `<=0.6.0`，升出 range 即全清                                  | override `adm-zip: 0.6.1`（@tarojs/cli 声明 ^0.5.12，0.5→0.6 minor 兼容；发布 2026-09-11 满 24h）                                                                                                                                                                     | 重装 + `pnpm -C apps/miniapp build` 跑通                        |
| jpeg-js@0.3.7                    | 2    | miniapp(dev) → miniprogram-automator → jimp@0.6.8 → @jimp/jpeg（自动化截图解析，不出包）                                                                                                                              | override `jpeg-js: 0.4.4`（@jimp/jpeg 声明 ^0.3.4，decode/encode API 兼容）                                                                                                                                                                                           | miniapp automator 截图用例冒烟                                  |
| html-minifier@4.0.0              | 2    | miniapp(dev) → @tarojs/webpack5-runner（**不是 mjml**，是 Taro 构建链模板 minify，输入自家模板）                                                                                                                      | override 跨 major `html-minifier: 5.4.2`（GHSA-9wmg patched 5.0.1；GHSA-pfq8 官方无补丁、5.x 唯一出路；**勿用 5.5.2**——2026-12-03 上午发布，撞 24h 龄期冷却）；构建挂则回退转接受登记（判据②）                                                                        | `pnpm -C apps/miniapp build` 真实构建把关                       |
| git-clone@0.1.0                  | 1    | miniapp(dev) → @tarojs/cli → download-git-repo@3.0.2（末版）→ git-clone@0.1.0（npm 末版 0.2.0 仍在 range；三方均停更）                                                                                                | **接受登记** GHSA-8jmw（判据② dev 期，URL 开发者显式提供）；摘除条件记「Taro 更换模板获取方式」                                                                                                                                                                       | 登记落盘 + 链路注释                                             |
| picomatch@4.0.3                  | 2    | server(dev) → @compodoc/compodoc → @angular-devkit/core@21.1.0（**精确钉** 4.0.3）；compodoc API 文档生成，dev 期                                                                                                     | 首选随 compodoc → 2.0.0 升级（schematics 走 22 线，树内 core@22 已解析 4.0.7）；兜底 scoped override `'@angular-devkit/core>picomatch': 4.0.7`。**禁全局 override**——picomatch@2.3.2 是 server 运行时 chokidar@3 → anymatch 的 CJS 锁死副本，钉 4.x（ESM-only）会断链 | compodoc 生成 server API 文档成功                               |
| picomatch@2.3.2                  | 0    | server 运行时 watcher 链，但两条告警 range 均 `>=4.0.0`，不命中                                                                                                                                                       | **不动**，记录「CJS 旧副本、无本批漏洞面」                                                                                                                                                                                                                            | 无                                                              |
| nanoid@4.0.2                     | 4    | apps/docs(dev) → vitepress-plugin-pagefind → vue-command-palette；仅 docs 站。**6.0.2（admin/server/http/ui-plugin 直连）已免疫、3.3.20（vue 链）不在 range——均无需动**                                               | scoped override `'vue-command-palette>nanoid': 5.1.16`；若 nanoid 5 ESM-only 断其 CJS 加载则转接受登记（判据①+③）                                                                                                                                                     | `pnpm -C apps/docs build` 成功                                  |
| debug@4.1.1                      | 1    | 命中份 = follow-redirects → debug@4.1.1，两支可达：admin/server/http 的 axios@1.21.1 请求链 + desktop 主进程 http-proxy（**随安装包分发**）；其余副本（2.6.9/3.2.7/4.3.7/4.4.3）均不在 range `>=4.0.0 <4.3.1`         | scoped override `'follow-redirects>debug': 4.4.3` + `'miniprogram-automator>debug': 4.4.3`（automator exact 钉 4.1.1；4.4.3 已被树内 81 个父级引用）                                                                                                                  | server 单测 + desktop 启动冒烟（http-proxy 反代路径）           |
| @modelcontextprotocol/sdk@1.30.0 | 4    | 根(dev) → node-modules-inspector@2.3.3（依赖图巡检 CLI；**不是 e2e 的 Playwright MCP**——e2e 无此依赖）                                                                                                                | override `@modelcontextprotocol/sdk: 1.32.2`（latest，4 条全覆盖且在父包 ^1.30.0 内）；备选顺手升 node-modules-inspector 2.7.0                                                                                                                                        | 重装 + node-modules-inspector 跑一次出图                        |
| i18next@25.7.4                   | 1    | server(dev) → @compodoc/compodoc（**精确钉** 25.7.4）。**修正：不在 admin 运行时链**——admin 及全部 workspace 包无 i18next 依赖，非出包面                                                                              | 随 compodoc → 2.0.0 升级（其钉 26.3.3，仍 <26.3.4，**需补 override `i18next: 26.3.4` 收尾**）；保守替代：不动 compodoc，直接 override 26.3.4 跨 exact 钉                                                                                                              | compodoc 文档生成成功                                           |
| decode-uri-component@0.2.2       | 2    | miniapp(dev) → @tarojs/cli → download-git-repo → download@7 → got@8 → cacheable-request → normalize-url → query-string@5（query-string 族旧副本）                                                                     | override `decode-uri-component: 0.5.1`（单函数微模块 API 未变；query-string@5 声明 ^0.2.0 跨 minor 线容纳）                                                                                                                                                           | 重装 + miniapp 构建冒烟                                         |
| ws@8.21.1                        | 1    | 命中份两支：**server PROD** socket.io → socket.io-adapter（真实运行时面）；admin PROD socket.io-client → engine.io-client（浏览器 bundle 走全局 WebSocket，ws 不进包）。ws@6.2.7（automator dev）不在 `>=8.0.0` range | **scoped** override `'socket.io-adapter>ws': 8.23.0` + `'engine.io-client>ws': 8.23.0`（8.23.0 树内已有副本；上游 tilde ~8.21 超范围钉但同 major 补丁线）。**勿全局 `ws:`**——会把 automator 的 ws@6 抬到 8.x，无告警收益纯增险                                        | server socket.io 网关连接冒烟（e2e 登录/推送路径）+ admin build |

**小结（28 单元）**：override 钉版（含 5 处 scoped）18 ｜ 随 compodoc 升级 3 ｜ 跨 major 需构建把关 2
｜ 接受登记 1 ｜ 不动（不在 range）其余副本。全部目标版本已核 24h 龄期（唯一刻意避开 html-minifier 5.5.2）。
**本批方法论要点：scoped override（`父包>子包`）是「多副本共存 + 单链命中」场景的标准武器，
禁全局 override 的判据是树上存在「不在 range 且跨线会断」的其他副本。**

## 3. 已接受 85 单元复核（漂移 / 可转升级）

> 2 个复核域：docs 站链（axios/vite/mermaid/dompurify/katex/lodash/lodash-es，52 单元）、
> 构建工具链与不加载链（undici/brace-expansion/sharp/esbuild/svgo/launch-editor，33 单元）。
> 复核三问：版本是否漂移、链路是否仍符合登记判据、上游是否出现「升一档即可消」的路径。

### 3.1 docs 站链复核（52 单元）

| 簇                    | 单元 | 结论                  | 动作                                                                                                                                                                                                                                                                         |
| --------------------- | ---- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| axios@1.16.0          | 20   | **可转升级**          | overrides 加 `axios: 1.21.1`（与 catalog 对齐；链路是 docs → vitepress@1.6.3 → @vueuse/integrations 的 optional peer 副本，peer 范围 `^1` 兼容；server 同版本生产在用）                                                                                                      |
| vite@5.4.19           | 11   | **3 转升级 + 8 维持** | 锁内 refresh → 5.4.21 清 3 单元（vitepress 1.6.4 的 `vite: ^5.4.14` 范围内，近零成本）；其余 8 条修复在 vite 6.4.x，vitepress 1.x 锁死 vite ^5 到不了，等 vitepress 2 stable（alpha.21，成本评估不变：文档站全量回归，但 vite 8 可复用 app 侧 vite-config）                  |
| mermaid@11.8.0        | 11   | **可转升级**          | catalog `11.8.0 → 11.16.1`（vitepress-mermaid-renderer peer `^11.0.0` 兼容）；**连带清 dompurify 5 + lodash-es 2，一批 18 单元**；成本 = 受影响图型（radar/architecture/xy/gantt/sequence/classDef）的 docs 渲染回归                                                         |
| dompurify@3.4.12      | 5    | **可转升级**          | 随 mermaid 11.16.1 自然消除（其 `dompurify: ^3.3.3` 兼容 3.4.17+）；mermaid 批次延迟时可先单独 override `^3.4.17`                                                                                                                                                            |
| lodash-es@4.17.21     | 2    | **可转升级**          | 随 mermaid 升级消失：11.16.1 的 parser 已换代 `@mermaid-js/parser ^1.2.0`，不再经 langium → chevrotain 拉 lodash-es                                                                                                                                                          |
| lodash@4.17.21（CJS） | 2    | **漂移需重审**        | 登记注释写「mermaid 子树」**与实际不符**：全仓唯一依赖方是 `@tarojs/plugin-framework-vue3@4.3.3`（miniapp Taro 构建链）。判据②实质成立（构建期执行、admin/server 产物不含），**须改写登记注释**；或 override `lodash: 4.18.1`（server 同版本在用）与 lodash-es 一并清 4 单元 |
| katex@0.16.47         | 1    | **维持接受**          | 两条消费链（mermaid 子树 + tooling/eslint-config → micromark-extension-math）都钉 `^0.16.x`，修复版 0.18.2 跨大版本无自然路径；复评触发：micromark-extension-math 或 mermaid 抬范围                                                                                          |

**注释级漂移（不改实质，随批次顺手修）**：① mermaid 实为 apps/docs **直接 dev 依赖**（catalog:）

- renderer peer，登记写的单向「renderer → mermaid」不准确，判据①不受影响；
  ② lodash CJS 链路注释错误（见上表）。

**小结（52 单元）**：维持接受 9（katex 1 + vite 8）｜漂移需重审 2（lodash CJS，实质可维持）｜
**可转升级 41**（axios override 20、mermaid 批次 18、vite refresh 3）。
「复评触发：上游发补丁」的条件已大量成熟——除 vitepress 2 未 stable 外全部有了低成本修复路径。

### 3.2 构建工具链与不加载链复核（33 单元）

| 簇                                     | 单元 | 结论           | 动作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------- | ---- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| undici@6.28.0 / 7.29.0 / 8.14.0        | 18   | **可转升级**   | 18 条通告 range **全部限定 7.x**，真正命中的只有 7.29.0；实际链是 desktop(dev) → electron → @electron/get、server(dev) → @compodoc/compodoc → cheerio、vite-config → csp-guard → cheerio 三条 dev/build 链——**登记理由「全部在 mjml 链」已失实**（server 运行时零可达已复核：生产代码无 mjml/cheerio/undici 引用，murlock dist 只 require 三个安全模块）。overrides `"undici@7.29.0": "7.30.3"`（7.x 补丁，同 major）一行清 18 单元；6.28.0/8.14.0 不在任何 range，不动                                                                                            |
| brace-expansion@1.1.16 / 2.1.2 / 5.1.0 | 5    | **漂移需重审** | 命中副本 1.1.16 + 2.1.2；登记理由「1.x/2.x 在 mjml 子树」**完全失实**——实际 1.1.16 挂 eslint@8 遗留子树 / @nestjs/cli → fork-ts-checker / murlock → del-cli（bin-only，运行期 dist 不 require）/ electron-builder / taro / spectral / obfuscator，2.1.2 挂 stylus / @swc/cli / @redocly / electron jake。全部 dev/构建链，判据②③仍成立，**重审 = 改写注释 + 转升级**：overrides `"brace-expansion@^1": "1.1.21"`、`"brace-expansion@^2": "2.1.4"`（均满足原声明 range）清 5 单元。**5.1.0（mailer 运行期 glob→minimatch 链）不在任何 range，是干净副本，不许错标** |
| sharp@0.34.5                           | 3    | **维持接受**   | 零漂移：vite-config 直连 + image-optimizer peer，仅构建期压图；0.35.6 虽已覆盖三条通告但连带整套 libvips 原生二进制替换，维持「独立批次（D 类平台产物）」判断                                                                                                                                                                                                                                                                                                                                                                                                      |
| esbuild@0.21.5 / 0.27.7 / 0.28.2       | 2    | **维持接受**   | 0.21.5（GHSA-67mh）挂 docs vite 5.4.19 + tooling unplugin + **miniapp taro（登记时没有的链，同判据②）**；0.27.7（GHSA-g7r4）全在 unplugin/vite8 构建面。本仓构建不跑长驻 dev server。可选加速：overrides `^0.27 → 0.28.2`（unplugin peer 兼容、仓内已有实例）可多清 1 条                                                                                                                                                                                                                                                                                           |
| svgo@3.3.5 / 4.0.2 / 4.1.0             | 2    | **可转升级**   | 命中仅 4.0.2（mjml → htmlnano optional peer + vite-config → image-optimizer）；overrides `"svgo@^4": "4.1.0"` 一行清 2 单元（两个 peer 声明均兼容，4.1.0 已在锁内他处存在）                                                                                                                                                                                                                                                                                                                                                                                        |
| launch-editor@2.14.1                   | 3    | **可转升级**   | 登记挂在 docs vitepress 段**但当前 vitepress 链已不含它**——实际链是根 devDep node-modules-inspector + miniapp taro → webpack-dev-server@4.15.2。overrides `"launch-editor": "2.14.2"` 清 3 单元，**重审时把这 3 条 GHSA 从 vitepress 段挪出、注明真实链**                                                                                                                                                                                                                                                                                                          |

**小结（33 单元）**：维持接受 5（sharp 3 + esbuild 2）｜漂移需重审 5（brace-expansion，
判据未失守、可转升级）｜**可转升级 23**（undici override 18、svgo 2、launch-editor 3）。

**登记簿漂移面（比预期大，实施批必须顺手改写注释）**：undici（mjml 理由失实）、
brace-expansion（归属失实）、launch-editor（登记段落错位）、lodash CJS（§3.1）四处
**理由/归属注释与锁文件现状不符**——判据结论本身都还站得住（复核全部按链路重走了一遍），
但「登记理由会过时」这件事本身就是 §6 常态化要解决的（季度对账 + 复核先删已无命中的条目）。

## 4. 执行批次划分与验收

> 依据 §2/§3 的处置结论划批。原则沿用本仓惯例：**每批独立提交 + review + 全量回归**；
> 运行期可达最先；「一行改动清一片」的 catalog 批次紧随；range 内低风险 override 打包成批；
> **跨 major 一律独立成批（可单独回退）**；登记收尾依赖修复批完成（登记的是修复后的真实余量）；
> 门禁最后落地（以清账完成态为基线初值）。
>
> 清量口径：112 欠账侧 = 批 1（3）+ 批 2（15）+ 批 3（50）+ 批 4（22）+ 批 5（3）+ 批 7 登记（18）
> +1（#333 跨批 1/批 7 双计）；85 复核侧 = 批 2（43）+ 批 6（30）+ 维持接受（14）。

### 4.1 批次总表

| 批                                | 优先级                              | 范围与动作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 清量                                                                                                                       | 验收                                                                                                                                                                                                                                                                                                                             | 风险                                                                                       |
| --------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **批 1 · 运行期可达**             | P0                                  | selective override `'glob@13.0.6': '14.0.7'`（mailer 精确声明，不碰 10.x/13.x 其他声明）；文件尾残余注释改写（glob/minimatch 两条已知残余闭环）                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 3 单元（glob #334 + #333 运行期命中；minimatch@10.2.6 运行期副本随之消失）                                                 | server build + 1064 单测 + **真实邮件渲染一封**（glob.sync 模板发现路径跨 13→14）                                                                                                                                                                                                                                                | 中                                                                                         |
| **批 2 · catalog 大杀器**         | P0                                  | catalog `node-modules-inspector 2.3.3→2.7.0`、`mermaid 11.8.0→11.16.1`；override `axios: 1.21.1`、`dompurify: 3.5.1`（mermaid 伴生，防旧解析复用——body-parser 先例）；锁内 refresh vite 5.4.19→5.4.21                                                                                                                                                                                                                                                                                                                                                                                                        | ~58 单元：inspector 15（欠账侧：hono 9 + @hono/node-server 2 + MCP SDK 4）+ mermaid 簇 20 + axios 20 + vite 3（复核侧 43） | docs build + mermaid 图型（radar/architecture/xy/gantt/sequence/classDef）回归 + inspector UI 出图 + admin/server build（axios 面）+ `pnpm -C apps/docs why dompurify` = 3.5.1                                                                                                                                                   | 低                                                                                         |
| **批 3 · range 内 override 打包** | P1                                  | 21 条 override（17 全局 + 4 scoped）：websocket-driver 0.8.3、cross-spawn 7.1.2、minimist 1.2.8、shell-quote 1.12.0、piscina 4.9.4、@xhmikosr/decompress 11.1.4、postcss 8.5.34、webpack 5.105.4（**catalog 同步 + 注释改写**）、serialize-javascript 7.1.4、terser 5.51.4、morgan 1.12.1、`js-yaml@^3.13.1` 3.15.2、smol-toml 1.9.1、`glob@10.2.6` 10.5.0、adm-zip 0.6.1、jpeg-js 0.4.4、decode-uri-component 0.5.1、@babel/core 7.29.17 ＋ scoped：`follow-redirects>debug`、`miniprogram-automator>debug` 4.4.3、`socket.io-adapter>ws`/`engine.io-client>ws` 8.23.0、`vue-command-palette>nanoid` 5.1.16 | ~50 单元                                                                                                                   | 分域清单一次过：miniapp build + 组件单测（postcss/webpack/serialize-javascript/terser/minimist 链）、server build + 单测 + compodoc 生成（piscina/@babel/debug 链）、admin build、desktop 打包冒烟 + socket.io 网关连接冒烟（ws 链）、docs build（js-yaml/nanoid 链）、`pnpm knip`（smol-toml）、release bin 干跑（cross-spawn） | 低（webpack 条目中风险：偏离 Taro 对拍版本；review 负担大可拆 Taro 链 / server 链两个 PR） |
| **批 4 · 跨 major 独立批**        | P1                                  | 三个独立提交，各自可回退：① swiper→12.1.4（唯一产物打包面）② html-minifier→5.4.2（miniapp build 挂则回退，两条转批 7 登记）③ tar→8.0.2（打包挂则 19 条整体转批 7 登记，判据②）                                                                                                                                                                                                                                                                                                                                                                                                                               | 22 单元                                                                                                                    | ① weapp + H5 双端 build + 轮播组件页面人工回归 ② miniapp build ③ desktop electron-builder 打包 + mobile-app Capacitor 构建                                                                                                                                                                                                       | 中                                                                                         |
| **批 5 · 直连升级**               | P2                                  | compodoc 1.2.1→2.0.0 + override `i18next: 26.3.4` 收尾（compodoc 2.0 钉 26.3.3 仍差一档）；保守替代：不动 compodoc、仅 i18next override                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 3 单元（picomatch@4.0.3 2 + i18next 1）                                                                                    | compodoc 生成 server API 文档成功                                                                                                                                                                                                                                                                                                | 低-中                                                                                      |
| **批 6 · 已接受项收割**           | P1                                  | override：`undici@7.29.0` 7.30.3、`svgo@^4` 4.1.0、`launch-editor` 2.14.2、`brace-expansion@^1` 1.1.21 + `@^2` 2.1.4、`lodash` 4.18.1；**同步改写登记簿四处失实注释**（undici「全在 mjml 链」、brace-expansion「mjml 子树」归属、launch-editor 段落错位、lodash CJS 归属）                                                                                                                                                                                                                                                                                                                                   | 30 单元（可转升级 23 + 漂移 7）                                                                                            | admin/desktop build、electron-builder 与 compodoc 链冒烟、miniapp 构建（lodash 链）、esbuild 可选顺手带 `^0.27→0.28.2` 多清 1 条                                                                                                                                                                                                 | 低                                                                                         |
| **批 7 · 登记收尾**               | P2                                  | auditConfig 新增分组登记 ~18 单元：decompress 4（判据②③）、wds 6 + wdm 1（判据②，复评触发=Taro 升级）、hcs 1（判据③）、git-clone 1（判据②）、glob 残余副本 1 + minimatch 残留 2（判据②③）、got 1 + phin 1（判据②）；「维持接受」14 单元注释复核（vite 8、katex、sharp、esbuild）；登记后**重跑 `pnpm audit` 生成 audit-baseline 快照（G1 初值）**；**GitHub 侧对账 dismiss**（先验证 PATCH 权限，理由映射见 §5.3）                                                                                                                                                                                           | 登记 18 + 维持确认 14                                                                                                      | `pnpm audit` 输出余量与快照一致；dismiss 后 Dependabot open 集合 = 真实欠账待上游集合                                                                                                                                                                                                                                            | 低                                                                                         |
| **批 8 · 门禁与常态化落地**       | P0（可先行开发，基线取批 7 完成态） | G1 `walnut audit:baseline` / `audit:check` bin + prepush 表 + CI 段；G2 dependency-review workflow；G3 `security:reconcile` bin；§6 三落点（治理页 + AGENTS.md 纪律条 + auditConfig 指针行）                                                                                                                                                                                                                                                                                                                                                                                                                 | 防新增（长期）                                                                                                             | 门禁红/绿演练：临时引入一个带洞旧版本，验证 `audit:check` 与 dependency-review 都会红，再回退                                                                                                                                                                                                                                    | 低                                                                                         |

### 4.2 挂账（上游跟踪，不进本轮批次）

- **vitepress 2.x stable**：vite 8 单元维持接受 + esbuild 0.21.5 + katex 范围抬升，登记里已写复评触发；
- **sharp 0.34.5→0.35.6**：独立批次（libvips/libheif/librsvg 原生二进制替换，D 类平台产物）；
- **hbs**：代码级独立任务（评估移除 `main.ts` 的 `setViewEngine('hbs')`，验收 = 邮件发送 E2E + 1064 单测）；
- **wds/wdm 4.x 无补丁**：等 Taro 官方升 wds5+（批 7 登记的复评触发即此）；
- **tar override 的退役**：electron-builder / @capacitor/cli 未来升级后核对新声明范围，解除 override 回归正常解析。

### 4.3 完成判定

批 8 完成后跑一轮完整 `pnpm prepush` + `pnpm audit` + GitHub 侧复核，同时满足：
① `audit:check` 绿（当前命中 ⊆ 快照）；② 快照条数 = 批 7 登记余量，且每条有指针；
③ Dependabot open alerts = 「真实可达待上游」集合（vitepress/sharp/hbs/wds 族 + 未来新告警）；
④ 治理页与 AGENTS.md 纪律条已合入。此后新告警按治理页三档处置走，进入常态节奏。

**待主人验证清单（非阻塞，观察到即记录；均已在对应批次做过程序化验收）**：

- **邮件投递**：批 1 的 glob 13→14 后真实发信一封（HandlebarsAdapter 的模板发现路径）；
- **mermaid 图型视觉**：批 2 后 docs 站 radar / architecture / xy / gantt / sequence / classDef 渲染；
- **swiper H5 轮播视觉**：批 4a 的 swiper 12.1.4 在 miniapp H5 轮播页的实际表现；
- **html-minifier ESM 潜在雷**：批 4b 的 5.5.1 在 miniapp 构建中若报 ESM-only 错误，回退转登记；
- **NSIS 安装冒烟**：批 4c 的 tar 8.0.2 打出的 desktop 安装包安装 / 卸载一次。

## 5. pnpm 安全策略与门禁（防新增）

> 目标：清账之后让「新增带洞依赖」在**当次 PR / 当次 push** 就红，而不是等下一轮
> Dependabot 扫描再积 207 条。以下按「闸的层级」排列，全部是实施批的待办。

### 5.1 G1：`walnut audit:check` 快照门禁（prepush + CI）

**形态**：tooling/scripts 新增两个 bin（`.ts`，Node 原生类型剥离执行，纪律 10）：

- `pnpm walnut audit:baseline` —— 跑 `pnpm audit --json`，把当前**预期存留**的
  `(GHSA, pkg)` 集合写入快照文件（建议 `tooling/scripts/src/ci/audit-baseline.json`，
  每条带 reason 指针：指向 auditConfig 条目、文件尾残余注释、或实施批的处置决定）；
- `pnpm walnut audit:check` —— 重跑 audit，做**集合比较**：当前命中集合 ⊆ 快照 ⇒ 绿；
  出现快照外的新 `(GHSA, pkg)` ⇒ 红（报出新增条目 + 所属链路）。

**为什么用快照对比而不是 `--audit-level high`**：清账完成前 `pnpm audit` 全量是红的
（基线 84 high + 9 critical），直接按阈值设闸会把存量怼在每次 push 上，闸会立刻被
「豁免到看不出来」——快照对比让「**只减不增**」从第一天就可执行，存量清一条删一条快照，
删快照必须带理由，进度天然可见。

**挂载点**：`tooling/scripts/src/ci/prepush.ts` 门禁表加一段（门禁表只有这一处，纪律 2）；
CI 全量 job 同款命令。执行成本：一次 `pnpm audit --json` 秒级，可进 prepush。

**与 auditConfig 的关系**：auditConfig 负责让「已判不可达」的条目**不进** audit 输出；
快照负责兜住「真实可达但暂未修」的存量。两层互补，互不替代。

### 5.2 G2：PR 增量闸 `dependency-review`（GitHub 原生）

`.github/workflows/` 增加 dependency-review 步骤：PR 触发，对比前后依赖 diff，
`fail-on-severity: high`（critical/high 拉新即红）。它只看**新增**，零基线维护，
和 G1 互补：G1 管仓库全量快照（防存量回潮、防新人绕过 PR），G2 管 PR 增量（评审时可见）。

> 注意：workflow 里照旧**不许把 secrets 写进 step/job 的 `if`**（env-management.md 的教训）；
> 该 action 不需要 secrets。示例 YAML 从简，禁止正文出现原始插值表达式（VitePress 会炸）。

### 5.3 G3：GitHub 告警对账 SOP（dismiss 流程）

- **节律**：每季度一次 + 大升级批次后追加一次；方法即 §0.2（实施批固化成
  `pnpm walnut security:reconcile`：拉 open alerts → 与 auditConfig + audit-baseline
  对账 → 输出「可 dismiss / 应 reopen / 新增欠账」三张清单）。
- **dismiss 动作**：`PATCH /repos/{owner}/{repo}/dependabot/alerts/{number}`，
  `state: dismissed`，理由映射：判据③（装了不加载）→ `not_used`；判据①②
  （仅 docs 站 / 仅构建期）→ `tolerable_risk`；`dismiss_comment` 必须写
  auditConfig 条目或残余注释的**指针**（不许只写「accepted」）。
- **权限注意**：dismiss 需要 `security_events` 级权限；本地 git credential 的 PAT 实测
  GET 可用，PATCH 权限实施批先验证，不行就换 `gh auth login` 后用 `gh api`。
- **取舍**：dismiss 后默认视图不再显示（要 filter 才能看 dismissed），换来的是
  看板上剩下的都是真欠账、新告警可辨识；随时可 reopen，理由留痕在告警上。**建议 dismiss**。

### 5.4 G4：Dependabot version-update PR —— **不开**（取舍记录）

现状没有 `.github/dependabot.yml`（只有 alerts，来自 repo settings）。评估过打开
version updates（自动升级 PR），结论**不开**：本仓升级节奏是 catalog + 人工批次 +
`minimumReleaseAge` 24h 龄期 + 批次验收（见 §1.1），自动 PR 会绕过这套验收语义；
批量自动 PR 也会冲掉 overrides 钉版（它的 PR 只动 package.json）。防新增靠 G1/G2，
存量清理靠 §4 的人工批次。若未来想开，只对 `minor/patch` + 分组 + 低频（weekly）试探。

### 5.5 既有策略的运维口径（写进治理页，防退化）

- `minimumReleaseAge: 1440` 的 exclude **加条目必须带理由**（现有 Babel 条目是范式）；
- `auditConfig.ignoreGhsas` 的登记判据照抄文件头：①仅 docs 站 ②仅构建期 ③装了不加载，
  **真实可达不许登记**；「真实可达且处置不了」走文件尾**残余注释**显式留痕
  （glob/minimatch/hbs 三条是范式），让它们持续出现在 audit 输出里；
- 复评触发照抄现有注释：docs 站升级批次 / 对应上游发补丁 / 季度 audit 基线复核
  （**复核先删已无命中的登记条目再重跑**）。

## 6. 范式常态化（落实 MD）

> 原则：判据进文档站（参考型内容，不设预算），AGENTS.md 只留一行纪律 + 指针
> （AGENTS.md 是预算文件，别把细则吸回去）。以下三个落点都是实施批的待办。

### 6.1 落点一：新治理页 `apps/docs/src/zh-CN/content/monorepo/dependency-security.md`

结构草案（实施批落地，纳入侧边栏「架构」段）：

1. **三档处置判据**（本计划的灵魂，全文照抄此处）：
   - **档一 · 升级**：semver 兼容范围内有补丁 → 改 catalog / 直连依赖声明。第一选择。
   - **档二 · override 钉版**：消费者声明的范围允许补丁版但锁文件冻结在旧解析、
     或需要跨 consumer 统一副本 → `overrides:` 钉版。**每条必须四件套**：
     链路上下文（谁拉的、哪条边）+ GHSA 引用 + 钉版理由（为什么是这个版本、为什么不跨 major）
     - 验收标准（跑什么能证明没坏）。跨 major 的钉版必须真实构建验证（simple-git 4.x 先例）。
   - **档三 · 接受登记**：满足判据①②③之一才允许进 `auditConfig.ignoreGhsas`（每条带注释）；
     真实可达且处置不了的进**残余注释**显式留痕。禁止「嫌吵就 ignore」。
2. **处置决策树**：命中告警 → 查链路（`pnpm -C <importer> why` / 锁文件）→ 判可达性 →
   可达走档一/二 → 不可达走档三 → 无补丁走「换包/升父包/等上游」三选一并留痕。
3. **门禁清单**：§5 的 G1-G4 一览 + 何时会红 + 红了怎么办。
4. **GitHub 侧对账 SOP**：§0.2 方法 + §5.3 dismiss 理由映射。
5. **本仓案例索引**：overrides 15 条先例、残余 3 条、本轮 207 清账的关键判例（抽 5-8 条）。

### 6.2 落点二：根 `AGENTS.md` 关键纪律 +1 条（文案草案）

> 13. **依赖安全三档处置**：漏洞告警按「升级（catalog）→ override 钉版 → 接受登记
>     （auditConfig 判据）」三档走，判据与门禁见文档站 dependency-security 页；不许绕过
>     `audit:check` 快照闸新增欠账（prepush / CI 各一道）。

预算影响：AGENTS.md 以预算表口径（UTF-16 码元）实测 7 713 / 8 700（2026-12-04 读数，89%），
新增约 130 字符后仍在预算内，**无需调 `maxChars`**；若实施时贴近上限，按机制把
`check-doc-budgets.ts` 的 `maxChars` 微调并更新 `why`（改预算表就是改门禁，要写凭什么）。

### 6.3 落点三：pnpm-workspace.yaml 注释头模板（轻量）

`overrides:` 与 `auditConfig:` 两段已有注释范式，补一行「处置判据见文档站
dependency-security 页」的指针即可，不重复正文（单一真源）。

## 7. 风险与边界

- **本计划不动代码**：§2-§4 全部是实施批动作；本文只新增文档与门禁设计。
- **minimumReleaseAge 影响**：所有「升级 → 目标版本」必须发布满 24h，否则解析不到
  （现有 exclude 只有 Babel 一条，别轻易加）。
- **多副本共存**：同包多 major 时处置逐副本判 `vulnerable_range` 命中，防止「升了 catalog
  却没升到真实命中链」——这正是 overrides 注释里 body-parser 先例写过的坑。
- **dismiss 的不可逆错觉**：dismiss ≠ 修复，告警可随时 reopen；季度对账保证不漂移。
- **计数会腐烂**：本文所有读数以「2026-12-04 基线」为准，实施后以门禁输出为准，
  不在常驻文件里抄读数。

## 附录 A：对账命令清单（2026-12-04 实测可用）

```bash
# 1. 抓取（page 参数不支持，用 Link 头游标；认证走 git credential store 的 PAT）
CRED=$(printf "protocol=https\nhost=github.com\n\n" | git credential fill | grep '^password=' | cut -d= -f2)
URL="https://api.github.com/repos/walnut-admin/walnut-admin/dependabot/alerts?state=open&per_page=100"
while [ -n "$URL" ]; do
  curl -s -D hdr.txt -H "Authorization: Bearer $CRED" "$URL" -o alerts.json
  URL=$(grep -i '^link:' hdr.txt | grep -o '<[^>]*>; rel="next"' | sed 's/<\([^>]*\)>.*/\1/')
done

# 2. 对账（提取 auditConfig 登记的 GHSA，与 alerts 求交；键 = pkg + GHSA）
grep -oE 'GHSA-[a-z0-9-]+' pnpm-workspace.yaml | sort -u

# 3. pnpm 侧基线
pnpm audit --json

# 4. 链路核查（workspace 任一 importer）
pnpm -C apps/server why <pkg> --depth Infinity

# 5. dismiss（PATCH 权限待实施批验证；理由映射见 §5.3）
# gh api --method PATCH /repos/walnut-admin/walnut-admin/dependabot/alerts/<n> \
#   -f state=dismissed -f dismissed_reason=not_used -f dismissed_comment="见 auditConfig：<条目指针>"
```

## 附录 B：分析期数据文件（临时目录，不入库）

抓取与分析脚本/中间数据在 `%TEMP%\dependabot-triage\`（raw 分页 JSON、units.json、
versions.json、crossref 结果、pnpm-audit.json）。实施批复跑 §0.2 方法即可再生，
不作为长期资产维护。
