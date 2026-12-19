# `@walnut/storage-sdk`

本地加密存储 SDK：**记录 v2 + AAD**、**keyring generation / `kid` 轮换与双读**、**命名空间加密 KV（SecureVault）**、以及 **Web adapter（localStorage 记录 + IndexedDB keyring + 旧 extractable 主密钥迁移）**。

> 日期：2026-12-19 Round5（Round3 实现 + 打包一致化） · 位置 `packages/platform-any/sdk/storage` · 运行时 source-first（`source` 条件读 `src/`；构建产物在 gitignored `dist/`） · 运行时依赖仅 `@walnut/crypto-sdk`。
> 纯 TS：**不碰 DOM / wx / Capacitor / HTTP / UI / 业务码**；平台原语（KV、keyring 持久化、跨标签锁）全部由调用方以端口注入 —— 红线测试机械扫描。
> 相关：`@walnut/crypto-sdk`（AES-GCM / RSA 原语）、`packages/platform-web/client/src/persistent/{idb,enhance}`（真实 Web 接入）、`apps/docs/.../plans/storage-crypto-sdk-plan.md`。

## 1. 导出面

显式导出（无 `export *`），按职责分四层：

| 层             | 导出                                                                                                                                                                                      | 说明                                                                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 错误           | `StorageError`、`isStorageError`、`StorageErrorCode`、`StorageErrorOperation`                                                                                                             | typed、无密（不含明文 / 密文 / key 字节 / PEM / 底层异常 message）；`code`: `corrupt` / `missing-key` / `unsupported` / `version` / `invalid-input` / `payload-too-large` / `write-failed` / `keyring-conflict` / `unavailable`  |
| 记录 v2        | `sealRecord`、`openRecord`、`parseRecord`、`encodeRecord`、`buildRecordAad`、`normalizeExpiration`、`assertNamespace`、`assertRecordKey`、`assertKid`、`isEncodedRecord`、常量            | 格式与 AAD 见 §2；`key` 可为 Web `CryptoKey` 或 raw 32B `Uint8Array`（经注入 `crypto` 或默认 WebCrypto import）                                                                                                                  |
| Keyring        | `Keyring`、`assertKeyringState`、`zeroizeBytes`；类型 `KeyringPort` / `KeyringState` / `KeyringKeyRecord` / `KeyringOptions` / `RotateResult` / `StorageKey`                              | `open` / `restore` / `currentKid` / `currentKey` / `getKey` / `resolveKey` / `refresh` / `rotate` / `retire` / `list` / `clearMemory`；默认生成 non-extractable `CryptoKey`，适配器可用 `generateKey` 注入 raw 32B key（见 §10） |
| Vault          | `SecureVault`；类型 `VaultStoragePort` / `SecureVaultOptions` / `VaultSetOptions` / `ReencryptSummary`                                                                                    | `get / getJson / has / set / setJson / remove / clear / keys / reencryptAll`                                                                                                                                                     |
| Web adapter    | `openWebStorageVault`、`WebStorageVault`、`createNonExtractableVaultKey`；类型 `WebStorageVaultOptions` / `WebVaultKeyringPort` / `WebLockRunner` / `MigrationResult` / `WebRotateResult` | §3 迁移状态机                                                                                                                                                                                                                    |
| 旧格式（只读） | `decryptLegacyValue`                                                                                                                                                                      | 仅迁移期解旧 `base64(iv\|ct\|tag)`（无 AAD）；不再写回                                                                                                                                                                           |

## 2. 记录 v2 与 AAD

存储字符串（localStorage 值 / 任意 KV）：

```text
walnut-storage:v2:{"v":2,"alg":"AES-256-GCM","kid":"k1-0123456789abcdef","ns":"walnut-admin.local-storage","iv":"…","ct":"…","tag":"…","exp":1893456000000}
```

