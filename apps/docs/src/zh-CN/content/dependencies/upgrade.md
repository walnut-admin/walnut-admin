---
docType: guide
owner: monorepo
---

# 依赖升级：从远端 main 到可验证的升级

> **适用范围**：全仓依赖升级（一个工具链包或一组必须锁步的包）。目标不是「把版本号改成最新」，而是**让声明、锁文件、所有消费者与门禁一起到达新版本，并且有证据说明没有回归**。
>
> 依赖为何是一等公民见 [依赖章节入口](./index)；具体工具链的耦合见 [Oxc 与 Rolldown 工具链](./oxc-rolldown)。

## 1. 从远端最新 main 建独立 worktree

```bash
git fetch origin main
git worktree add -b chore/deps-upgrade <你的 worktree 路径> origin/main
cd <你的 worktree 路径>
pnpm walnut worktree:init
pnpm install --frozen-lockfile
```

先确认 `git -C <worktree> log -1` 就是远端 `main` 的最新提交；不要拿本地落后分支或带未提交改动的主 worktree 当起点。`worktree:init` 会链接主仓的 `.env.keys` 与 server 侧 `env-local`；`@walnut/admin` 的 Vite 构建还读 admin 自己的本地 `env-local`，它不在该命令的链接范围里，构建 admin 前需要从主仓正确准备（不要打印或提交任何密钥/environment 内容）。

**先记录基线，再做任何升级**。同一个 worktree、同一份依赖和同一台机器上量出的前后对比才有意义。可以另外建一个从同一 `origin/main` 的临时基线 worktree，用基线锁文件装出基线版本，再与升级 worktree 交错跑；完成后删除临时基线 worktree，只留升级 worktree。

## 2. 判断升级对象与边界

- **查 registry，不凭感觉**：`pnpm view <包名> dist-tags version time --json`。先确认「latest」是什么、是不是 major、发布时间是否过冷却期。
- **查谁在用**：`pnpm why <包名> -r`。直接声明在 `catalog:` 的包改一处；作为传递依赖出现的 Rolldown、Oxc 等要看上游入口包的声明范围，不能只改一个没人引用的 catalog 条目。
- **列锁步组**：`oxlint` ↔ `eslint-plugin-oxlint` 必须同版；`vite` 与 `tsdown` 各带一份 Rolldown，应升到同一线；`.oxfmtrc.json` 的 key 与当前 oxfmt 版本文档逐项核对。
- **分辨可升级面与残留**：上游仍精确钉住较早版本（例如某些构建壳）时，记录版本与消费者；除非另有完整验证，不做跨范围 override。不要为了「全仓只有一个版本」而强行覆盖其他人钉住的内部实现细节。
- **知道改哪里**：一般只改 `pnpm-workspace.yaml` 的 catalog 条目，让所有 `"catalog:"` 消费者统一升级；`pnpm install` 重算 lockfile。不要逐个 `package.json` 改版本，也不要顺手 `pnpm up --latest` 整棵依赖树。

## 3. 过安装门禁：冷却期、可信度与锁文件

仓库设了 `minimumReleaseAge: 1440`（发布满 24 小时才能安装）与 `trustPolicy: no-downgrade`。新版本太新时 `pnpm install` 会直接失败，列出所有未满龄的包；正确处理顺序：

1. 能等就等满 24 小时。
2. 确实要在窗口内验证时，只在 `minimumReleaseAgeExclude` 放**这次实际解析的精确版本**（平台二进制族可以用文档支持的版本化名称通配），并写清为什么与 `review-by: YYYY-MM-DD`。现有例子的注释写法可直接参考 `pnpm-workspace.yaml`。
3. 满龄后删除豁免并重跑 `pnpm install`；不要改 `minimumReleaseAge`、不要用 `referenceTime` 回拨、不要把整个范围加进豁免。

安装后要再跑一次 `pnpm install --frozen-lockfile`，确认锁文件与声明一致、且供应链策略重检通过。lockfile 在 `.gitattributes` 里标成 `binary`，常规 `git diff` 不显示文本变化；需要审查时用 `git diff --text -- pnpm-lock.yaml`，或看 `pnpm why` 的实际解析结果。

## 4. 验证矩阵（按此顺序，不跳项）

