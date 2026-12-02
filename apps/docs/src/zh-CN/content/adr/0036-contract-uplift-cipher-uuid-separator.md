# ADR-0036: 契约上收加密信封、UUID 判据与批量 id 分隔符（C1 / C2 / C4）

**Date:** 2026-12-02
**Status:** Accepted

## Context

三个跨端 wire 值此前两端各写一份：

- **C1 加密信封**：请求信封在 server `libs/rsa` 的 rsa service 与 admin 的请求加密拦截器各有一个
  同名 `CipherEnvelope` interface；响应信封由 server 组装 `{ cipher, key }`，admin 在响应解密
  拦截器直接解构，**没有命名 interface**。两侧字段一致靠人工同步。
- **C2 UUID 判据**：server 的 uuid pipe、`dept.controller` 的 parentId 校验、`pg-column-op`、
  `locale.pipe` 各写一份同形正则；admin 的 `list-filters` 另有一份私有副本。语法级判据
  （8-4-4-4-12 hex、不区分版本）相同，但改一处漏一处不会编译报错。
- **C4 批量 id 分隔符**：server 的 `WalnutAdminConstAppConfig.idSeparator` 与 admin
  `useTableAPI` 的 `join(',')` 是同一条 wire 约定。

这些漂移只在运行期表现为「前端判成 uuid、后端拒收」或「批量删除只删掉第一条」，没有任何编译门禁
能拦。[ADR 0023](./0023-contract-uplift-and-route-parity-gates.md) 已经确立「按值迁，不按库迁」
的方法；本篇是它在 C1 / C2 / C4 上的延续。S1 批已于 2026-12-02 落地。

## Decision 1: 按值迁，不按库迁

只把**值**（类型 / 判据 / 常量）上收 `@walnut/contract`；server 的 `@walnut-server/*` 命名空间
保持不变，不把任何 lib 提升为 workspace 包（[ADR 0007](./0007-backend-libs-not-workspace.md) 的
两条硬红线仍然成立：SWC 搬源码产物逃出 dist、tsdown / rolldown 不发射 `design:paramtypes`）。
server 侧只在**确实有公开消费面**时留 re-export 壳，调用点的 import 面尽量不动。

## Decision 2: C1 信封类型进既有 `crypto-wire`，请求 / 响应分开命名

`crypto-wire` 模块已经承载 `AES_GCM_WIRE` 长度常量与 `AppKeyTypeConst`，C1 是**在既有模块里补两个
interface**，不是新建模块：

- `CipherEnvelope`（请求）：`enc: 'AES_256_GCM'`、`key`、`iv`、`ct`、`tag`——admin 的请求加密
  拦截器构造，server 的 rsa service 解析。
- `CipherResponseEnvelope`（响应）：`cipher`、`key`——server 组装，admin 的响应解密拦截器注解。

两者**刻意分开命名**：方向不同、字段集不同，不合并成一个带可选字段的「万能信封」。C1 是纯类型
消费，两侧直接改 import，**不留 re-export 壳**。

## Decision 3: C2 UUID 判据进新 `id` 模块，server 不留公开壳

新模块 `@walnut/contract/id` 导出：

- `UUID_PATTERN`：语法级 8-4-4-4-12 hex，大小写不敏感，**不区分版本**（v4 `gen_random_uuid` /
  v7 `uuidv7` / v5 ETL 派生三种存量通道都要放行）。
- `isUuid(value: unknown): value is string`：非字符串（含 `null` / `undefined` / 数字）一律
  `false`。

`UUID_PATTERN` **不带 `g` / `y` 标志**，`.test()` 因而没有 `lastIndex` 状态；加全局标志会让同一
正则多次调用交替返回 true / false。判据函数由 uuid pipe / `pg-column-op` / `locale.pipe` /
`dept.controller` 内部直接调用，**没有公开壳可留**，各处改 import；admin 的 `list-filters` 删除
私有副本，改 `isUuid`。

## Decision 4: C4 分隔符进 `id`，是唯一留 re-export 壳的条目

`BATCH_ID_SEPARATOR = ','` 进 `@walnut/contract/id`。server 的 `libs/const` config 改 re-export
壳：转发常量，并让 `WalnutAdminConstAppConfig.idSeparator` 引用它；`WalnutAdminConstAppConfig`
的引用面不变。admin 的 `useTableAPI` 用 `BATCH_ID_SEPARATOR` 拼批量 id。

