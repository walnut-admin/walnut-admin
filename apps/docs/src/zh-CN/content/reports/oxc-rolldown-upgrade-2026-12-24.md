---
docType: report
owner: monorepo
---

# Oxc 与 Rolldown 全仓升级验证（2026-12-24）

> **这份报告是时点快照**：分支 `chore/oxc-rolldown-major`，起点 `origin/main` 的 `170c1262b`，在独立 worktree 中完成，并作为升级 PR 提交；未发版。环境：Windows 11 26200、Intel i7-8700（12 逻辑核）、64 GB 内存、Node 24.24.0、pnpm 12.30.1。
>
> **范围**：只改 `pnpm-workspace.yaml` 的 catalog / 冷却期豁免与 `pnpm-lock.yaml`，加上本章文档；没有业务源码改动。工具链现状见 [Oxc 与 Rolldown 工具链](/content/dependencies/oxc-rolldown)，升级方法见 [依赖升级与验证](/content/dependencies/upgrade)。

## 1. 版本与升级范围

| 包                     | 升级前    | 升级后    | 渠道                                               |
| ---------------------- | --------- | --------- | -------------------------------------------------- |
| `oxlint`               | `1.98.0`  | `1.99.0`  | 直接 devDependency，catalog                        |
| `eslint-plugin-oxlint` | `1.98.0`  | `1.99.0`  | `@walnut/eslint-config`，与 oxlint 锁步            |
| `oxfmt`                | `0.83.0`  | `0.84.0`  | 直接 devDependency，catalog                        |
| `vite`                 | `8.4.4`   | `8.4.6`   | 直接 devDependency（6 个 workspace 消费），catalog |
| `tsdown`               | `0.23.11` | `0.23.12` | 8 个共享包 / SDK 构建，catalog                     |
| `tsrs`                 | `7.1.0`   | `7.1.0`   | 已是 registry latest，不在本批                     |

实际解析的 Rolldown：`1.5.1 → 1.6.0`（Vite 8.4.6 与 tsdown 0.23.12 的 `rolldown ~1.6.0`）。`pnpm why oxlint -r` 只剩 `1.99.0`。`pnpm why rolldown -r` 还保留上游钉住的两条线：`electron-vite@6.0.0` 的 `1.2.19`、`weapp-vite@7.14.0` 的 `1.3.4`；没有用全局 override 强推。快照时 registry 最新 `electron-vite` 仍是 6.0.0，`weapp-vite@7.16.0` 钉的还是 `1.5.1`（Vite `8.4.5`）。

`pnpm-workspace.yaml` 新增的冷却期豁免（只针对本次实际解析的版本）：`rolldown@1.6.0`、`@rolldown/binding-*@1.6.0`、`tsdown@0.23.12`、`vite@8.4.6`；`review-by: 2026-12-25`。下一次 install 前满 24h 后应复核并删除。首次 `pnpm install` 被 `minimumReleaseAge` 拦下（共 19 个未满龄解析项，其中 17 个是 Rolldown 各平台 binary），策略没有关闭。

## 2. 验证

核心验证读数（2026-12-24 21:52–22:08 +08）：

