# Round16 影像入库资产 · `media/round16`

本目录是 Round16「真实录屏 / 截图」批次的入库资产说明。当前主要产出为 **V-01：Policy Center 策略中心五页签**
（真实 admin UI × 真实后端），资产在 `./policy-center/`；采集脚本是
[`apps/e2e/tests/media/round16-policy-center.spec.ts`](../../../../../e2e/tests/media/round16-policy-center.spec.ts)。

- **as-of**：分支 `feat/verification-evidence`，HEAD `dcc8f0e15`（2026-12-22 17:41–17:42 +08:00 采集，工作树含本轮未提交改动）。
  版本读数：目录 `v1.5.0`、catalog hash `0d46e7e2c5ab…`、**37 descriptors / 44 行**（4 组：不变量/只读 10、有界可调 30、
  限时例外 1、启动/应急开关 3；其中 `auth.client-policy` 8 行）。
- **口径**：默认 `media` project（`E2E_MEDIA_CAPTURE=1`）在 **default 栈**上跑：WSL PG 5433 / Redis 6380，
  admin `dist-staging` × server `dist-stage`，静态代理 4173，后端 3001。全新浏览器 context（独立设备身份）→
  **真实 UI 登录**（CAP + OPAQUE + MFA TOTP，凭据取 `apps/e2e/.auth/credentials.json`，E2E root 测试账号）→
  应用内进入 `/system/policy-center`。
- **视口**：`1440×900`，`zh-CN`，Chromium 1260（Playwright `recordVideo` 同尺寸）。截图与视频同一轮连续采集。

## 资产清单（`policy-center/`）