- 前缀 `walnut-storage:v2:` 让 v2 记录自描述；旧 v1 值是 `base64(iv|ct|tag)`，无需猜测即可区分。字段 `v, alg, kid, ns, iv, ct, tag` 必填，`exp` 可选；**未知字段 / 缺字段 / 非规范 base64 一律拒绝**（`corrupt`）。
- `v !== 2` → `version`；`alg !== 'AES-256-GCM'` → `unsupported`；`iv` = 12B、`tag` = 16B；`ct` 0..512 KiB；序列化记录上限 1.5M 字符（超限 `payload-too-large` / `corrupt`）。
- `exp` 为绝对过期时间（epoch ms），**写进 AAD**；`get` 时过期记录按「不存在」处理并尽力删除（返回 `null` 是过期语义，不是吞损坏）。
- 每次 `sealRecord` 由 crypto-sdk 生成**新的 12B 随机 IV**；不存在调用方复用 nonce 的 API。

**AAD**（域名分离、规范 JSON 数组，UTF-8）：

```text
["walnut-storage-record-v2", ns, recordKey, kid, v, alg, exp ?? null]
```

绑定 **namespace + 逻辑记录 key + kid + 版本 + 算法 + 过期**。测试覆盖：把密文搬到别的记录 key / 改 `kid` / 改 `exp` → 认证失败（`corrupt`）；换 namespace → `namespace-mismatch`；改 `v` → `version`；改 `alg` → `unsupported`；篡改 ct/tag/iv / 错 key → `corrupt`。`parseRecord` 拒绝非记录、坏 JSON、缺字段、未知字段、错类型、超限、非规范 base64。

> 注意：`ns` 是 **AAD 域**，不是 localStorage key 前缀。多个 namespace 共用同一个 `VaultStoragePort` 时，调用方必须让各 namespace 的逻辑 key 不相交，否则会相互覆盖；`clear()` 只删「解析后 `ns` 等于本 vault」的记录。

固定 KAT（`src/record.test.ts`）：test-only key `00..1f`、IV `00..0b`、AAD 由 `buildRecordAad` 生成，crypto-sdk 的 AES-GCM 输出与 Node `createCipheriv`（`setAAD`）逐字节对拍，并断言 `openRecord` 能解。另含 0 / ASCII / 中文 emoji / 100KB 往返、每次 IV 不同、错 key 等。

## 3. Keyring：generation / kid / 轮换 / 双读 / 零化

持久状态（由 `KeyringPort` 存；Web 为 IDB `vault/keyStore/vault-keyring-v2`）：

```ts
interface KeyringState {
  revision: number // CAS 版本，每次持久修改 +1
  currentKid: string
  nextGeneration: number
  keys: { kid: string; generation: number; createdAt: number; key: CryptoKey }[]
}
```

- 初始：`generateAes256Key({ extractable: false })`（crypto-sdk 默认；**不修改共享默认**）→ `kid = k<generation>-<16 hex>`，`revision = 1`，`nextGeneration = 2`。
- 端口合同：`load()`、`createIfAbsent(candidate)`（原子：不存在才写，返回 winner）、`replace(expectedRevision, next)`（revision CAS）。
- **`open`**：空库 → 生成候选 → `createIfAbsent`；两标签同时首启只有一个 candidate 落库，双方都采用 winner（落败候选丢弃）。
- **`rotate`**：生成新一代 key/kid → 旧 key 保留 → `replace` CAS。并发轮换时 loser 重读发现 `currentKid` 已变 → 采用 winner 的 kid，返回 `rotated:false`（一轮并发只产生一个新 generation）。CAS 冲突（非轮换导致）最多重试 5 次，否则 `keyring-conflict`。
- **`retire(kid)`**：只能退役非 current；持久移除该 key；重复/未知 kid 幂等；current 抛 `invalid-input`。
- **`refresh()` / `resolveKey(kid)`**：从端口重读 ring。`SecureVault.get` 通过 `resolveKey` 刷新，使**其它标签的轮换可见**（新 kid 可读）、**退役权威**（旧 kid 立即拒读）。`set` 前 `refresh` 以采用最新 current kid。
- **零化 / 清理**：`clearMemory()` 丢弃全部 `CryptoKey` 句柄并标记 disposed；`close()` 同时丢 legacy key 引用。浏览器持有的 CryptoKey 材料无法从 JS 覆写 —— 丢引用 + 退役/删除持久句柄是可用语义；SDK 从不保留 raw key bytes，`zeroizeBytes(bytes)` 供调用方尽力清零自己的字节缓冲。
- 状态校验 `assertKeyringState`（畸形 revision / currentKid / keys / kid 重复 / generation 回退 / 假 key）→ `corrupt`，**不会在坏状态上覆盖生成**。

