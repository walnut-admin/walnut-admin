---
docType: testing
owner: testing
---

# 性能测试：Lighthouse 与 Perf Kit

> **读这一页能回答**：Lighthouse 与 Rolldown Perf Kit 各回答什么问题；本仓怎么组合做页面性能基线、首屏 JS 归因与生产 field 诊断；本地要准备什么；一次实测看到了什么、还缺什么。
> **口径边界**：本页是测试章节的工具观测与工作流说明，不是 ADR，不改变 CI 门禁；命令参数与版本以当前上游和仓库为准。验收报告只存于本机 ignored 产物目录，不作为文档依赖。

## 结论先行

- **Lighthouse 测「页面表现」**：在本地生产构建 + 真实本地后端/同源代理上，用移动档模拟节流看 Performance、FCP/LCP/TBT/CLS、请求数与传输量，用于可重复的页面级 Web Vitals 基线。
- **Rolldown Perf Kit 测「为什么」**：`lab` 扫本地 `dist` 的首屏 JS，提供 coverage / leads / parity 等归因信息；`field` 附着已运行的 Chrome（可带已登录 profile），对真实站点做 field 诊断。它不是 Lighthouse 的替代，也不产出 Lighthouse 分数。
- **推荐组合**：Lighthouse 看结果，Perf Kit 看原因；同环境、同档位、同登录态、多次取中位数。生产 field 只作真实环境参考，不与本地 lab 数字直接比较。
- **先本地按需，不阻塞 CI**：需要 Chrome、真实后端/代理/数据库与数据，TBT/CLS 噪声明显；仓库也尚未固化 Lighthouse 入口。先形成 opt-in 的本地流程，待运行面稳定后再评估非阻塞趋势。

## 工具定位对比

| 维度       | Lighthouse                                               | Rolldown Perf Kit                                                                                         |
| ---------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 定位       | 页面级 Web Vitals / 体验基线                             | 构建与运行时归因（首屏 JS、coverage/leads/parity、阶段耗时）                                              |
| 被测对象   | 本地生产构建，经同源代理访问真实本地后端；也可测公开 URL | `lab`：本地 `dist`/app，自带静态服务器与 headless Chrome；`field`：真实站点，附着运行中 Chrome 的 profile |
| 主要输出   | Performance 分数、FCP/LCP/TBT/CLS、请求/传输、审计指标   | `lab`：coverage、leads、parity、verdict；`field`：runtime metrics、coverage、profile、资源瀑布            |
| 登录态     | 默认测公开页；登录后页需程序化真实登录 user flow         | `field` 可用运行中 profile 的登录态；`lab` 无 URL/代理/登录参数                                           |
| 最适合回答 | 页面首访是否变差、关键体验指标变化多少                   | 哪些首屏 JS 不必要、哪个阶段/请求拖慢 FCP/LCP、两个本地构建是否配对变化                                   |
| 不负责     | 解释某个 chunk 为何进入首屏（需构建分析配合）            | 给页面体验打分、替代生产 RUM、把仿真当生产                                                                |

两者不是替代关系：Lighthouse 观察到变化后，Perf Kit / bundle 分析用于找原因；没有可用的 lab 环境时，Perf Kit 的生产 field 只提供真实单机观测，不能证明某个构建改动的因果。

## 本仓推荐工作流

### 1. Lighthouse 建本地页面基线

- **范围**：先从 `/auth` 等公开、可重复的页面开始；登录后页面另行测量。未实现 user flow 前，不把登录后页面写成 Lighthouse 已覆盖。
- **环境固定**：同一构建、同一套本地后端/代理/PG/Redis/数据、同一 Chrome 与宿主负载；冷缓存、移动档模拟节流。
- **多次取中位数**：一次观测用了 5 次（Lighthouse 默认移动档）。保留每次原始值和中位数，不用单次 TBT 做小阈值判断；同机重复运行的 TBT 波动可能很大，CLS 也可能因首屏动态弹层呈双峰。
- **记录口径**：commit、构建、工具/Chrome 版本、移动档/节流/冷缓存、登录态、人机验证条件与运行次数。数字只代表该次观测，不是产品承诺。