只有 C4 留壳，因为 server 的消费面是 **config 对象**（大量文件引用 `WalnutAdminConstAppConfig`），
改对象取值是一行；C1 是类型、C2 是函数，留壳只会多一个没有第二消费者的公共别名。

## Decision 5: 实施形态（S1 已落地）

| 条目              | 模块                           | 导出名                    | 消费方改法                                                               |
| ----------------- | ------------------------------ | ------------------------- | ------------------------------------------------------------------------ |
| C1 请求信封       | `@walnut/contract/crypto-wire` | `CipherEnvelope`          | admin 请求拦截器 / server rsa service 直接 import type                   |
| C1 响应信封       | `@walnut/contract/crypto-wire` | `CipherResponseEnvelope`  | admin 响应拦截器 / server rsa service 直接 import type                   |
| C2 UUID 判据      | `@walnut/contract/id`          | `UUID_PATTERN` / `isUuid` | server pipe 与 controller 直接 import；admin `list-filters` 删除本地副本 |
| C4 批量 id 分隔符 | `@walnut/contract/id`          | `BATCH_ID_SEPARATOR`      | admin 直接 import；server config 一行 re-export + 引用                   |

contract 每新增一个模块要动**五处注册面**：`src/<x>.ts`、`tsdown.config.ts` 的 entries、
`src/index.ts` 的具名 barrel（禁 `export *`、禁 default）、`package.json#exports`（`./*` 通配但
entries 门禁逐模块对账）、`__tests__/entries.drift.test.ts` 的预期。快照是显式变更：单独提交、
逐条说明新增键。`openapi:check` 保持零 diff（本批不碰 DTO / 装饰器）。

## Alternatives considered

- **新建一个 crypto-wire 模块**：该模块已经存在（AES-GCM 长度常量 + 密钥类型），新建会产生两个
  同义入口；C1 只是在既有模块补 interface。
- **请求 / 响应信封合并成一个带可选字段的万能信封**：两个方向字段集不同，合并后每个消费方都要
  猜哪些字段可选；分开命名让类型直接表达方向。
- **C2 也在 server 留公开 re-export 壳**：判据在 pipe / repository 内部直接调用，没有公开消费面；
  留壳等于制造一个零消费者的公共 API。
- **C4 也直接改 import、不留壳**：server 侧引用的是 `WalnutAdminConstAppConfig` 对象，直接改
  import 会扩散到所有引用 config 的文件；一行常量转发即可保持引用面不变。
- **维持两端各写一份 + 人工同步**：这正是本篇要消除的漂移源；两侧的值不会因为「记得同步」而
  保持一致，只会因为只有一份而保持一致。

## Consequences

- 正面：三个 wire 值只剩一个家；UUID 判据的版本无关口径写进 contract 注释，测试副本也消费
  `UUID_PATTERN`；admin 与 server 的 import 面变化最小。
- 负面：contract 每加一个值就要维护五处注册面与一次快照 diff；快照变更是显式契约变更，必须单独
  审阅（不要顺手重生成其他包快照）。
- 中性：**migration 拿不到 `@walnut-server/*` 与 `@/` 别名**，值上收后 migration 里的 SQL /
  字面量仍要抄一份；C2 / C4 的 drift 门禁不能删，删它等于让 migration 与真源静默漂移。
- 中性：C3（设备 id 形态）不在本篇范围——它前端无消费者，只补 e2e 三份副本的 drift 门禁，
  暂不搬值。它是「门禁优先于上收」的对照案例。

## Related

- [ADR 0023](./0023-contract-uplift-and-route-parity-gates.md) — 按值迁与 re-export 壳的方法来源
- [ADR 0007](./0007-backend-libs-not-workspace.md) — 后端 lib 不升 workspace 包的两条硬红线
- [ADR 0004](./0004-direct-contract-consumption.md) — 直接消费 contract，不加包装层
- [package 抽离实施计划](../plans/package-extraction-plan.md) — S1 / S2 的批次与验收
- [package 抽离调研](../industry-research/package-extraction-research.md) — C1-C4 的双写盘点