## 4. SecureVault（命名空间加密 KV）

```ts
const vault = new SecureVault({ keyring, storage, namespace: 'ns', now?, crypto? })
await vault.set('WA__RSA_PRIVATE_KEY', pem)        // 始终用 current kid，写后回读校验
await vault.get('WA__RSA_PRIVATE_KEY')             // v2 + AAD；缺 → null；坏/错 key → typed error
await vault.reencryptAll()                         // 渐进轮换：旧 kid 记录用旧 key 解 → 当前 key 重封
```

- **写失败不覆盖旧值**：先加密；`setItem` 抛错 → `write-failed`（旧值未动）；写入后读回并解密校验，不一致 / 校验失败 → 尽力回滚到旧 raw（或删除新 key）→ 抛 `write-failed`。`reencryptAll` 逐条同样校验 + 回滚（崩溃点保留旧 kid 记录，仍可读）。
- **写顺序**：`set/remove/clear/reencryptAll` 在 vault 内按调用顺序串行（进程内队列），慢加密不会晚落覆盖新写；跨标签由 Web adapter 的锁 + keyring CAS/refresh 处理。
- **`reencryptAll()`** 返回 `{ reencrypted, alreadyCurrent, expiredRemoved, skipped }`；跳过非 v2 / 其它 ns；过期记录删除；未知 kid → `missing-key`。
- **`clear()`** 仅删本 namespace 的 v2 记录并返回数量；不动无关明文 / 其它 namespace。
- **`keys()`** 列出本 namespace 有效记录 key（排序；损坏值不在列表，`get` 时抛错）。

## 5. Web adapter 与旧 extractable 主密钥迁移

`openWebStorageVault({ namespace, storage, keyringPort, legacyKeys?, lock?, lockName?, now?, crypto?, generateKey?, maxPlaintextBytes?, onMigrationError? })`。

调用方注入：`storage`（`localStorage` 形状）+ `keyringPort`（`WebVaultKeyringPort` = `KeyringPort` + `loadLegacyKey()` / `deleteLegacyKey()`）+ 可选 `lock`（`navigator.locks` 包装）。SDK 不引用任何 DOM 全局。

**状态机**（`MigrationResult.status`）：

| 现状                                        | 行为                                                                             | 结果                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 无 keyring、无旧 key                        | 生成 non-extractable keyring → 只写 v2                                           | `no-legacy`                                                |
| 无 keyring、有旧 `aes-gcm-master`           | 建 keyring → `legacyKeys` 逐个迁移 → 全部校验 → 删旧 key                         | `complete`                                                 |
| 有 keyring、有旧 key（崩溃 / 部分失败恢复） | 已是合法 v2 的键校验后计入 `alreadyMigrated`；其余按旧密文迁移；全通过才删旧 key | `complete`；若仍有失败 → `failed`                          |
| 有 keyring、无旧 key                        | 正常 v2 读写                                                                     | `no-legacy`（首启后 `getMigrationState()` 仍保留上次结果） |
| 有旧 key 但 `legacyKeys` 为空               | 不迁移、不删；旧值仍可双读，新写 v2                                              | `legacy-readonly`                                          |

迁移细节：