| 文件                                    | 内容                                                                                                                                                                                                  | 规格                                                                                                                                                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-catalog-overview.png`               | 策略目录与有效值：折叠「不变量 / 只读」组后展示「有界可调（30）」；顶部可见目录 v1.5.0 / hash / 刷新                                                                                                  | 1440×900                                                                                                                                                                                                |
| `02-catalog-filter-risk-thresholds.png` | 策略族筛选 `auth.risk.thresholds` → 「有界可调 (1)」单行有效值（v0 / 强制 / 默认值 / 查看·编辑）                                                                                                      | 1440×900                                                                                                                                                                                                |
| `03-family-editor-risk-thresholds.png`  | FamilyEditor「编辑策略族值」右侧抽屉：当前有效值 JSON、Schema、结构化表单（10 个数字字段）、变更原因；**点取消关闭，未保存**                                                                          | 1440×900                                                                                                                                                                                                |
| `04-catalog-client-policy.png`          | 策略族筛选 `auth.client-policy` → 8 个端策略行（来源「端策略行」，只读、编辑禁用）                                                                                                                    | 1440×900                                                                                                                                                                                                |
| `05-revisions-empty.png`                | 历史与回滚：筛选区（策略族 / 历史类型 / 作用域键 / 操作人 ID / 起止时间）+ 空态「暂无数据」                                                                                                           | 1440×900                                                                                                                                                                                                |
| `06-modes.png`                          | 模式：5 行允许 observe 的 policy family（`auth.cleanup.retention`、`auth.event-bus.tunables`、`auth.observation.thresholds`、`auth.risk.thresholds`、`auth.session.runtime`），当前均为配置=生效=强制 | 1440×900                                                                                                                                                                                                |
| `07-mode-dialog-observe.png`            | 调整策略模式弹窗（首行 `auth.cleanup.retention`）：选「观察」后显示 observe 到期时间、CAS 期望版本、变更原因；**点取消，未保存**                                                                      | 1440×900                                                                                                                                                                                                |
| `08-exceptions-empty.png`               | 限时例外：只读提示 + 生效中 0 / 已过期 0 + 空态「当前没有登记的限时例外」                                                                                                                             | 1440×900                                                                                                                                                                                                |
| `09-simulate-form.png`                  | 仿真干跑表单：matrix 开、capabilities 开；appSettings 草稿 `app.auth.mfa.methodsRequiredCount→2`；展开的 loginEntries 样本 `admin/admin-web/opaque`                                                   | 1440×900                                                                                                                                                                                                |
| `10-simulate-result.png`                | 仿真结果：样本总数 **82** / 发生变化 **1** / 变更前允许 28 / 变更后允许 28 / 拒绝变化 0 + 样本表表头（真实 `POST /system/policy-center/simulate`，只读）                                              | 1440×900                                                                                                                                                                                                |
| `policy-center-walkthrough.mp4`         | 上述流程连续录屏（登录段已裁掉）：策略目录 → 折叠/筛选/编辑抽屉→取消 → client-policy → 历史与回滚 → 模式+调整弹窗→取消 → 限时例外 → 仿真干跑填表→运行→结果                                            | 1440×900 · H.264 High `yuv420p` · 25 fps · 无音轨 · `+faststart` · **43.08s / 1,583,309 B（约 1.51 MB）**（以 `verification-artifacts/round16/media-policy/capture-manifest.json` 的 `video` 字段为准） |
| `policy-center-walkthrough-poster.png`  | 成片封面帧（转码后 1.5s 抽帧）                                                                                                                                                                        | 1440×900                                                                                                                                                                                                |

> 视频实测定稿读数、编码自检与逐文件 sha256 见 `capture-manifest.json` 与本轮 `report.md`（`verification-artifacts/round16/media-policy/`，
> gitignored；该目录不进文档站）。

## 覆盖了什么（V-01 当前口径）

- 五页签全部真实打开并截图：策略目录与有效值 / 历史与回滚 / 模式 / 限时例外 / 仿真干跑。
- 策略目录：分组折叠（不变量/只读 → 有界可调）、策略族筛选（`auth.risk.thresholds`、`auth.client-policy`）、
  有效值展示（含 `auth.client-policy` 8 个端策略行）、FamilyEditor 打开（只读字段 + 可编辑结构化表单）。
- 模式：5 行真实数据 + 「调整策略模式」弹窗（选 observe 后的到期时间、CAS 期望版本、变更原因界面）。
- 仿真干跑：真实提交 `POST /system/policy-center/simulate`（matrix + capabilities + appSettings 草稿 + loginEntries 样本），
  结果摘要与样本表（82 样本 / changed=1）。
- 只读 / 取消边界：**没有确认任何策略写入**。FamilyEditor、调整模式弹窗均点「取消」关闭；没有触发 step-up（40119）。
  仿真干跑按接口与页面说明是只读（不写库 / 不改缓存 / 不产生 revision）。

## 未覆盖 / 已知限制（如实）

- **历史与回滚为空态**：E2E baseline 里没有 `sys_policy_revision` 记录（页面筛选后 0 行、空态「暂无数据」），因此
  本轮**没有** revision diff、rollback 弹窗/成功、effective 值恢复前后的画面对照；也**没有**做真实写入→生效→回滚、
  40003 双标签乐观锁冲突、40119 step-up 或 exceptions 有数据时的表格画面。这些是 V-01 扩展项（见
  `/media/round16/evidence/video-plan.json` 的步骤 2–7）。
- **模式均为「强制」**：当前 5 行均为 enforce；没有真实切换成 observe 并生效/到期（仅打开弹窗选「观察」后取消）。
- **目录表格在 1440 宽度下的表现**：`catalog` 表格 `scroll-x=2000`，在 1440×900 + 展开左侧栏时固定「操作」列会压住
  「模式」列右侧一部分（`01`/`02`/视频目录段可见；`04` 因页面无纵向滚动条反而完整）。这是应用在 1440 视口的真实
  响应式表现，未用 CSS 强行改写；如需完整列请用 ≥1600 宽视口或横向滚动表格。视频/截图的其余页签不受影响。
- 仅采集了 root 账号（E2E seeded 测试账号）正常权限路径，没有 visitor / 缺权限只读态、没有 step-up 二次验证画面。
- 账户显示名（右上角 `Kaguya`）为 E2E 种子测试账号，不是真实用户 PII；无真实邮箱/手机号。
- 录屏登录段（登录页 + CAP + MFA）被裁掉；登录页的演示凭据浮层因此**不进入成片**。raw `.webm` 含登录段，只在
  gitignored 的 `verification-artifacts/` 本机保留，**不可入库/上传**。

## 脱敏说明

- 成片不含：登录页、口令 / TOTP、AT/RT/ticket、cookie、请求头、完整 deviceId、密钥、内网 IP。
- 截图为策略中心已登录页面，仅含：种子测试账号显示名 `Kaguya`、策略族 key / 有效值默认值（均为种子/契约默认）、
  catalog hash 前 12 位、测试数据。`01`–`10` 无演示凭据浮层、无开发者工具、无浏览器地址栏。
- 本目录（`apps/docs/src/public/media/round16/`）只放脱敏后的 PNG/MP4/poster；raw webm、Playwright trace、
  日志、`credentials` 等留在 `verification-artifacts/round16/media-policy/` 与 `apps/e2e/.auth/`，均不入库。

## 如何复跑（重新采集）

前置：`pnpm setup-env`、`pnpm build`、`pnpm walnut build:stage`、`pnpm --filter @walnut/server build:stage`；
default 栈的 PG/Redis 已起（`pnpm walnut e2e:stack:status`）；Playwright Chromium 1260 已装；`apps/e2e/.auth/credentials.json`
由 `stack-setup` 依赖生成（含 root 测试账号 + TOTP secret，不入库）。`run.ts` 会抢全局 E2E 锁并 restore baseline，
不要与其它 E2E 并行。

```powershell
# 仓库根；单跑本 spec（media project 仅 E2E_MEDIA_CAPTURE=1 时注册）
$env:E2E_MEDIA_CAPTURE = '1'
node apps/e2e/scripts/run.ts --project=media tests/media/round16-policy-center.spec.ts
```

- 产物：截图 + MP4 + poster 直接写回 `apps/docs/src/public/media/round16/policy-center/`；
  raw webm → `verification-artifacts/round16/media-policy/raw/video/`；`capture-manifest.json` 与 Playwright 日志 →
  `verification-artifacts/round16/media-policy/`。
- 录屏转码用 `ffmpeg`（libx264）：脚本按「仓库内 `verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe`
  → PATH 上的 `ffmpeg`」顺序查找（那次 round5 tools 未入库；换机时把 `ffmpeg` 放 PATH 即可）。找不到 ffmpeg 时仍会产出
  截图和 raw webm，只跳过 MP4（spec 会打印警告）。裁切口径：墙钟进入策略中心前 0.8s 起（去掉登录段）、
  最后一次截图后 3s 收尾（`context.close()` 期间 Playwright 还会多录一段静止画面，成片用 `-t` 裁掉）。
- 实跑耗时：约 2 分钟（含 stack-setup、restore、CAP+MFA 登录、10 张截图、录屏与转码；实测 `2 passed (2.0m)`）。
- 若以后改了策略中心 UI 结构 / 文案 / 数据，需同步 spec 里的选择器与断言，并重核 README 的读数。
  选择器基于 Naive UI（admin `UIProvider.vue` 设 `cls-prefix="w"` → `w-tabs-tab`、`w-data-table-tr` 等）与
  `data-name`（tab）/ `data-col-key`（表头），不是稳定测试 ID；页签文案 / 表头文案来自服务端 `sys_locale`。

## 本轮原始证据（不在文档站）

`verification-artifacts/round16/media-policy/`（gitignored）：

- `report.md` — 本轮执行结果、验证读数、坑与未覆盖项。
- `capture-manifest.json` — 机器可读清单：gitHead、时间线（recordStart/enteredAt/finishedAt/trimStartSec/endSec）、
  目录事实（v1.5.0 / 44 行 / 4 组 / mode 5 行 / simulate 82 样本等）、10 张截图与视频的 sha256 / 字节数。
- `capture-run.log` — 最终采集命令的完整 stdout/stderr（含 E2E preflight、restore、server 日志、Playwright 结果）。
- `raw/video/page@*.webm` — Playwright 原始录屏（**含登录段**，未脱敏，仅本机）。
- `video-check/` — 成片抽帧自检（0/1/3/8/16/24/32/40/48/56/59s；登录段裁剪边界与末尾截断的核对依据）。
- `explore/`、`probe-run.log`、`explore-run.log` — 落地前探查记录（只读调研用，可忽略）。