### 2. Perf Kit 做原因归因（按需）

- **`lab` 看首屏 JS**：针对本地 `dist` 看首屏加载与执行、coverage / leads，以及 anchor/current 两个本地构建的 parity。它适合回答「这段代码是否在首屏被不必要地下载/执行」，不负责页面体验打分。按上游 playbook 的方法要求，完整扫描至少要有 3 次运行且 FCP/LCP 都被采到；变化需超过噪声，最后用 parity 对原始构建；该流程在本仓尚未跑通。
- **本仓限制**：`lab` 只接受本地 `app`/`dist`，自带静态服务器不提供 URL、API 代理或登录参数，`/api/*` 请求会 404。admin 登录页依赖真实 API、签名与 CAP，因此不能把这种环境下的 lab 首屏数字当作真实登录页结果；要先补齐代理与登录能力，再形成 lab 结论。
- **构建分析**：现有构建没有 `.vite/manifest.json`，chunk 归因需要额外的构建分析或与构建匹配的映射；临时 source map/report 不进入发布产物。已有首屏载荷预算（`pnpm walnut check:bundle-budget`，见 [CI/CD](/content/monorepo/ci-cd)）是静态体积门禁，与运行时归因互补，不互相替代。
- **生产 `field`**：用普通 Chrome 的独立 profile 附着 CDP，只做页面导航观测，看真实站点的 FCP/LCP、关键资源与阶段时间。`field` 没有 parity，也不产出 lab 的 `verdict` / OPEN / UNKNOWN；即使数据 valid，也不能写成配对 A/B 通过。先验证 LCP 元素是否为真实页面内容。
- **先决定要不要跑**：目标只是页面有没有变慢，先跑 Lighthouse；要做本地构建的前后配对，优先 lab（前提是环境可用）；只有需要已部署站点的真实网络/运行环境信息时才用 field 补充。

### 3. 两者对齐做一次前后对比

1. 固定环境与档位，基线先跑多次记中位数，再改一个变量。
2. 改后用同一 Lighthouse 配置复测同页，看 FCP/LCP/TBT/CLS、请求与传输是否超出噪声；不跨环境、跨档位，也不拿本地 lab 与生产 field 对比。
3. 有变化时，用 Perf Kit lab 或 bundle 分析定位首屏 JS 与依赖，解释「为什么变」；能跑 lab 的话，配对对比同时看 FCP/LCP 与 parity，不遮罩差异、不只看体积。
4. 需要真实用户结论时，补生产 RUM / Web Vitals；field 单机观测不能代表真实设备、网络与用户分布。

## 本地运行前置与复现步骤

### 前置

- **仓库与浏览器**：Node >= 24.24.0、pnpm >= 12.30.1（以 `package.json` 的 engines 为准）；本机可用 Chrome 稳定版。一次观测的组合为 Node 24.24.0、pnpm 12.30.1、Chrome 159、Lighthouse 13.9.1、Perf Kit 0.1.0。后两者经 `pnpm dlx` 临时使用，不写入项目依赖/锁文件；版本以上游当前发布为准（Perf Kit 上游要求 Node 22+）。
- **构建与后端**：`pnpm --filter @walnut/admin build` 产出 `apps/admin/dist`；`pnpm --filter @walnut/server build:stage` 产出后端 stage 构建。后端从 `apps/server/` 以 stage 环境启动，准备本地 PostgreSQL、Redis 与相应 env（如 `.env.stage`，由本地环境管理解密/放置，不入库、不写进文档）；`/health/ready` 应显示 PG/Redis 均 up。env 来源见 [环境管理](/content/monorepo/env-management)；数据栈、端口和账号应使用专用测试/隔离数据。
- **同源静态代理（4173，模拟生产）**：不要用 Vite dev server（3100）做性能基线；需要 4173 端口的静态代理伺服 `apps/admin/dist`，行为对齐生产 nginx（参考 `deploy/nginx/frontend-server.conf` 与 `deploy/nginx/conf.d/frontend.conf`）：
  - 带 hash 的 `/static/` 资源返回 `Cache-Control: public, max-age=31536000, immutable`；HTML 与稳定名资源不加显式 `Cache-Control`。
  - 优先返回预压缩 `.br`（其次 `.gz`），设置 `Content-Encoding` 与 `Vary: Accept-Encoding`；无扩展名路由回退 `index.html`。
  - `/api/*` 转发到 `http://127.0.0.1:3001/w/v1/*`；`/socket/*` 转发到 `http://127.0.0.1:3002/walnut-path/*`（含 WebSocket upgrade）。