1. 只检查调用方给的 `legacyKeys` 白名单（Web 客户端：`WA__RSA_PUBLIC_KEY`、`WA__RSA_PRIVATE_KEY`、`WA__REMEMBER`）；其它 key 不读不删（测试覆盖 `WA__LOCALE` / 旧 `WA__ACCESS_TOKEN` / 普通明文）。
2. 允许值：缺失、已是合法 v2（校验能解密；过期删掉也算 OK）。否则按旧格式 `base64(iv|ct|tag)` 用旧 key 解密（无 AAD、无 kid），再 `vault.set` 写 v2（新 key + AAD + 回读校验），再 `vault.get` 校验明文一致。
3. 任一键失败（旧值损坏 / 解密失败 / 写失败）→ `failed`，**保留旧 key**（供双读），已成功者已是 v2；不删任何失败值。后续 `get` 对失败键抛 typed error（`corrupt`），好键照常可读；新 `set` 依然只写 v2。`migrateLegacy()` 显式重试或下次启动自动重试，**幂等**。
4. 全部通过 → `deleteLegacyKey()`；删除失败 → `failed`（旧 key 仍在，但不再用于新写）。再次启动重试：全部 `alreadyMigrated` → 删 key → `complete`。
5. 迁移成功后仍出现旧格式值：allowlist 键 → `missing-key`（`legacy-key-unavailable`）；非 allowlist 键 → `corrupt`；**永不回退明文 / 静默 null**。
6. 旧 key 只被读：新写从 keyring 存在起只用新 key（即使删除失败）。旧 key 不进入 keyring、不参与 AAD / `kid`。

**Web 客户端接线**（`packages/platform-web/client/src/persistent/`）：

- `idb/index.ts`：`createIdbKeyringPort(db)`（单 readwrite 事务二次检查 + CAS）；`createStorageVault(db)`；单例 `getStorageVault()`；`getStorageIdbKey()` 返回当前 keyring 根密钥（不再创建旧 `aes-gcm-master`）。IDB 仍是 `vault/keyStore`（DB version 1）：新增 `vault-keyring-v2`，旧 `aes-gcm-master` 迁移后删除。`getCrossTabLock()` 用 `navigator.locks`（不可用时退化为进程内队列；`createStorageVault` 可注入测试锁）。
- `enhance/index.ts`：`enhancedAesGcmLocalStorage(true)` → vault-backed `IStorageAsync`（get/set/remove/clear → vault；`length`/`key()` 仍为 localStorage 视图）；`forceEncrypt=false` 保持透传。**admin 的 `app-security`（RSA PEM 两字段，30 天 TTL，记录形状不变）、`user-auth`（remember）自动走新层**。
- 迁移是首读/首写触发的：`getStorageVault()` 单例初始化时在锁内完成 keyring 初始化 + 迁移；启动 `hydrateAppSecurityStorage` 读取 RSA 字段即触发。

## 6. non-extractable 证据（真实 WebCrypto，fake IDB / localStorage）

`src/web.test.ts` 与 client `persistent/idb/index.test.ts` 用真实 `crypto.subtle`（Node WebCrypto / jsdom 的 `globalThis.crypto`）+ fake `WebVaultKeyringPort` / fake IDB + jsdom `localStorage`：

- 新安装：`vault.keyring.currentKey().extractable === false`；`await crypto.subtle.exportKey('raw', key)` **rejects**；`algorithm.name === 'AES-GCM'`。
- 旧安装：旧 `aes-gcm-master` 的 `extractable === true`（测试断言）→ 迁移后 persisted keyring 的 key `extractable === false`、`exportKey` rejects、且不是旧 key；旧 key 从 fake IDB 删除；v2 记录均用新 kid。
- 多标签：`Promise.all` 两 vault 并发首启 → 同一 kid/key、keyring 只写 1 次、只持久 1 把 key；并发 rotate → 一轮一个新 generation，记录被 winner 重加密且两标签都能读。client 侧 fake IDB 用同 scope 事务串行化复现同样语义。
- **RSA 响应解密端到端**：`generateRsaOaepKeyPairPem()` → 旧格式加密两 PEM 存入 localStorage → 迁移 → 读回 PEM → `encryptV1ResponseEnvelope` + `decryptResponseField` 解出服务端密文（含 60B key blob 包裹）；迁移不改 PEM 形状 / 30d TTL。
- 失败路径：迁移失败保留旧 key；旧值双读可读；损坏抛 `corrupt`；修复后重试 `complete`；崩溃点（v2 已写、旧 key 未删）重跑幂等；坏 `v2` 记录不吞 null。

## 7. 边界 / 未做（如实）

