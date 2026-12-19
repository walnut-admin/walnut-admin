# `@walnut/client`

> 浏览器 API + Vue composables —— 前端唯一允许直接碰 DOM / Web Crypto / IndexedDB 的共享包。

|               |                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/client`                                                                                                  |
| 平台 / 运行时 | `platform: web` · `type: client` · `runtime: dom` + `web-crypto` + `vue`（`package.json` 的 `walnut` 块）                       |
| 消费方式      | 纯源码直消费（JIT）：`exports` 直接指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 任务显式声明空 `outputs`） |

## 它是什么

`src/` 按「需要哪种运行时 API」分块（ADR 0006），这是本包最该被记住的一件事：

- `browser/` —— 只用浏览器 API、**不依赖 Vue**：`crypto/`（RSA-OAEP / AES-GCM / HMAC-SHA256 / HKDF 的 Web Crypto 包装 + `const.ts` 算法常量 + `transformer.ts` 字节/Base64/Hex/UTF-8 变换）、`file/`（base64 ↔ Blob、四个下载函数）、`cookie.ts`、`window/base64.ts`、`shared.ts`（设备与浏览器能力探测，并 re-export `@walnut/utils/object-paths`）
- `hooks/` —— Vue composable：`core/`（`useState` / `useProps` / `useContext` / `useLocalRefresh`）、`vueuse/`（vueuse 薄封装）、`web/`、`component/`
- `persistent/` —— 存储子系统：`storage/`（sync / async 两个与 `ref` 同形的 composable；过期定时器逻辑内联在其中）、`storage-vault/`（**Web storage vault adapter**：`web.ts` 的 `WebStorageVault` / `openWebStorageVault` 状态机 + `legacy.ts` 的旧密文只读解码；2026-12-19 Round5 从 `@walnut/storage-sdk` 迁入）、`idb/`（IndexedDB keyring port + `createStorageVault` / `getStorageVault` 单例 + admin namespace / legacy allowlist 常量）、`enhance/`（AES-GCM 走 Web storage vault：non-extractable 主密钥 + v2 记录 + 旧 extractable 值自动迁移；Base64 增强层仍原样。`async.ts` / `sync.ts` 是给任意 `Storage` 套透明加解密的装饰器，2026-11 从 `@walnut/utils` 搬来）
- `types/` —— Vue 专属类型声明（`.d.ts`）
- `api/` —— 宿主无关的 CRUD 客户端：`base.ts` 的 `BaseAPI` / `BaseAPIType`（泛型 CRUD 请求面，HTTP 客户端经 `client: () => BaseAPIHttpClient` **函数注入**，不 import 宿主实例）与 `path.ts` 的路由模板填参 / 拼接 helper（`fillRoute` / `appendRoute`）。2026-12 B1 从 admin 的 `api/base.ts` / `api/path.ts` 下沉，admin 保留 re-export + `getAppAxios` 绑定层
- `queue.ts`、`regex.ts` —— 顶层单文件：`SingletonPromise<T>`（并发去重）与 `isEmailAddress` / `isPhoneNumber`（全锚定）。这两个不依赖浏览器 API，留在这里的理由是**消费者位置与当前批次范围**：2026-11 批次 4（决策 D7）从 `@walnut/utils` 下沉到这里，当时只有前端消费；将来出现跨端消费者时，按 ADR 0035 的纯度判据（零平台专有 API + ≥1 消费者）迁回 platform-any，而不是「纯函数不能上提」。

**边界**：`@walnut/utils`（platform-any）的准入是 ADR 0035 的**纯度判据** —— 零平台专有 API + ≥1 真实消费者，消费者只在前端不影响准入；密码学 / 安全类另加「两端逐字节同源」（`sign-raw` / `object-paths`）。所以本包只放依赖 Vue / 浏览器 API 的工具，纯函数不要仅因「只有前端消费」就留在这里。跨端共享的类型与常量进 `@walnut/types` / `@walnut/contract`；HTTP 机制进 `@walnut/http`；UI 组件进 `@walnut/ui`（2026-12 批次 1 起）。本包不能被 `@walnut/server` 引用 —— turbo 边界（`backend` → deny `platform-web`）与 ESLint（`@walnut/eslint-config/nest` 的 `no-restricted-imports`）各拦一道。

## 导出面

| 入口        | 指向               | 内容                                                                                                                |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `./*`       | `src/*.ts`         | 逐文件子路径 —— **这就是本包的公共面**：`@walnut/client/browser/cookie`、`@walnut/client/persistent/storage/sync` … |
| `./types/*` | `src/types/*.d.ts` | 纯类型子路径（`types/vue-ref`、`types/vue-object-key`）                                                             |

**没有桶入口**（`.`）：2026-11 批次 4 删掉了 `src/index.ts`（决策 D8、ADR 0013 修订）。
判据不是「桶本身好或不好」，而是「有没有真实消费者」—— 那个 barrel 的 54 个导出在全仓的
裸包名 import 站点是 **0**（admin 一律走子路径），所以它不构成公共面，只是一个会误导
`knip` 的「假入口」。子路径才是有消费者的那一面：

| 分组                                       | 代表导出（经子路径取）                                                                                                                                                                                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser/cookie`                           | `Cookie` 类 + `getCookie` / `setCookie` / `removeCookie`                                                                                                                                                                                           |
| `browser/crypto/**`                        | `aesGcmEncrypt` / `aesGcmDecrypt`、`generateAes256Key`、`generateRsaOaepKeyPair`、`deriveApiSignKey`、`hmacSha256`、`importRsaPublicKey`、`importAesKeyFromRaw` / `exportAesKeyToRaw`                                                              |
| `browser/file/**`                          | `base64ToBlob` / `blobToBase64` / `imgUrlToBase64`、`downloadByBlob` / `downloadByBase64` / `downloadByUrl` / `downloadByOnlineUrl`                                                                                                                |
| `browser/shared` + `browser/window/base64` | `detectDeviceType`、`getBoolean`、`getFunctionBoolean`、`getCPUCoreCount`、`getMemoryGB`、`getGPUArchitecture`、`getIsInIncognitoMode`、`isInSetup`、`getDefaultSlotText`、`watob` / `wbtoa`                                                       |
| `browser/window/open`                      | `openOAuthWindow`（固定 600×900 的 OAuth 弹窗；不加 `noopener`，调用方依赖返回窗口 `close()`）                                                                                                                                                     |
| `hooks/**`                                 | `useState`、`useProps`（+ 类型 `IHooksUseProps`）、`useContext`、`localRefreshFlag` / `toggleLocalRefreshFlag`、vueuse 薄封装（`useSharedBattery` / `useSharedNetwork` / `useWindowResize` …）、`useBlob`、`useLinkTag`、`useGlobalAsyncComponent` |
| `hooks/web/useDarkMode`                    | `createDarkMode` / `useDarkMode`（共享单例：可写 `isDark` + `toggleDark`，含 View Transition 扩散动画与 vueuse `useDark` 持久化）                                                                                                                  |
| `persistent/**`                            | `enhancedAesGcmLocalStorage`、`enhancedBase64LocalStorage`、`getStorageIdbKey`、`removeStorageItemsContaining`                                                                                                                                     |
| `persistent/storage-vault/**`              | `openWebStorageVault` / `WebStorageVault` / `createNonExtractableVaultKey`（`web`）、`decryptLegacyValue`（`legacy`）：Web adapter + 旧主密钥迁移（普通消费方一般经 `enhancedAesGcmLocalStorage` 间接使用）                                        |

## 怎么用

```ts
// 1. 与 ref 同形：初值取自 localStorage，之后 deep watch + 防抖写回
import { useAppStorageSync } from '@walnut/client/persistent/storage/sync'

const scrollTop = useAppStorageSync<Record<string, number>>('scroll-top', {})
scrollTop.value.dashboard = 320
```

```ts
// 2. Web Crypto 子路径：AES-256-GCM（默认产出 iv|ciphertext|tag 的 Base64）
import { generateAes256Key } from '@walnut/client/browser/crypto/shared'
import { aesGcmDecrypt, aesGcmEncrypt } from '@walnut/client/browser/crypto/symmetric/aes-gcm'

const key = await generateAes256Key()
const cipher = await aesGcmEncrypt(key, 'hello')
const plain = await aesGcmDecrypt(key, cipher) // 解不开时返回 null，不抛
```

## 依赖与边界

- **运行期依赖**：`@vueuse/core`、`@walnut/api-types`（`api/path.ts` 的 `ApiPath` / `ApiPathPrefix` 约束）、`@walnut/contract`（`browser/crypto/const.ts` 从 `AES_GCM_WIRE` 派生算法常量，`api/base.ts` 用分页契约）、`@walnut/crypto-sdk`（AES/RSA 原语兼容层的真实实现）、`@walnut/storage-sdk`（**仅核心**：v2 记录 / AAD / keyring / SecureVault）、`@walnut/types`、`@walnut/utils`（只剩 `object-paths` 一个入口）、`detectincognitojs`、`easy-fns-ts`、`idb`、`js-base64`（`browser/crypto/transformer.ts`）、`lodash-es`、`superjson`（版本一律经 `catalog:`）。Web vault adapter 在本包 `persistent/storage-vault`，不再由 storage-sdk 提供。
- **peerDependencies**：`vue` —— 单例由宿主 app 提供；2026-08-08 从 `dependencies` 移入 peer。
- **谁依赖它**：`@walnut/admin`（`workspace:*`）。它自己既不依赖 `@walnut/http`，也不依赖 admin 的组件树。
- **turbo 标签**：`shared` + `platform-web` —— `shared` 不得依赖任何 app 包，`platform-any` / `platform-node` 不得依赖 `platform-web`。

## Web storage vault adapter（2026-12-19 Round5 从 storage-sdk 迁入）

**为什么在 client**：`@walnut/storage-sdk` 是 platform-any 核心（记录 v2 / AAD / keyring / SecureVault）。Web adapter 依赖 localStorage 形状、IndexedDB keyring、`navigator.locks` 与旧 Web 密文格式，并带 admin 业务迁移白名单 —— 属于 Web 端 adapter / admin 数据迁移，不是通用存储核心。Round5 将其从 SDK 移出，SDK 不再导出 `WebStorageVault` / `openWebStorageVault` / `decryptLegacyValue` 等，红线测试禁止它们回流。

**文件与接线**

- `persistent/storage-vault/web.ts`：`WebStorageVault` / `openWebStorageVault` / `createNonExtractableVaultKey`、`WebVaultKeyringPort` / `WebLockRunner` / `MigrationResult` 类型。只用注入端口，不直接读 DOM 全局。
- `persistent/storage-vault/legacy.ts`：旧 `enhancedAesGcmLocalStorage` 密文 `base64(iv|ct|tag)` 的只读解码（仅迁移期；v1 永不回写）。
- `persistent/storage-vault/__tests__/fakes.ts`：内存 KV / keyring / 旧密钥 / 共享锁测试替身（随 adapter 迁入）。
- `persistent/idb/index.ts`：`createIdbKeyringPort`（单 readwrite 事务二次检查 + revision CAS，含旧 `aes-gcm-master` 读取/删除）、`createStorageVault` / `getStorageVault`、`getCrossTabLock`（Web Locks 不可用时退化为进程内队列）。**admin 业务常量留在端 adapter**：`ENHANCED_STORAGE_NAMESPACE = 'walnut-admin.local-storage'`、`LEGACY_ENCRYPTED_STORAGE_KEYS = WA__RSA_PUBLIC_KEY / WA__RSA_PRIVATE_KEY / WA__REMEMBER`（不再出现在 SDK）。
- `persistent/enhance/index.ts`：`enhancedAesGcmLocalStorage(true)` 包装 vault 为 `IStorageAsync`（`length` / `key()` 仍为 localStorage 视图）。
- admin 接线：`app-security` 的 RSA 两字段（30 天 TTL）与 `user-auth` 的 remember 经 `enhancedAesGcmLocalStorage(true)` 自动走新层；PEM 形状 / 字段名 / TTL 不变。

**迁移状态机**（`MigrationResult.status`）

| 现状                                        | 行为                                                                             | 结果                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 无 keyring、无旧 key                        | 生成 non-extractable keyring → 只写 v2                                           | `no-legacy`                                                |
| 无 keyring、有旧 `aes-gcm-master`           | 建 keyring → `legacyKeys` 逐个迁移 → 全部校验 → 删旧 key                         | `complete`                                                 |
| 有 keyring、有旧 key（崩溃 / 部分失败恢复） | 已是合法 v2 的键校验后计入 `alreadyMigrated`；其余按旧密文迁移；全通过才删旧 key | `complete`；若仍有失败 → `failed`                          |
| 有 keyring、无旧 key                        | 正常 v2 读写                                                                     | `no-legacy`（首启后 `getMigrationState()` 仍保留上次结果） |
| 有旧 key 但 `legacyKeys` 为空               | 不迁移、不删；旧值仍可双读，新写 v2                                              | `legacy-readonly`                                          |

迁移细节：只检查 `legacyKeys` 白名单（其它 key 不读不删）；允许值 = 缺失 / 合法 v2（过期删掉也算 OK）/ 旧格式按旧 key 解密后写 v2（新 key + AAD + 回读校验）；任一键失败 → `failed` 且**保留旧 key** 供双读，已成功者已是 v2，`migrateLegacy()` 幂等重试；全部通过才 `deleteLegacyKey()`（删除失败 → `failed`，下次重试）；旧 key 只被读、不参与新写 / keyring / AAD；迁移后旧格式值 fail-closed（白名单键 → `missing-key`，其它 → `corrupt`，永不回退明文 / 静默 null）。

**测试**：`src/persistent/storage-vault/web.test.ts`（11 tests：新装 non-extractable / 并发首启与 rotate / 迁移成功 / 部分失败双读 / 崩溃恢复 / legacy-readonly / RSA 响应端到端 / 无关 key 不动）、`idb/index.test.ts`（6 tests：IDB keyring + 迁移）、`enhance/index.test.ts`（3 tests）。`pnpm --filter @walnut/client test` = **22 files / 130 tests**；`@walnut/admin` = **56 files / 494 tests**（2026-12-19 Round6 最终口径，`main6-test2.log`）。

**Round5 审计修复**：`persistent/storage/async.ts` 的 `useAppStorageAsync.read()` 现将 `getItem` 纳入 try，单条 `corrupt / missing-key / unsupported / version` 读错误按缺失移除并重建默认值（`837c953d`）；`unavailable` / 未知错误仍 fail-closed。真实 `WebStorageVault` 坏 legacy 值自愈用例已补（`enhance/index.test.ts`）。见 [Round5 四 SDK 独立审计](../../../apps/docs/src/zh-CN/content/monorepo/sdk-audit-round5.md)。

**已知残留**：admin 的 namespace / legacy allowlist 常量仍在本包 `persistent/idb/index.ts`（端 adapter 配置，不在 SDK）；若要进一步下沉到 `apps/admin`，需把配置注入 `createStorageVault` 并保证 AAD namespace 与既有安装（`walnut-admin.local-storage`）兼容，本轮不做。

## 已知限制与延后工作

- **用例面很窄**：`vitest.config.ts`（jsdom + `@vitejs/plugin-vue`）与 `test: vitest run --passWithNoTests` 都在，但包内只有 `src/browser/__tests__/shared.test.ts` 一个用例文件（覆盖 `browser/shared.ts` 的纯函数面，D7 下沉后与 `@walnut/utils` 的同源断言仍在这里对拍）；ADR 0015 给本包定的覆盖率目标是 80%，离得更远的是用例数量而不是配置。
- **`browser/shared.ts` 混了两类东西**：`detectDeviceType` / `getCPUCoreCount` 需要浏览器，而 `getBoolean` / `getFunctionBoolean` / `objectToPaths` / `pathsToObject` 是纯函数 —— ADR 0017 §4「已知问题」记的就是这条（Phase 2 可考虑分离）。
- **ADR 0017 §4 的「从 apps/admin 迁入」清单没走完**：`utils/persistent/migrate.ts`（`setupStorageMigrations()`）、`utils/window/open.ts` 里的 `openExternalLink`（仍直接 import `@/router/routes/mainout`，路由图是 app 专属）、`hooks/component/useCountdown.ts`、`hooks/component/useDriver.ts` 至今留在 admin —— 对照 ADR 0017 §4 的迁入表与实际文件位置；同表中 `Cookie` 一条已完成：shim 已删，admin 消费方直连 `@walnut/client/browser/cookie`。2026-12 M3 已迁入 `openOAuthWindow`（`browser/window/open`）与暗色模式控制器（`hooks/web/useDarkMode`），admin 只留 `useAppDark` wrapper 与 `openExternalLink`。
- **持久化载荷里的 `_v` 没有消费方**：`storage/{sync,async}.ts` 写入时都记 `_v: version`（包版本），但读回只解析 `v` 与 `e`（过期时间），全仓对 `_v` 只有这两处写入 + 类型声明 —— 也就是说跨版本迁移仍由 admin 的 `utils/persistent/migrate.ts` 承担，而它正是上面那条未迁入的清单成员。
- **`./types/*` 只能 `import type`**：该子路径映射到 `src/types/*.d.ts`，运行时 import 会落到没有 JS 产物的文件；要取值就走 `./*`。

## 相关

- [ADR 0005：前端 only 走 JIT、共享包走 CJS 构建](../../../apps/docs/src/zh-CN/content/adr/0005-jit-vs-build.md)
- [ADR 0006：按运行时 API 分层](../../../apps/docs/src/zh-CN/content/adr/0006-runtime-api-separation.md)
- [ADR 0013：桶导出策略](../../../apps/docs/src/zh-CN/content/adr/0013-barrel-exports-policy.md)
- [ADR 0015：测试策略](../../../apps/docs/src/zh-CN/content/adr/0015-testing-strategy.md)
- [ADR 0017：Package 重组（§4 是本包）](../../../apps/docs/src/zh-CN/content/adr/0017-package-reorganization.md)
- [Monorepo 架构总览](../../../apps/docs/src/zh-CN/content/monorepo/index.md) ｜ [架构待办](../../../apps/docs/src/zh-CN/content/monorepo/architecture-todo.md)
- [apps/admin 指引](../../../apps/admin/AGENTS.md)（store 与组件约定）