| 层       | 命令                                     | 这一项证明什么                                                                                                    |
| -------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 安装     | `pnpm install --frozen-lockfile`         | 声明 ↔ 锁文件一致；供应链策略在干净安装下也通过                                                                   |
| 主门禁   | `pnpm prepush`                           | 仓库定义的整套推送前门禁：lint / oxlint / format / 类型 / 测试 / 边界 / 文档校验 / 发版锁步等。**以完整通过为准** |
| 全量构建 | `pnpm build`                             | 全 workspace 的构建链：Vite 系前端与桌面、tsdown 共享包 / SDK、SWC 后端、VitePress 文档与小程序 / 移动端产物      |
| 产物闸   | `pnpm walnut check:bundle-budget`        | admin 构建产物的入口闭包、登录闭包与重依赖分块没有因换打包器而变坏                                                |
| 文档站   | `pnpm walnut build:docs`                 | VitePress 生产构建与死链检查（`pnpm build` 也会跑到，单独跑便于确认）                                             |
| 变更面   | `git status --short` / `git diff --stat` | 只有预期的 catalog、lockfile、文档等；临时测量配置、环境与生成物不混进提交                                        |

`pnpm prepush` 的完整段落声明在 `tooling/scripts/src/ci/prepush.ts`，这里不复制清单。它包含 `openapi` 段时要求本机 PostgreSQL / Redis（开发默认 5432 / 6379）在线；**前置没起会像代码失败一样红**，先起库再重跑，不要把它记成工具链回归。在 WSL 里跑数据服务时，WSL 空闲退出会让 Windows 端连接突然 `ECONNREFUSED`；跑门禁期间需要让 distro 保持运行。`pnpm walnut lint:root` 里还有仓库自己的注释规则——注释别写批次日期/轮次，临时状态只用结构化的 `review-by: YYYY-MM-DD`。

若改的是语义或运行时依赖（不是只换构建/检查工具），还要在对应端做真实运行冒烟；`prepush` / `build` 再绿也不能替代。工具链升级至少要确保所有受影响的构建面都重新跑过，不能只挑 admin 一个。

## 5. 性能对比：先问「测什么」，再报数

**不要用上游的 benchmark 替代本仓实测，也不要把不同时段的数字放在同一张表里。** 最低做法：

1. 在同一台机器、同一个 worktree 上，以相同命令、相同配置、相同缓存状态对比基线版与升级版；交替多轮取中位数，报告样本量与极差。
2. Oxc 的 lint / format 可以直接计时：`node node_modules/oxlint/bin/oxlint --quiet` 与 `node node_modules/oxfmt/bin/oxfmt --check .`，先跑一次预热，再跑多轮取中位；同时记录处理的文件数。
3. Vite 的完整 admin 构建里有 `vite-plugin-checker`（ESLint + vue-tsc）和压缩/图片优化等其他插件，它们会把 Rolldown 的差异淹没。要单独测包体引擎，用**不入库**的临时 Vite 配置包一层并过滤掉 checker（需要时再过滤 compression），两版用同一份测量配置；同时记录产物文件数与大小，确认测的是同量的工作。
4. 内存用同一口径（例如 250ms 采样启动后的 Node 进程工作集之和的峰值），只报相对变化，并注意同一台机器上其他 Node 进程会污染样本。
5. 分开写「tool 层面」与「实际构建」的结论：Oxc lint/format 变快，不代表 Rolldown 打包也按同样比例变快；Rolldown 的收益可能主要是内存或上游大项目上的。

本批的基线、升级版与完整数字见 [Oxc 与 Rolldown 全仓升级验证报告](/content/reports/oxc-rolldown-upgrade-2026-12-24)。**测量脚本/配置是临时物，不要提交**；可复现的结论和命令写进报告。

## 6. 收尾

- 更新文档中描述「现在是什么」的地方；ADR / 行业调研 / 归档按各自时点保留、不追改。新增/变更的文档要登记侧边栏与章节索引。
- 在本章的工具链页或报告里写下：升级范围、残余版本及原因、验证结果、性能结论与未验边界。
- 回滚就是撤销 catalog + lockfile（以及文档）并重新 `pnpm install`；如果依赖升级需要改源码才能通过，先把改动与回滚点写清，不要把它藏进「升级」提交。