- **不是 XSS 边界**：non-extractable 只降低离线导出面；同源脚本 / XSS 仍可调用 `CryptoKey` 解密（CryptoKey handle 存 IDB 的可用性正是 XSS 模型）。真正边界是 CSP / 依赖治理 / 服务端撤销 / 短 TTL；Android Keystore 是 OS 级，Web 不是。
- **Phase B 未做**：设备 RSA 私钥仍是 master key 加密的 PEM 两字段（`app-security` 形状保持），未迁到 non-extractable `CryptoKey` 新 IDB 槽位；因此也未做 RSA 双读 / `force` 重登记。原因：需改登记时序 / 多标签 / 回滚策略，风险与时间大；见计划 §6.1 方案 B（另立专项）。本轮完成的是 **A：master key + 旧数据可读迁移**。
- **小程序 adapter 已接**（`apps/miniapp/src/utils/storage-crypto.ts`）：记录 v2 + AAD + raw-key `Keyring`（文件 keyring / 旧 v1 key 只读迁移）+ v1 双读 + 旧明文 fail-closed 迁移；纯 JS AES-GCM 增加 AAD 并与 Node / storage-sdk `sealRecord`/`openRecord` 对拍。`KeyValueStorage` 仍是同步 API，所以同步路径用 storage-sdk 的记录层函数 + 纯 JS AES；`SecureVault`/`sealRecord`（Promise）未在同步路径使用。详见 §10。
- **mobile 已做 native adapter**（`apps/mobile-app/src/session/secure-storage.ts` + `SecureStore.kt` / `WalnutSecureStoragePlugin.kt` 可选 AAD）：**不重写 Keystore**、根 key 仍不可导出、JS 不接触 key/密文；GCM AAD 从 key 名升级为 storage-sdk 记录 v2 规范 AAD（经 Capacitor 端口可选字段传给原生）；旧 v1 记录可读并回写迁移；未做原生 kid 轮换（另立）、未重打 APK / 真机回归。详见 §10。
- **无 escrow / 备份**：根密钥丢失（IDB 清空）→ 旧 v2 记录不可读 → 重建设备密钥 / 重登；与既有约束一致（不做 key escrow）。
- **无 BroadcastChannel 失效**：跨标签新鲜度由「读/写时刷新 keyring + Web Locks」保证；没有单独的失效广播。`navigator.locks` 缺失时只有进程内队列 + IDB CAS（跨标签写竞争最后写者胜；初始化 / 轮换 CAS 仍安全，迁移在无锁多标签同时首启下有竞争窗口，建议生产浏览器保持 Web Locks）。
- **IDB `CryptoKey` 句柄**依赖浏览器 structured clone（Chromium / Firefox / Safari 现代版本支持）；老浏览器无能力探测降级（失败会抛 typed error / 不静默退回可导出 key）。
- **未做真实浏览器 / 多标签 E2E / admin build**：留 lead（本轮只有 Node WebCrypto + fake IDB + jsdom localStorage 单测）。真实浏览器验证点：IDB CryptoKey 存取、`navigator.locks`、双标签首启、旧安装迁移、RSA 响应解密。
- **回滚**：v2 是单向升级。回滚旧版 app → 旧版读不了 v2（会当作缺值并重新生成 `aes-gcm-master` / 重建 RSA 密钥 → 需重登）；之后新版本仍可把旧版写回的 v1 值当作 legacy 迁移。凭据迁移的发布 / 强制升级策略由 lead 决策。

## 8. 测试与门禁（worktree 内实测）

```bash
pnpm --filter @walnut/storage-sdk test        # 5 files / 57 tests（raw-key / restore 用例 +3）
pnpm --filter @walnut/storage-sdk build       # tsdown → obfuscate → verify-bundle（任一步失败即非 0）
pnpm --filter @walnut/storage-sdk test:bundle # 只重跑产物验证（需 dist 已存在）
pnpm --filter @walnut/storage-sdk types:check
pnpm --filter @walnut/client test             # 19 files / 103 tests（含 storage 接入 6+3）
pnpm --filter @walnut/client types:check
pnpm --filter @walnut/admin test              # 50 files / 418 tests
pnpm --filter @walnut/admin types:check
```