- **不要拿 E2E 静态代理替代**：`apps/e2e/scripts/static-server.ts` 面向 `dist-staging`，无压缩且缓存头策略不同；它与本页的生产缓存/压缩模拟不是同一口径，同一 4173 端口也不要并发占用。
- **仓库现状**：这次本地静态代理与后端启动辅助脚本在 ignored 目录中，仓库尚未把 Lighthouse 或这个代理固化为 perf 命令；下面给的是已跑通流程的前置与命令形态，不是可直接引用的仓库级脚本。

### 步骤

1. **构建与起栈**：构建 admin 与 server stage；准备本地 PG/Redis 与 env；启动后端（本地 API 3001、socket 3002）和 4173 生产同形静态代理；确认 `/health/ready` 正常、`http://127.0.0.1:4173/auth` 返回 200，并抽查带 hash 的 JS 返回预期 `Content-Encoding` 与 `Cache-Control`。
2. **跑本地 Lighthouse**：进入**仓库外**的临时目录运行，输出到仓库外或 ignored 目录；冷缓存、移动档、仅 `performance`，重复多次并汇总每次与中位数。Chrome 未被自动定位时，设置 `CHROME_PATH` 指向本机 Chrome 可执行文件。命令形态：

   ```bash
   # 先进仓库外临时目录；输出也放仓库外或 ignored 目录
   LH_RUN="$HOME/lh-run"
   LH_OUT="$HOME/lh-out"
   mkdir -p "$LH_RUN" "$LH_OUT"
   cd "$LH_RUN"
   pnpm dlx lighthouse "http://127.0.0.1:4173/auth" \
     --only-categories=performance \
     --output=json --output=html \
     --output-path="$LH_OUT/auth-mobile-run1" \
     --chrome-flags="--headless=new --no-sandbox --disable-gpu"
   ```

   上面是 bash 形态（Windows PowerShell 可按同参数改写）；PowerShell 下若 `pnpm.ps1` 被执行策略拦截，改用 `pnpm.cmd`。重复时将输出文件名换成 `run2`、`run3` 等。

3. **登录后页面（需 user flow，本仓尚未固化）**：用 Puppeteer/Playwright 的持久浏览器 context 以真实 UI 走完登录（含 CAP/MFA，用专用测试账号），再在已登录 context 上执行 Lighthouse user flow 的测量导航或等效 Web Vitals 采集。不要用 `--extra-headers` 带 Cookie 伪造登录态（原因见下节）。
4. **Perf Kit `lab`（本地首屏归因）**：入口是 `pnpm dlx @rolldown/perf-kit`，不加入项目依赖；`lab` 目标只接受本地 app / dist。先 `pnpm dlx @rolldown/perf-kit --help` 确认当前版本的子命令与参数，并确认环境已有可用的 API 代理/登录条件。这次观测没有形成本仓 lab 基线，因此不把未验证的固定 lab 子命令写成仓库入口。
5. **Perf Kit `field`（生产诊断）**：用独立 `--user-data-dir` 启动**普通 Chrome**（非无头）并开启远程调试端口；不要附着用户个人 Chrome。按上游契约准备本机 ignored 的 field 配置（绝对 URL + variants；不要把 Cookie/登录态提交进仓库），先用 `--help` 确认参数；只有匿名页且需要控制副作用时保持未登录，登录后页面用专用测试账号在隔离 profile 预登录再附着。

   ```bash
   # 在仓库根；FIELD_CONFIG 指向本机 ignored 的 field 配置，FIELD_OUT 指向 ignored 输出目录
   pnpm dlx @rolldown/perf-kit --help
   pnpm dlx @rolldown/perf-kit field \
     --config "$FIELD_CONFIG" \
     --cdp-port 9333 \
     --runs 3 --diagnose 1 --cut lcp \
     --out "$FIELD_OUT"
   ```

