# 开源自托管反滥用方案调研（2026-12-20）：Cap / Anubis / ALTCHA / mCaptcha / CrowdSec / WAF

> **定位**：用户明确**不做云端第三方**（WAF / DataDome / Akamai / HUMAN / Kasada / 云验证码等）；本文评估**开源且可自托管**的
> 反滥用 / 人机验证 / WAF / 风险检测选项，结合现有 **cap.js**（自托管 CAP）说明「开源自托管优先」原则、成本、运维、误杀、数据主权与合规。
> 配套计划见 [P1/P2 与长期路线 §4](../plans/request-signing-p1-p2-longterm-plan.md#self-hosted)。
> **状态**：**调研 / P2 评估；本轮不接入任何新组件**。**不是必选**；没有真实滥用数据时不应叠新栈。
> **方法**：基于截至 2026-12-20 可公开访问的仓库 README / 许可证 / 官方文档 / 检索快照整理；**未部署、未压测、未做误杀评估**；
> 许可证、版本、功能与维护状态在实施前必须再次核实。本文不复制任何第三方代码。
>
> **相关**：[请求签名与反爬行业调研（2026-12-19）](./request-signing-and-anti-abuse-research-2026-12-19.md) ｜
> [Cap.js 简易人机验证](../shared/capjs.md) ｜ [设备与请求安全](../backend/permissions/request-security.md) ｜
> [请求签名加固计划](../plans/request-signing-hardening-plan.md) ｜ [ADR 0054](../adr/0054-request-signing-hardening-v2-and-device-proof.md)
>
> **特别声明**：本文只评估**开源、可自托管**的项目；**不评估、不推荐任何云端 WAF / Bot Management / 云验证码**（用户已明确不做）。

## 0. 结论速览

1. **「自托管优先」已有基准**：本仓现有 CAP 就是自托管 **cap.js**（`tiagozip/cap`，Apache-2.0；widget 与 WASM 求解器都随站点静态资源发布、
   不依赖 CDN；小程序有 `cap-wx` / WXWebAssembly 适配）。所以新增反滥用组件的默认原则是：**能在自有基础设施闭环 → 不把请求 / 设备 / 行为数据交给第三方**。
2. **没有「开源版 Cloudflare Bot Management」**：开源世界能提供的是**按层的能力**——PoW / 人机验证、HTTP WAF 规则、日志 / 行为检测与封禁；
   没有成熟的、可直接替代商业 Bot Management（ML、TLS 指纹、全局信誉、持续运营）的「一个项目」。应当**按层选一个组件**，而不是堆栈。
3. **候选**（全部为实际存在、活跃维护的开源项目；许可证 / 能力需实施前核实）：
   - **人机验证 / PoW**：**Cap（已在用）**、**Anubis**（MIT，PoW 反代，偏公共只读页 / 爬虫）、**ALTCHA**（MIT 开源核心，PoW CAPTCHA）、
     **mCaptcha**（AGPL-3.0 核心，PoW CAPTCHA）；
   - **WAF / 规则**：**OWASP Coraza**（Apache-2.0，兼容 ModSecurity / OWASP CRS）、**ModSecurity + OWASP CRS**（Apache-2.0）、
     **BunkerWeb**（AGPL-3.0，Nginx + ModSecurity / CRS + 可选 CrowdSec 的一体化）、**SafeLine**（GPL-3.0 社区版，长亭，Docker 可视化 WAF）；
   - **日志驱动的检测 / 封禁**：**CrowdSec**（MIT Security Engine，本地 LAPI + bouncer；可与 Nginx / Traefik 集成；**社区 blocklist / Central API 默认不启用 / 关闭**以保持数据主权）；
   - **不纳入**：**FingerprintJS OSS 从 4.x 起是 BSL 1.1（source-available；生产用需商业许可）**，不是 OSI 开源，且指纹是隐私敏感信号、不是身份 → 不把指纹当身份，不列入自托管开源评估。
4. **建议的评估顺序**：先量滥用数据 → 用足现有 Cap + Risk + Device + 限流 → 公共只读页被爬再 PoC **Anubis** → HTTP 攻击 / 异常请求上
   **ModSecurity + CRS** 或 **Coraza** / **BunkerWeb**（按栈选一，先 log-only）→ 登录 / 注册仍不足再评估 **ALTCHA / mCaptcha** →
   有 on-call / 规则运营能力再看 **CrowdSec**（仅本地决策）。
5. **自托管 ≠ 免费 / 零合规**：要付 CPU / 内存 / Redis / 存储 / HA / 备份 / 升级 / 值班 / 规则与 challenge 调优 / 误杀处理 / 用户支持；
   仍要做隐私告知、最小化采集、日志留存、AGPL / GPL 合规评估；PoW 可能影响无障碍 / 低端设备 / 非浏览器客户端；WAF 规则可能误伤正常请求。
6. **不做什么**：云 WAF / 云 CAP / 云 bot management（明确不做）；指纹身份；白盒 / VM；不与第三方共享请求 / 设备数据；
   不在同一个登录链叠多套 PoW / CAPTCHA；不把 CAP / WAF 说成「彻底防爬」。
7. **阶段**：P2，**有真实滥用且现有层不足**才立项；先 PoC / observe → 小流量 enforce；每层一个组件、有 owner / SLO / 回滚 / 下线方案。

## 1. 原则与现有基线：自托管 CAP（cap.js）

### 1.1 用户已明确的边界

- **不做云端第三方**：Cloudflare（WAF / Bot Management / Turnstile）、Akamai、DataDome、HUMAN、Kasada、云验证码等**不评估、不接入、不采购**。
- **可以评估**：开源且可自托管的组件（本页）。
- 目标不是「抄大厂」，而是在**自有基础设施**内提高自动化成本、减少无效流量，同时保留数据主权与可回滚性。

### 1.2 现有 cap.js 基线（不是从零开始）

| 项            | 现状 / 事实                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目 / 许可证 | [`tiagozip/cap`](https://github.com/tiagozip/cap) — 隐私优先、自托管 CAPTCHA 替代（PoW + instrumentation），**Apache-2.0**；官网 [capjs.js.org](https://capjs.js.org)                                         |
| 部署形态      | 服务端集成 / standalone 版本；本仓 widget 由后端自托管（`apps/server/apps/api/src/public/js/cap/`），admin 的 WASM 求解器在 `apps/admin/public/vendor/cap/`；**不依赖 CDN**（离线环境也能完成 CAP）           |
| 四端接入      | admin-web / admin-desktop 用 `cap-js`；mobile-app 自托管 cap.js widget / WASM；miniapp 走 `cap-wx`（WXWebAssembly 适配层）                                                                                    |
| 守卫 / 语义   | `CapGuard` 前后两次；token 经 cookie（`CAPJS_TOKEN`，浏览器 / 桌面）或 `X-Cap-Token`（无 cookie jar 的 native）；token 一次性 / 与 deviceId 绑定 / 缓存 TTL `min(ttl, 20min)`；三种出口 40111 / 40116 / 40117 |
| 风险分层      | Risk 推荐挑战，CAP 只做升级挑战；不直接封号 / 不是授权；`/security/cap/challenge` 与 `/redeem` 是 `@FreeResponse` 协议端点                                                                                    |
| 已知边界      | PoW 主要在客户端算力；对低端设备 / 无障碍用户有成本；**不是 bot 情报 / 行为风控**；有合法会话的自动化可过（要靠 Risk / 限流 / step-up）                                                                       |

**读法**：Cap 已经覆盖了「人机挑战」这一层，且是自托管的。新增 Anubis / ALTCHA / mCaptcha 不是「从无到有」，而是
「**是否需要第二套 PoW / 反爬层**」——只有在现有 Cap 不适用的场景（如公共只读页被 AI 爬虫抓、匿名 API 滥用、特定路径刷量）才值得评估。

### 1.3 开源自托管优先原则（建议写入决策）

1. **数据不出自有基础设施**：不向云厂商发送请求 / 设备 / 行为 / IP 数据；不引入云验证码 / 云 WAF / 云 bot 服务。
2. **先量后建**：先看现有指标（40111 / 40116 / 40117、Risk / CAP 命中、限流、登录失败、异常 IP / UA / 路径），确认威胁类型与量级；没有数据不复杂化。
3. **先用足现有层**：Cap + Risk + Device + 限流 + 端点保护清单；**不重复叠 PoW**（同一流程不要 Cap + Anubis / ALTCHA / mCaptcha 全上）。
4. **一层一个组件**：PoW / CAPTCHA、WAF、日志驱动封禁分别最多选一个；每个组件有 owner、SLO、升级 / 回滚 / 下线方案。
5. **自托管也要合规**：最小化采集、告知、保留期、访问控制、日志留存；AGPL / GPL 组件评估法务义务。
6. **可观察、可回滚**：先 observe / log-only，再小流量 enforce；保留 bypass / 白名单 / 开关；不把可用性押在单一开源组件。
7. **不夸大为安全边界**：CAP / PoW / WAF 提高成本、减少无效流量；不替代服务端认证 / 授权 / 限流 / 审计，也不承诺「彻底防爬」。

## 2. 候选组件总览（截至 2026-12-20 的公开资料）

| 组件                        | 类别                                                        | 许可证                                               | 部署形态                                            | 适配场景                                                              | 主要限制 / 注意                                                                                                    |
| --------------------------- | ----------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Cap（cap.js）**           | PoW + instrumentation CAPTCHA                               | Apache-2.0                                           | 服务端集成 / standalone；widget / WASM 自托管       | **已在用**：四端 CAP（`cap-js` / `cap-wx`）                           | 非行为风控；PoW 成本 / 无障碍；需防求解器农场                                                                      |
| **Anubis**（TecharoHQ）     | PoW 反向代理（anti-scraper）                                | MIT                                                  | Go 单二进制 / 反代；自托管                          | 公共只读页 / 文档 / 营销页 / 搜索 / AI 抓取；按 UA / 路径发 challenge | 面向浏览器 / 抓虫场景；可能影响无障碍（屏幕阅读器）/ 非浏览器客户端 / 缓存 / SEO；不适合 JSON API / 小程序；需灰度 |
| **ALTCHA**                  | 自托管 PoW CAPTCHA（widget + 验证服务 / 库）                | MIT（开源核心；另有付费 Cloud / Sentinel，**不选**） | 自托管 widget + 验证服务；多语言库                  | Cap 的替代 / 补充；人机验证、表单 / 登录防刷                          | 只选开源核心；需自建验证服务；非行为风控                                                                           |
| **mCaptcha**                | PoW CAPTCHA                                                 | AGPL-3.0（核心；客户端库宽松）                       | Docker 自托管                                       | 隐私友好的 PoW CAPTCHA；可作 Cap 替代评估                             | AGPL 义务；生态 / 运维成熟度与 Cap 有差距；先 PoC                                                                  |
| **CrowdSec**                | 行为 / 日志检测 + 决策（IP 封禁）                           | MIT（Security Engine / 部分组件；各组件复核）        | 本地 LAPI + bouncer（Nginx / Traefik / 等）；自托管 | 扫描 / 暴力破解 / 爬虫 / 异常请求的日志检测与封禁                     | 需日志接入、规则调优、on-call；**社区 blocklist / Central API 默认关闭**以保持数据主权；不是通用 bot score         |
| **OWASP Coraza**            | 开源 WAF 引擎（Go）                                         | Apache-2.0                                           | 库 / 反代 / 连接器（Caddy / Envoy / 独立等）        | 兼容 ModSecurity / OWASP CRS 的规则型 WAF；可嵌入网关                 | 规则型 WAF，不是 ML / 指纹 bot 检测；规则误杀 / 调优；性能                                                         |
| **ModSecurity + OWASP CRS** | WAF 引擎 + 规则集                                           | Apache-2.0（两者）                                   | Nginx / Apache / 反代侧成熟                         | 成熟 WAF + CRS 规则；HTTP 攻击 / 注入 / 异常请求                      | 规则调优、误杀、CVE 跟进；不是 bot 风险评分                                                                        |
| **BunkerWeb**               | 一体化开源 WAF（Nginx + ModSecurity / CRS + 可选 CrowdSec） | AGPL-3.0（核心；另有 PRO）                           | Docker / 自托管                                     | 想少拼几个组件时的封装；可视化 / 多站点                               | AGPL；组件多、资源占用、排障面；不是 bot 风险评分                                                                  |
| **SafeLine**（长亭）        | 开源 WAF / 反代（Docker）                                   | GPL-3.0（社区版；有商业版）                          | Docker 自托管                                       | 自托管可视化 WAF；PoC                                                 | 社区版 / 商业版能力需核对；GPL 义务；非 Bot Management 完整替代                                                    |
| ~~FingerprintJS OSS~~       | 浏览器指纹                                                  | **BSL 1.1（source-available；生产需商业许可）**      | —                                                   | **不纳入**：不是 OSI 开源；指纹是隐私敏感信号、不是身份               | 不把指纹当身份 / 唯一封禁依据                                                                                      |

> 表中许可证来自项目公开资料 / 检索快照；**实施前请以仓库 LICENSE 与官方文档为准**。本页没有部署 / 压测 / 误杀实测。

## 3. 逐项评估

### 3.1 Cap（cap.js）——现有基线，先把它用足

- **能力**：PoW（默认 SHA-256 类）+ 可选 instrumentation；自托管，无第三方跟踪；widget / WASM 可完全自托管。
- **在本仓的现状**：四端已接（`cap-js` / `cap-wx`）、token 缓存 / 一次性 / 设备绑定、`CapGuard` 前后两次、Risk 推荐挑战；见 [Cap.js 文档](../shared/capjs.md)。
- **适用**：登录 / 注册 / 找回 / 敏感操作等「人机挑战」；已有完整链路。
- **限制**：不是行为风控 / 设备指纹 / bot 情报；PoW 对低端设备、无障碍有摩擦；有合法会话的自动化（真机、真实浏览器）可过。
- **结论**：**继续作为 CAP 主线**；新增 PoW 方案前先证明 Cap 不够（例如公共只读页无登录态、被 AI 爬虫刷、API 匿名滥用）。

### 3.2 Anubis（TecharoHQ）——开源 PoW 反爬反代

- **能力**：放在上游（站点 / 反代）前，按 UA / 路径等规则发 PoW challenge，客户端算完才放行；Go 编写、单二进制、MIT、社区活跃
  （2025-01 公布，2026-12 仍在更新）；被媒体（LWN 等）报道用于抵御 AI 爬虫 / 抓取。
- **适合**：文档 / 博客 / 营销页 / 公共只读页面（无登录、无需 API 语义）；想给爬虫 / AI 抓取增加成本但不想依赖云服务。
- **不适合 / 风险**：
  - 主要面向浏览器 / 爬虫；可能影响**无障碍**（屏幕阅读器 / 辅助技术）/ 非浏览器合法客户端 / 搜索引擎 / 监控探针 / 缓存；
  - 对 JSON API、小程序、移动端原生请求不适合（并不理解业务语义）；
  - 需放在正确路径 / 域名，灰度与白名单；challenge 页与缓存 / SEO 要评估。
- **建议**：P2，仅用于**公共只读内容**的 PoC；不入登录链 / API / 小程序。

### 3.3 ALTCHA / mCaptcha —— 自托管 PoW CAPTCHA 备选

- **ALTCHA**：开源核心 MIT；自托管 widget + 验证服务 / 多语言库；另有商业 Cloud / Sentinel（**本轮不选**，只用开源核心）。能力包括 PoW / 表单防刷 / 隐私友好；
  维护活跃（搜到 v3 widget 等公开资料）。适合作为 Cap 的替代或第二场景（例如对外表单 / 注册）；需自建验证服务、前端接入、防重放与密钥管理。
- **mCaptcha**：AGPL-3.0 核心，Rust；Docker 自托管；隐私友好、不记录 IP 等（公开资料）；README 标明 active development。
  适合作为 PoW CAPTCHA 评估；AGPL 义务、生态成熟度、部署 / 运维复杂度需先 PoC。
- **与 Cap 的关系**：三者同属 PoW / 人机验证层；**同一流程不要叠两套**。除非 Cap 有明确不适用的场景（部署 / 协议 / 端支持），否则不新增。
- **建议**：若 Cap 不足，二选一做小范围 A/B（误杀、通过率、耗时、无障碍）；先 ALTCHA（MIT 更接近 Apache / 商业友好）再评估 mCaptcha。

### 3.4 CrowdSec —— 日志 / 行为驱动的检测与封禁（自托管）

- **能力**：Security Engine 分析日志 / HTTP 请求，按场景检测扫描 / 暴力破解 / 爬虫 / 异常请求；本地 LAPI + bouncer（Nginx / Traefik 等）执行封禁；
  **MIT**（Security Engine / Remediation Components；部分 hub / 组件许可证单独核对）。可与 Nginx / Traefik / 网关集成。
- **自托管 / 数据主权**：可以**只本地决策**；社区 blocklist 与 Central API 是可选的外部分享 / 拉取——若采用，应关闭外部分享 / 不拉社区列表（或按用户明确批准），
  避免把 IP / 事件数据发出去；本地场景 / 规则也可从 hub 拉取（需核对是否联网）。
- **适合**：已有集中日志 / Nginx，希望自动识别并封禁明显扫描 / 暴力破解 / 爬虫；有 on-call 与规则运营。
- **限制 / 风险**：需要日志接入与规则调优；可能误封共享出口 IP / 合法爬虫；不是 Bot Management 的 ML / 设备指纹；**不是开箱即用**；
  规则 / 场景需持续维护；与现有 CAP / Risk 的决策边界要定（不要双重封禁 / 冲突）。
- **建议**：有日志面与 on-call 后再评估；先 observe / 只记录，再小范围 bouncer；关闭 Central API / 社区 blocklist（数据主权）。

### 3.5 OWASP Coraza / ModSecurity + OWASP CRS / BunkerWeb / SafeLine —— 开源 WAF

- **OWASP Coraza**：Go 的 WAF 引擎，Apache-2.0，兼容 ModSecurity 规则 / OWASP CRS；可嵌入式 / 反代 / 连接器（Caddy、Envoy、独立）。
  适合已有 Go / 反代架构、想用代码嵌入 WAF 的团队。
- **ModSecurity + OWASP CRS**：Apache-2.0；Nginx / Apache / 反代侧成熟；CRS 规则覆盖 SQLi / XSS / LFI / RCE / 协议异常等。
  适合传统 Nginx / Apache 栈；规则调优、误杀、性能、CVE 跟进是长期成本。
- **BunkerWeb**：AGPL-3.0 核心（另有 PRO）；基于 Nginx + ModSecurity / CRS，可选 CrowdSec；适合想「少拼几个组件」的团队；
  但组件多、资源占用 / 排障面更大；AGPL 合规需法务确认。
- **SafeLine（长亭）**：GPL-3.0 社区版 + 商业版；Docker 自托管可视化 WAF；可做 PoC；社区版能力 / 商业版边界需核对；GPL 义务。
- **共同限制**：**规则型 WAF 不是 Bot Management**：不提供 ML / 设备指纹 / 全局信誉 / 行为评分；对「合法请求、真实浏览器」的自动化效果有限；
  误杀需调规则；TLS 指纹 / 代理池对抗需其他层；性能（尤其正则）要压测；规则升级要回归。
- **建议**：若主要威胁是 HTTP 攻击 / 注入 / 异常请求 → 选一个（Nginx 栈优先 ModSecurity + CRS；Go / Caddy / Envoy 栈优先 Coraza；
  想一体封装才看 BunkerWeb；可视化 / 国产支持看 SafeLine 社区版）；先 log-only → 小流量 enforce；别与 Anubis / CAP 重复拦同一路径。

### 3.6 不纳入自托管的开源 / 指纹类

- **FingerprintJS OSS**：自 4.x 起改为 **BSL 1.1**（source-available，**生产使用需商业许可**），不是 OSI 开源；且浏览器指纹是**隐私敏感信号**、
  可伪造 / 会漂移，**不是身份**。本仓不把指纹当身份 / 唯一封禁依据；不纳入「开源自托管」候选。
- **其他未验证的小众 bot 检测项目**：本文只列有公开仓库 / 文档 / 社区活跃度的项目；不推荐未经核实的项目；引入前需安全评估与 PoC。

## 4. 成本、运维、误杀、数据主权与合规

### 4.1 成本 / 运维（自托管不等于免费）

| 面       | 要付什么                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| 基础设施 | PoW 校验 / challenge 签发与 anti-replay 的 CPU；WAF 正则 / 请求缓冲的 CPU / 内存；日志聚合与存储；Redis；HA / 多副本；备份 |
| 人力     | 安装 / 升级 / 打补丁 / 规则与 challenge 调优 / 误杀处理 / 用户支持 / on-call；每个组件都要 owner                           |
| 可用性   | 单点网关可能成为故障点；需要降级 / bypass / 回滚与演练；不要把可用性押在一个开源组件上                                     |
| 许可证   | AGPL / GPL 的分发 / 修改义务；商业版边界；供应链与镜像来源                                                                 |
| 体验     | PoW / CAPTCHA 增加等待与失败重试；Anubis 的 challenge 页对无障碍 / 非浏览器不友好；WAF 误杀需支持流程                      |

### 4.2 误杀与体验

- **PoW / CAPTCHA**：低端手机 / 老旧浏览器 / 无障碍用户耗时更高；「看起来像机器人」的合法用户（VPN、共享出口）可能被挑战；
  要提供可访问性替代、重试 / 回退与可解释提示；不要在一个流程叠多套 PoW。
- **Anubis**：可能挡住搜索引擎 / 监控 / 合法脚本 / 屏幕阅读器；要按路径 / UA 白名单、灰度、可关闭；不适合 API / 小程序。
- **WAF 规则**：CRS 对正常 JSON / 大请求 / 特殊字符 / 文件上传可能误报；先 `log-only` / anomaly score 观察再拦；有 bypass 与回滚。
- **CrowdSec**：可能误封共享出口 IP / 正常爬虫；场景 / 阈值要调；先 observe；决策要有 TTL 与申诉 / 解封路径。
- **度量**：每层需要「命中 / 误杀 / 通过率 / 延迟 / 用户投诉」指标；有回滚按钮；按端 / 路径灰度。

### 4.3 数据主权与合规

- **自托管 = 数据留在自有基础设施**：不向云厂商发送设备 / 行为 / IP 数据；但仍要遵守最小化采集、目的限定、访问控制、保留期、删除与审计。
- **不要启用** CrowdSec Central API / 社区 blocklist 上报（除非用户明确同意）；不要用云端 CAP；Anubis / WAF 也不应向第三方回传数据。
- **隐私**：若采集指纹 / 行为 / 设备信号，需按 PIPL / GDPR 做告知、必要性、单独同意（如适用）、影响评估与保留期；《网络安全法》日志留存要求；
  等保 2.0 的身份鉴别 / 访问控制 / 审计 / 数据完整性要求。**非法律意见**，需法务 / DPO 评估。
- **License**：AGPL（mCaptcha / BunkerWeb）、GPL（SafeLine 社区版）需法务确认分发与修改义务；MIT / Apache-2.0（Cap / Anubis / ALTCHA / Coraza / ModSecurity / CRS / CrowdSec Security Engine）更宽松但也要保留声明。
- **供应链**：镜像 / 依赖 / 规则包的来源与版本锁定；CVE 与升级窗口；记录 SBOM / 许可证清单。

## 5. 评估顺序与选型建议

| 步骤 | 动作                                                                                                                            | 出口 / 备注                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 0    | **量**：40111 / 40116 / 40117、Risk / CAP 命中、限流、异常 IP / UA / 路径、登录失败                                             | 确认主要威胁（无密钥脚本 / 撞库 / 抓取 / 代理池 / 注入） |
| 1    | **用足现有**：Cap（自托管）+ Risk + Device + 限流 + 端点保护清单 + 一次性 ticket（P0）                                          | 不新增依赖；多数场景已够                                 |
| 2    | **公共只读页被爬 / AI 抓取** → PoC **Anubis**（仅该路径 / 文档 / 营销页；灰度；无障碍评估）                                     | 不影响 API / 小程序 / 登录链                             |
| 3    | **HTTP 攻击 / 异常请求** → **ModSecurity + OWASP CRS**（Nginx 栈）或 **Coraza**（Go / Caddy / Envoy）或 **BunkerWeb**（一体化） | 先 log-only → 小流量 enforce；误杀 / 回滚                |
| 4    | **登录 / 注册仍不足** → **ALTCHA**（MIT 开源核心）或 **mCaptcha**（AGPL）小范围 A/B；**不叠 Cap**                               | 误杀 / 通过率 / 延迟 / 无障碍                            |
| 5    | **有 on-call / 规则运营** → **CrowdSec**（仅本地决策；关闭社区 / Central API 上报）                                             | 日志接入；observe → bouncer；TTL / 解封                  |
| 6    | **不做**：云 WAF / 云 CAP / 云 bot management；指纹身份；白盒 / VM；把 CAP 当授权；与第三方共享请求 / 设备数据                  | 用户已明确                                               |

**选型快速判断**

- 只想加一层「拦 AI 爬虫 / 公共页刷量」→ **Anubis**（读多写少、浏览器场景）。
- 需要 Web 攻击规则 → **ModSecurity + CRS** 或 **Coraza**（已有 Nginx / 反代则前者；Go 栈 / 嵌入式选后者）。
- 想要一体化 WAF 面板 / 少拼组件 → **BunkerWeb**（接受 AGPL / 组件复杂度）或 **SafeLine 社区版**（接受 GPL / 能力边界）。
- 登录 / 表单的人机挑战不够 → **ALTCHA**（MIT 核心）或 **mCaptcha**（AGPL）——先证明 Cap 不够。
- 有日志 / 集中观测、想自动封禁 → **CrowdSec**（本地，自托管），但要人运营。
- 没有真实滥用 / 没有 owner → **不做**；先把 Cap / Risk / 限流 / ticket 用足。

## 6. 未决 / 待用户拍板

1. 当前是否有可量化的滥用数据？主要威胁是哪类（抓取 / 撞库 / 注入 / 云资源滥用 / AI 爬虫）？
2. 是否同意「先量 → 用足现有 Cap / Risk / 限流 → 按层只选一个自托管开源组件」的顺序？是否愿意承担运维 / 误杀 / on-call 成本？
3. 是否批准某层先做 PoC（Anubis / WAF / ALTCHA / CrowdSec）？范围 / 路径 / 时间盒 / owner / 回滚？
4. 是否确认「只用自托管、关闭 CrowdSec 社区 / Central 上报、不接云第三方」？是否接受 AGPL / GPL 组件（mCaptcha / BunkerWeb / SafeLine）？
5. 是否接受 PoW / Anubis 对无障碍 / 非浏览器客户端的影响与缓解（白名单 / 替代路径）？
6. 是否需要把某些组件作为**长期**架构的一部分（例如网关 WAF），还是只做临时 PoC？

## 7. 来源（截至 2026-12-20 的公开资料）

### 7.1 现有 CAP 与本仓

- [Cap 仓库（tiagozip/cap）](https://github.com/tiagozip/cap) — Apache-2.0，自托管 / 隐私优先 / PoW + instrumentation
- [Cap 官网](https://capjs.js.org) · [Cap about / self-hosted](https://trycap.dev/about)
- 本仓：[Cap.js 简易人机验证](../shared/capjs.md) · [请求签名与反爬行业调研（2026-12-19）](./request-signing-and-anti-abuse-research-2026-12-19.md) · [设备与请求安全](../backend/permissions/request-security.md)

### 7.2 开源项目

| 项目                    | 链接                                                                                                                                                                                                       | 用于                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Anubis                  | [TecharoHQ/anubis](https://github.com/TecharoHQ/anubis) · [LWN: Anubis sends AI scraperbots to a well-deserved fate](https://lwn.net/Articles/1028558/)                                                    | MIT；PoW 反代；反 AI 爬虫                                                   |
| ALTCHA                  | [altcha-org/altcha](https://github.com/altcha-org/altcha) · [Open Source Captcha](https://altcha.org/open-source-captcha/) · [Open Source vs Paid](https://altcha.org/docs/open-source-vs-paid)            | MIT 开源核心；自托管 PoW CAPTCHA；付费 Cloud / Sentinel 不选                |
| mCaptcha                | [mCaptcha/mCaptcha](https://github.com/mCaptcha/mCaptcha) · [mcaptcha.org](https://mcaptcha.org/)                                                                                                          | AGPL-3.0 核心；PoW CAPTCHA；自托管                                          |
| CrowdSec                | [crowdsecurity/crowdsec](https://github.com/crowdsecurity/crowdsec) · [CrowdSec docs](https://docs.crowdsec.net/) · [Community blocklist](https://docs.crowdsec.net/docs/central_api/community_blocklist/) | MIT Security Engine；日志 / 行为检测；社区 blocklist 可选（数据主权：关闭） |
| OWASP Coraza            | [corazawaf/coraza](https://github.com/corazawaf/coraza) · [OWASP Coraza](https://owasp.org/www-project-coraza-web-application-firewall/)                                                                   | Apache-2.0；Go WAF；兼容 ModSecurity / CRS                                  |
| ModSecurity             | [owasp-modsecurity/ModSecurity](https://github.com/owasp-modsecurity/ModSecurity)                                                                                                                          | Apache-2.0；WAF 引擎                                                        |
| OWASP CRS               | [coreruleset/coreruleset](https://github.com/coreruleset/coreruleset) · [Engine & Integration Options](https://coreruleset.org/docs/1-getting-started/1-4-engine_integration_options/)                     | Apache-2.0；规则集；ModSecurity / Coraza 兼容                               |
| BunkerWeb               | [bunkerity/bunkerweb](https://github.com/bunkerity/bunkerweb) · [bunkerweb.io](https://www.bunkerweb.io/)                                                                                                  | AGPL-3.0 核心；一体化 WAF（Nginx + ModSecurity / CRS + 可选 CrowdSec）      |
| SafeLine                | [chaitin/SafeLine](https://github.com/chaitin/SafeLine)                                                                                                                                                    | GPL-3.0（社区版，公开资料）；Docker WAF；商业版另核                         |
| FingerprintJS（不纳入） | [Licensing changes for FingerprintJS](https://fingerprint.com/blog/fingerprintjs-license-change/)                                                                                                          | BSL 1.1（source-available；生产需商业许可）——不是 OSI 开源                  |

### 7.3 合规 / 标准（参考）

- [GDPR Art.32](https://gdpr-info.eu/art-32-gdpr/) · [《个人信息保护法》](https://www.gov.cn/xinwen/2021-08/20/content_5632486.htm) · [等保 2.0（GB/T 22239-2019）](https://std.samr.gov.cn/gb/search/gbDetailed?id=u4L9RvTzWHQ%3d&mode=p)（与 [请求签名与反爬行业调研 §4.3](./request-signing-and-anti-abuse-research-2026-12-19.md#_4-3-标准路线dpop--http-message-signatures--mtls--webauthn) 同一组来源）
- OWASP ASVS / MASVS：<https://owasp.org/www-project-application-security-verification-standard/> · <https://mas.owasp.org/MASVS/>

> 以上为公开资料索引，不构成采购 / 法务 / 安全承诺；实施前需再次核实许可证、维护状态、CVE 与兼容性，并做小范围 PoC 与误杀评估。