- 用例矩阵：`record.test.ts`（KAT / AAD / 篡改 / 严格解析 / 超限）、`keyring.test.ts`（不可导出 / 并发首启 / 并发 rotate / retire / 跨标签 resolve / 畸形状态 / clearMemory）、`vault.test.ts`（KV / 过期 / 写失败回滚 / 回读回滚 / 写顺序 / 轮换+渐进重加密 / 旧 key 退役 / AAD 替换）、`web.test.ts`（新装 / 迁移成功 / 迁移失败+双读+重试 / 崩溃恢复 / legacy-readonly / RSA 端到端 / 并发 rotate）、`red-line.test.ts`（导入白名单 / 无 DOM/wx/HTTP/console / 无业务码 / 无原始 key 导出 / 无 `extractable:true`）。
- 依赖仅 `@walnut/crypto-sdk`（红线断言 `dependencies` 键集合）；`pnpm walnut boundaries` / lint / oxfmt / knip 结果见交付报告。

## 9. 设计取舍备忘

- **记录仍在 localStorage（按原 key）**：保持 `useAppStorageAsync` / `removeStorageItemsContaining` / 现有测试与运维脚本的 key 语义；只把 keyring 放 IDB。代价是 localStorage 体积（base64 + JSON 比旧格式略大）与同步写；敏感 PEM 仍为密文。不选 IDB 存记录：可避免迁移时大量 key 改写，但会改所有读取路径 / 引入异步 list 复杂度，本轮不做。
- **旧 key 删除时机**：只在所有 allowlist 键验证为 v2 后删；失败保留 → 双读安全。旧 key 删除后旧格式值 fail-closed。
- **why `ns` 同时写记录与 AAD**：AAD 绑定是防替换的核心；记录里带 `ns` 才能让 `clear()` / `keys()` 在共享 KV 上按 namespace 收口（即便 `ns` 被改，AAD 也会拒绝）。
- **`refresh()` 每次 resolve 读 IDB**：换取「跨标签轮换 / 退役立即生效」；本项目加密读写频率低（启动 3 个字段，RSA 不常写），代价可接受。

## 10. 平台适配（miniapp / mobile）

**miniapp（真实接入，`apps/miniapp/src/utils/storage-crypto.ts`）**

- 值：`walnut-storage:v2:{v,alg,kid,ns,iv,ct,tag}`，`ns = 'walnut-miniapp.credential-store'`，`recordKey = 原 storage key`（AT / RT / signKey 不变）；AAD 由 `buildRecordAad` 绑定 ns + recordKey + kid + v + alg + exp。
- keyring：raw 32B 根 key（`wx.getRandomValues` 生成）经 `Keyring`（`Keyring.open` / `Keyring.restore` + raw `Uint8Array`）管理 generation / kid；状态落 `walnut-mini-vault.keyring`（写后回读校验、`assertKeyringState` 校验）；旧 `walnut-mini-vault.key` 只读保留，首次 prepare 以旧 key 建 generation 1（不换 key，旧 v1 可读）；`rotate()` 保留旧 generation 双读。
- 双读：`WALNUT_MINI_ENC_V1:` 旧 v1 → 旧 key 解密 → 写 v2 + 回读校验（失败保留 v1）；旧明文仅 vault 可用且迁移写 + 回读成功时返回，vault 不可用 → `null` 且保留旧值（fail-closed，不再长期返回明文，计划 §6.2）。损坏 v2 / 认证失败返回 `null` 且不删除旧值。
- 同步 API：`KeyValueStorage` 同步契约不变，用纯 JS AES-GCM（`aes-gcm.ts` 增加 AAD；KAT 对拍 Node `setAAD`）+ storage-sdk 记录层（`encodeRecord`/`parseRecord`/`buildRecordAad`/`StorageError`）；`sealRecord`/`openRecord` 仅测试互操作对拍。随机 IV 从 `wx.getRandomValues` 预取池同步切片，耗尽 fail-closed。

**mobile（native adapter，Android 仍由 Keystore 保根）**