6. **记录与清理**：保存每次原始结果、中位数、环境/版本/设置与限制说明；输出只留仓库外或 ignored 目录，不提交报告、Cookie 或含登录态的配置。结束后停止本地后端、静态代理与独立 Chrome profile，不触碰用户个人 Chrome。

## 一次观测摘要（仅记录，不是承诺）

> 两次观测的环境与口径不同，**不能横向比较谁更快**。Lighthouse 是本地模拟节流，Perf Kit 是生产站点上的普通 Chrome field 采样。

### 本地 Lighthouse：`/auth`，移动档

- 环境：本地生产构建 `apps/admin/dist` + 本地 stage 后端 + 本地同源静态代理（模拟生产缓存/压缩头）；冷缓存、未登录、新设备首访。
- 设置：移动档 `simulate` 节流，5 次取中位数，仅 `performance` 类别。

| 指标        |                   中位数 |
| ----------- | -----------------------: |
| Performance |                     0.77 |
| FCP         |                  1.208 s |
| LCP         |                  1.508 s |
| TBT         |                   744 ms |
| CLS         |                   0.0975 |
| 传输 / 请求 | 约 873,524 B / 40 个请求 |

- 同次 5 次主表的 TBT 在 599–876 ms 之间，另一次同参数诊断重跑约 1354 ms；CLS 也出现过 0.0342 / 0.0975 两档。TBT/CLS 波动明显，中位数与同环境相对比较更可靠。
- 该次为**新设备首访**，首屏成本包含 CAP 人机验证；不等于受信任回访设备。
- **LCP 元素字段的口径**：这次 Lighthouse 13.9.1 的 `/auth` 报告只开启 `performance` 类别；JSON 的 `audits` 没有 `largest-contentful-paint-element` 字段，其中与 LCP 对应的字段包括 `largest-contentful-paint`（指标值）、`lcp-breakdown-insight`（分阶段耗时表）和 `lcp-discovery-insight`（发现性检查），这些结果不含元素节点或选择器。
- 该版本的 `lcp-breakdown-insight` 在审计元数据中声明替代 `largest-contentful-paint-element`。这是这次报告/该版本的字段情况；其他版本、类别或配置是否给出独立的 LCP 元素审计字段，以实际报告与官方文档为准，不能据此断言 Lighthouse 不提供 LCP 元素审计。
- 本页的启动壳 Logo 候选来自同页 Playwright（未节流桌面）补充诊断，不是这次 Lighthouse JSON 的原生结论。

### 生产 Perf Kit `field`：`/auth`

- 环境：生产演示站点的 `/auth`，普通 Chrome（独立 profile、未登录），通过 CDP 附着运行中的 Chrome；`field` 只导航，不做点击/输入/提交。
- 结果：3 次有效运行，FCP 中位 372 ms、LCP 中位 1592 ms、传输约 873 KB（873,205 B）、118 个 JS 请求；页面最终挂载出真实登录页（可见输入框与登录按钮）。
- LCP：3/3 为 `img.app-loading-logo`（启动壳 Logo，`detached: true`）。Vue 挂载后该元素不再位于 DOM，但 LCP 记录仍是它；过滤启动壳后工具报 `INVALID: no LCP outside the ignored region`，不能把 `ignoreLcp` 当作绕过方式。
- 有效性：3/3 valid 只表示采集有效，**不是 parity 通过**；`field` 无 parity / verdict，也不产出 OPEN / UNKNOWN。
- 无头 Chrome 结果无效：生产风控返回 40608 并落到 `/not-allowed?type=notAllowed`；`field` 不提供自定义 UA 覆盖，所以生产测量须用普通 Chrome。该次只做匿名页面观测，未登录、未提交表单。

## 当前限制与何时重访

### 当前限制

**Lighthouse**