| 命令                                | 结果         | 读数                                                                                                                           |
| ----------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`    | PASS         | 声明与 lock 一致，供应链策略重检通过                                                                                           |
| `pnpm prepush`                      | PASS（重跑） | 44 / 44 段真跑通过；总 131.0 s                                                                                                 |
| `pnpm build`                        | PASS         | 29 / 29 tasks；Turbo 1m50.561s（墙钟 111.3 s）；覆盖 admin / desktop / miniapp / mobile-app / docs / server 与共享包           |
| `pnpm walnut check:bundle-budget`   | PASS         | 入口闭包 gzip 681,072 / 983,040 B（69.3%）；登录页闭包 789,635 / 1,048,576 B（75.3%）；20 个重依赖全在闭包外；0 个 `.map` 残留 |
| `pnpm walnut build:docs`            | PASS         | VitePress 死链构建通过；379 页 / 110,447 词入索引；构建 53.52 s                                                                |
| `pnpm -C apps/server openapi:check` | PASS         | WSL 的 PG / Redis 在线后导出 / 生成 / diff 全通过                                                                              |
| `pnpm walnut lint:root`             | PASS         | 注释去掉日期这种临时信息后通过（仓库的 `no-temporary-comment` 规则）                                                           |

最终 `prepush` 的第一遍只在 `@walnut/mobile-app` 的 `src/crypto/session-key/backend.test.ts` 失败了一条（“注入 fake IDB → auto 选 WebCrypto…” 得到 `pure-js` 而不是 `webcrypto`；该包当时 514 passed / 1 failed），其余 43 段通过。该文件单独重跑 6 / 6、整个 `@walnut/mobile-app` 单独重跑 515 / 515 都通过；按原命令重跑完整 `prepush` 得到 44 / 44 全绿。这个在并发负载下出现一次的瞬时失败（Vitest 配置为 `isolate: false`）**留档、未复现、未定位根因，也未证明与本批依赖有关**，不能据此声称“绝对零 flake”。

收尾时远端 `main` 前进了 4 个只改 docs / skills 的提交，分支已快进到 `170c1262b`，保留两条报告入口后重跑最终树：`pnpm install --frozen-lockfile`、`pnpm build`（29 / 29，墙钟 86.6 s，暖缓存）、`pnpm walnut check:bundle-budget`、`pnpm prepush`（44 / 44，59.6 s，暖缓存）全部通过。

## 3. 性能对比

**方法**：在同一台机器上，用一个从同一 `origin/main` 建出的临时基线 worktree（旧锁文件）与升级 worktree 交错跑；除特别说明外每项取中位数。本仓在 Windows 原生进程上测量，绝对耗时受机器上其它开发进程影响，所以不拿不同时间点的数硬比。

### Oxc（7 轮，`node` 直接执行 CLI）

| 命令                                          | 基线   | 升级后 | 变化 |
| --------------------------------------------- | ------ | ------ | ---- |
| `node node_modules/oxlint/bin/oxlint --quiet` | 410 ms | 260 ms | −37% |
| `node node_modules/oxfmt/bin/oxfmt --check .` | 664 ms | 430 ms | −35% |

两次均 0 warning / 0 error；分别在 3957 / 4684 个文件上测得（新文档未写入时）。这是本批**明确且可重复的收益**。

### Vite / Rolldown（admin 构建）

`vite-plugin-checker` 的 ESLint + vue-tsc 占了大部分耗时，且与打包器无关，所以先把它过滤掉（同一份临时测量配置，不入库）。

| 场景                                       | 指标                      | 基线（Vite 8.4.4 / Rolldown 1.5.1） | 升级后（Vite 8.4.6 / Rolldown 1.6.0） | 变化            |
| ------------------------------------------ | ------------------------- | ----------------------------------- | ------------------------------------- | --------------- |
| 去掉 checker、保留 compression（7 轮交错） | 墙钟中位                  | 17.27 s                             | 19.59 s                               | +13.5%          |
| 同上                                       | Vite 自报 `built in` 中位 | 10.97 s                             | 13.34 s                               | +21.6%          |
| 同上                                       | 峰值 Node 工作集聚合      | 1541.8 MB                           | 1453.4 MB                             | −5.7%           |
| 再去掉 compression（3 轮交错）             | 墙钟中位                  | 10.27 s                             | 10.18 s                               | −0.9%（噪声内） |
| 同上                                       | 峰值 Node 工作集聚合      | 1514.2 MB                           | 1418.7 MB                             | −6.3%           |

增量落在 `vite-plugin-compression:runner` 的 `generateBundle` 阶段（7 轮：基线 4.2–5.1 s，升级后 5.7–6.4 s）。核心 Rolldown 构建时间基本持平、内存小幅下降；**默认 admin 构建的压缩环节变慢**，所以不能把它总结为“全面大幅提速”。两版构建产物文件数一致（1312），JS 总体积 11.45 → 11.43 MB、总量 19.07 → 19.04 MB（文件几乎同量）。

### tsdown（共享包构建）

| 场景                                             | 基线               | 升级后             | 说明   |
| ------------------------------------------------ | ------------------ | ------------------ | ------ |
| `@walnut/utils` `tsdown`（5 轮交错，墙钟中位）   | 298 ms             | 298 ms             | 持平   |
| `@walnut/storage-sdk` `tsdown`（2 轮交错，墙钟） | 8.36 / 8.09 s      | 7.84 / 8.38 s      | 噪声内 |
| 同上峰值 Node 工作集聚合                         | 1118.1 / 1099.6 MB | 1120.7 / 1084.7 MB | 平     |

上游 [Rolldown v1.6.0](https://github.com/rolldown/rolldown/releases/tag/v1.6.0) 的发布说明称峰值内存低 9%–27%、构建耗时基本持平（Apple M4 Pro 上的上游基准）；本仓的实测方向一致但幅度小得多。**升级结论**：正确性侧无回归；Oxc lint/format 提速明显，Rolldown 不是全仓大幅提速，取舍应看是否接受 admin 构建多约 2.3 s 换约 6% 的内存下降。上游 breaking（入口 `export * from '<external>'` 在 CJS / IIFE / UMD 的输出语义）在本仓没有命中：`packages/` 内被 Rolldown 打包的源码里 `export *` 都是相对内部模块；唯一的非相对再导出在 server 的 `permission-matcher.ts`，由 SWC 编译（不经过 Rolldown）；所有 SDK / contract 的 CJS / IIFE 产物校验与构建通过。

## 4. 环境与验证边界

- 仓库 `prepush` 的 `openapi` 段曾因本机未起 WSL 数据服务而连不上 PG（`ECONNREFUSED 127.0.0.1:5432`）；启动 WSL、给 distro 保持运行后 `pnpm -C apps/server openapi:check` 通过。WSL 空闲退出不是依赖回归。
- `pnpm peers check` 仍报告 3 项既有 peer 范围错位（server 的 `typescript` 对 `tsconfck` / `madge`，api-types 的 `typescript` 对 `openapi-typescript`，vite-config 的 `vite` 对 `vite-plugin-restart`）；在临时基线 worktree 上同样存在，非本批引入。`pnpm install` 的 “2 peer dependencies have issues” 即这两类汇总。
- 本报告没有跑浏览器 E2E / 真机 / 桌面壳打包与安装器：本批改的是构建与检查工具，`prepush`、全量构建、产物闸、文档构建与 Oxc / Rolldown 的双侧构建对比已覆盖相应链；没有把它写成端到端验收。
- 已提交为升级 PR；未发布。临时基线 worktree、测量配置与 `.env` 本地产物不进入变更。