- 加密仍是原生 `SecureStore.kt`（AndroidKeyStore AES-256-GCM，不可导出 key；JS 不接触 key/密文，**不做 JS 加密 / 双层加密**）。`SecureStoragePort.get/set` 增加可选 `aad`：原生用它作为 GCM AAD；缺省保持旧口径 AAD = key 名。
- AAD = storage-sdk `buildRecordAad({ namespace:'walnut-mobile.secure-store', recordKey: <SESSION|SIGN_CREDENTIALS>, kid:'k1-android-keystore', version:2, alg:'AES-256-GCM', exp:null })`；旧 `walnut_secure_store_v1` 记录（AAD = key 名）仍可读：v2 AAD 读失败 → legacy 读 → 回写 v2 AAD + 回读校验；迁移失败保留旧值并本次返回已解出的旧值、`degraded`，下次重试。
- 旧原生插件忽略 `aad` 字段时行为不变（前向兼容）；新原生 + 旧 JS 仍走 key 名 AAD。**迁移后降级到旧原生**会解不开 v2 AAD 记录（fail-closed → 重登），发布策略由 lead 评估。
- 存储 key / 值形状 / 刷新协议不变（仍 `WALNUT_MOBILE_APP_SESSION` / `WALNUT_MOBILE_APP_SIGN_KEY`，RT 不绑生物识别）；未做 kid 轮换（需原生 alias 迭代）与 APK 重打 / 真机回归。

## 11. 构建 / 产物 / 版本（Round5）

与 `@walnut/sign-sdk` 同一套打包口径：`tsdown`（Rolldown）出 ESM + CJS + `.d.ts` + 单文件 IIFE，
`javascript-obfuscator` 后处理单行 `.min.js`，`verify-bundle` 在 Node VM 实测。共享的混淆策略 / 产物基线 /
读数逻辑在 `@walnut/scripts/lib/sdk-bundle`；本包的记录向量与 AAD 不变量在 `scripts/verify-bundle.ts`。

| 产物（`dist/`，gitignored）  | 说明                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `index.js` / `index.cjs`     | ESM / CJS；`@walnut/crypto-sdk` 与其 `@walnut/contract/crypto-wire` 已内联，无外部包依赖 |
| `index.d.ts`                 | 独立消费方的 d.ts；仓库类型检查仍走 `types: ./src/index.ts`                              |
| `walnut-storage-sdk.iife.js` | tsdown 单文件 IIFE（压缩、未混淆；`globalName: WalnutStorageSDK`）                       |
| `walnut-storage-sdk.min.js`  | 单行混淆版（固定 seed 20261219；字符串数组 base64 + 标识符 hex 改名）                    |
| `storage-sdk-artifacts.json` | 大小 / gzip / 行数 / sha256 / 验证读数                                                   |

- **IIFE 用途**：无构建工具的页面 / 外部端 / WebView 用 `<script src=".../walnut-storage-sdk.min.js">` 引入，
  取 `globalThis.WalnutStorageSDK`；单文件、无外部依赖（含内联的 crypto-sdk AES-GCM），target es2018。
  平台能力仍走注入端口（记录层本身只需 `crypto.subtle` / `TextEncoder` / `TextDecoder`）。
- **verify-bundle**：v2 记录前缀 / AAD 域分隔 JSON 数组与源码契约逐字节一致；ESM 与 VM IIFE 的
  `sealRecord` / `openRecord`、`parseRecord` / `encodeRecord` 双向往返且 canonical 字段顺序一致；
  换命名空间 / 换记录 key / 换 AES key / 篡改密文 / 篡改 exp 均被拒绝（typed `StorageError`）；
  混淆后保留 `WalnutStorageSDK` 与公开 API 属性名、不保留内部标识符与明文常量
  （`walnut-storage-record-v2` / `walnut-storage:v2:` / `AES-256-GCM`）。读数写入 `dist/storage-sdk-artifacts.json`。
- **source-first**：`source` 与 `types` 条件仍指 `src/index.ts`；只有 `import` / `require` / `default`
  走 `dist/`；admin / miniapp 的 Vite / weapp-vite 配了 `source` 条件，开发与构建仍直接消费源码。
- **版本**：`version: 0.2.8` 与 fixed 组一致；不单独 bump、不引入 SDK 私有 V1/V2 发布字段；记录格式 `v2`
  是存储 wire 版本，不是包版本。