- 仓库没有固化的 `lighthouse` 命令。当前在 workspace 内直接 `pnpm dlx lighthouse` 会被 `pnpm-workspace.yaml` 的供应链策略 `trustPolicy: no-downgrade` 拦截（某些传递依赖触发高风险降级）；这次是在仓库外临时目录运行同一 CLI 才成功。固化为仓库命令前须按依赖安全三档处置解决策略问题，不能关闭策略，也不能把仓库外命令写成固定 npm script。
- 只有公开 `/auth` 的 Lighthouse 数据。登录后页面不能靠复制 Cookie / `--extra-headers` 复用：访问令牌只在内存、sessionKey 只在 sessionStorage、设备签名私钥在 IndexedDB 且不可导出；仅带 Cookie 的新上下文实测无法启动（缺本机签名密钥）。需要 Lighthouse user flow（持久浏览器 context 中先跑真实 UI 登录，再执行测量导航）或等效方案。
- 本地静态代理与后端启动辅助脚本是这次观测的 ignored 本地辅助，不是仓库固定入口；本地代理不等于生产 CDN，E2E 静态代理也不等于生产缓存/压缩模拟。
- 移动档数字来自模拟节流；TBT/CLS 噪声大，不能作为小阈值阻塞门禁；本地模拟数字不是生产 RUM / field 数据。

**Perf Kit**

- 实验 CLI：`lab` 无 URL/代理/登录参数，不能直接测生产，也不能在无代理时等价测本仓依赖 API 的登录页；`field` 只导航，不做交互流程，不能替代 user flow。
- `field` 无 parity/verdict；LCP 可能采到启动壳等已脱离 DOM 的元素；`ignoreLcp` 不会重新触发更小的 LCP 候选。
- 生产 headless 被 40608 风控拦；普通 Chrome 可跑，但这次 LCP 仍是启动壳 Logo。已登录页面的 field 需要专用测试账号 + 隔离 profile 预登录，再 CDP 附着；这次未做。
- 生产 field 只记录单机、单 profile 的一次观测；不是 RUM，也不是本地构建配对证据。

### 何时重访

- **启动壳或登录页最大内容元素变化后**：页面 owner 弱化/延后/去掉启动壳，让真实登录内容成为可见最大内容元素；部署后用同一普通 Chrome field 配置复测，检查 LCP 元素不再是 `img.app-loading-logo`、`detached` 为 false，并确认 FCP/LCP 在全部运行中都被采到。
- **lab 能力补齐后**：Perf Kit lab 增加本地 API 代理/登录参数，或本仓为 lab 准备好真实后端/代理的隔离环境，且启动壳 LCP 问题解决；再补 lab 的首屏 JS coverage/leads 与配对 parity，作为本地构建前后对比证据。
- **要测登录后页面的 field 时**：准备专用测试账号与独立 profile，在普通 Chrome 中预登录后附着 CDP；先确认只读、无业务写入副作用，再核对最终 URL、页面内容与 LCP 元素。
- **Lighthouse 要覆盖登录后页面时**：落地持久 context + 真实 UI 登录的 user flow（Puppeteer/Playwright 按官方能力实现），再测测量导航；不要用 Cookie 头伪造。
- **工具更新或策略问题解决后**：阅读上游当前文档/包内 AGENTS（URL/代理/登录能力、field parity/verdict、版本契约变化），再评估是否固化为仓库 opt-in 命令、是否进入非阻塞定时趋势；依赖策略问题解决后再谈固定入口。
- **需要代表真实用户时**：接入生产 RUM / Web Vitals 并按真实用户口径评估；field 单机观测只作诊断线索。

## 相关

[测试总览](/content/testing/) ｜ [E2E 测试](/content/testing/e2e-testing) ｜ [验证证据地图与复现手册](/content/testing/verification-evidence) ｜ [真机与真实运行时验证](/content/testing/real-device) ｜ [CI/CD 与首屏载荷预算](/content/monorepo/ci-cd) ｜ [依赖安全](/content/dependencies/security/)

**上游参考**：[Rolldown Perf Kit](https://rolldown.rs/in-depth/perf-kit) ｜ [VoidZero Performance Playbook](https://perf.voidzero.dev/) ｜ [Lighthouse 文档](https://developer.chrome.com/docs/lighthouse/overview)
