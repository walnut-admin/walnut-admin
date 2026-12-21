# `@walnut/storage-sdk`

> **当前状态（Round12 收尾）**：三端三种**有效消费**深度——miniapp 完整直接（记录 v2 / AAD / keyring / rotation / `.bak`）；admin / Web 经 `@walnut/client` 的 `persistent/storage-vault` 间接；mobile 只消费 record-v2 AAD（Android Keystore 保根）。**不是缺口，不应强推同一深度**；见文档站 [SDK 与业务包消费矩阵](../../../../apps/docs/src/zh-CN/content/shared/sdk-consumption.md)。

本地加密存储 **核心机制**：**记录 v2 + AAD**、**keyring generation / `kid` 轮换与双读**、**命名空间加密 KV（SecureVault）**。
平台 adapter 不在本包：**Web adapter**（localStorage 记录 + IndexedDB keyring + 旧 extractable 主密钥迁移）位于 `packages/platform-web/client/src/persistent/storage-vault/`；miniapp / mobile adapter 在各自 app（§7）。

> 日期：2026-12-19 Round5（分层收口 + 审计加固）· 位置 `packages/platform-any/sdk/storage` · source-first；Round5 起统一 tsdown 构建（ESM / CJS / `.d.ts` / IIFE / 混淆单行 `.min.js`，见 §11） · 运行时依赖仅 `@walnut/crypto-sdk`。
> 纯 TS：**不碰 DOM / wx / Capacitor / HTTP / UI / 业务码 / 业务存储 key**；平台原语（KV、keyring 持久化、跨标签锁）全部由调用方以端口注入 —— 红线测试机械扫描。
> 相关：`@walnut/crypto-sdk`（AES-GCM / RSA 原语）、Web adapter `packages/platform-web/client/src/persistent/storage-vault/`（`web.ts` / `legacy.ts`）与 `client/src/persistent/{idb,enhance}`、`apps/docs/.../plans/storage-crypto-sdk-plan.md`。

## 1. 导出面

显式导出（无 `export *`），只保留平台无关核心：

| 层      | 导出                                                                                                                                                                                                               | 说明                                                                                                                                                                                                                            |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 错误    | `StorageError`、`isStorageError`、`StorageErrorCode`、`StorageErrorOperation`                                                                                                                                      | typed、无密（不含明文 / 密文 / key 字节 / PEM / 底层异常 message）；`code`: `corrupt` / `missing-key` / `unsupported` / `version` / `invalid-input` / `payload-too-large` / `write-failed` / `keyring-conflict` / `unavailable` |
| 记录 v2 | `sealRecord`、`openRecord`、`parseRecord`、`encodeRecord`、`buildRecordAad`、`normalizeExpiration`、`assertNamespace`、`assertRecordKey`、`assertKid`、`isEncodedRecord`、`sealRecordSync`、`openRecordSync`、常量 | 格式与 AAD 见 §2；`key` 可为 Web `CryptoKey` 或 raw 32B `Uint8Array`（经注入 `crypto` 或默认 WebCrypto import）；同步层用注入 `SyncRecordCipher`（miniapp 纯 JS AES-GCM），与异步层共享同一 v2/AAD/校验                         |
| Keyring | `Keyring`、`assertKeyringState`、`zeroizeBytes`；类型 `KeyringPort` / `KeyringState` / `KeyringKeyRecord` / `KeyringOptions` / `RotateResult` / `StorageKey`                                                       | `open` / `restore` / `currentKid` / `currentKey` / `getKey` / `resolveKey` / `refresh` / `rotate` / `retire` / `list` / `clearMemory`；默认生成 non-extractable `CryptoKey`，适配器可用 `generateKey` 注入 raw 32B key（见 §6） |
| Vault   | `SecureVault`；类型 `VaultStoragePort` / `SecureVaultOptions` / `VaultSetOptions` / `ReencryptSummary`                                                                                                             | `get / getJson / has / set / setJson / remove / clear / keys / reencryptAll`                                                                                                                                                    |

**Round5 已移出 SDK**（不属于平台无关核心）：`WebStorageVault`、`openWebStorageVault`、`createNonExtractableVaultKey`、`WebVaultKeyringPort`、`WebLockRunner`、`MigrationResult` / `MigrationStatus` / `WebRotateResult`、`decryptLegacyValue`。它们现在在 `@walnut/client/persistent/storage-vault/{web,legacy}`；SDK 不再读取或引用 `localStorage` / `IndexedDB` / Web Locks / admin key / 旧密文格式。`StorageErrorOperation` 保留 `'migration'` 阶段标签供已迁出的 adapter 复用 typed error，不构成平台耦合。

## 2. 记录 v2 与 AAD

存储字符串（任意 sync KV 的值）：

```text
walnut-storage:v2:{"v":2,"alg":"AES-256-GCM","kid":"k1-0123456789abcdef","ns":"example.local-storage","iv":"…","ct":"…","tag":"…","exp":1893456000000}
```

- 前缀 `walnut-storage:v2:` 让 v2 记录自描述；旧 v1 值（`base64(iv|ct|tag)`）的兼容解码属于 Web adapter 的迁移代码，不在核心。
- 字段 `v, alg, kid, ns, iv, ct, tag` 必填，`exp` 可选；**未知字段 / 缺字段 / 非规范 base64 一律拒绝**（`corrupt`）。
- `v !== 2` → `version`；`alg !== 'AES-256-GCM'` → `unsupported`；`iv` = 12B、`tag` = 16B；`ct` 0..512 KiB；序列化记录上限 1.5M 字符（超限 `payload-too-large` / `corrupt`）。
- `exp` 为绝对过期时间（epoch ms），**写进 AAD**；`get` 时过期记录按「不存在」处理并尽力删除（返回 `null` 是过期语义，不是吞损坏）。
- 每次 `sealRecord` 由 crypto-sdk 生成**新的 12B 随机 IV**；不存在调用方复用 nonce 的 API。
- **同步记录层（Round6）**：`sealRecordSync` / `openRecordSync` + `SyncRecordCipher`（`seal`/`open` 两个同步 AES-256-GCM 原语）供无 WebCrypto 的小程序复用同一套 v2 编码 / AAD / 严格解析 / 大小与 exp 校验；IV 由调用方从 `wx.getRandomValues` 随机池提供，cipher 认证失败（返回 `null` 或抛错）归一为 `corrupt/authentication-failed`。**纯 JS AES-GCM 仍在小程序侧**（不进入 Web 主路径 / crypto-sdk）。

**AAD**（域名分离、规范 JSON 数组，UTF-8）：

```text
["walnut-storage-record-v2", ns, recordKey, kid, v, alg, exp ?? null]
```

绑定 **namespace + 逻辑记录 key + kid + 版本 + 算法 + 过期**。测试覆盖：把密文搬到别的记录 key / 改 `kid` / 改 `exp` → 认证失败（`corrupt`）；换 namespace → `namespace-mismatch`；改 `v` → `version`；改 `alg` → `unsupported`；篡改 ct/tag/iv / 错 key → `corrupt`。`parseRecord` 拒绝非记录、坏 JSON、缺字段、未知字段、错类型、超限、非规范 base64。

> 注意：`ns` 是 **AAD 域**，不是 KV key 前缀。多个 namespace 共用同一个 `VaultStoragePort` 时，调用方必须让各 namespace 的逻辑 key 不相交，否则会相互覆盖；`clear()` 只删「解析后 `ns` 等于本 vault」的记录。

固定 KAT（`src/record.test.ts`）：test-only key `00..1f`、IV `00..0b`、AAD 由 `buildRecordAad` 生成，crypto-sdk 的 AES-GCM 输出与 Node `createCipheriv`（`setAAD`）逐字节对拍，并断言 `openRecord` 能解。另含 0 / ASCII / 中文 emoji / 100KB 往返、每次 IV 不同、错 key 等。

## 3. Keyring：generation / kid / 轮换 / 双读 / 零化

持久状态（由 `KeyringPort` 存；Web adapter 为 IDB `vault/keyStore/vault-keyring-v2`，miniapp 为 wx 文件）：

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
- **零化 / 清理**：`clearMemory()` 对 raw `Uint8Array` key 逐个 `fill(0)` 后丢弃引用并标记 disposed；`retire(kid)` 落盘成功后也零化被退役的 raw key。Web `CryptoKey` 句柄不可导出、无法从 JS 覆写 —— 丢引用 + 退役/删除持久句柄是可用语义。`zeroizeBytes(bytes)` 供调用方尽力清零；JS 字符串 / 已复制缓冲 / GC 副本无法保证清零（best-effort，不作为安全边界）。
- 状态校验 `assertKeyringState`（畸形 revision / currentKid / keys / kid 重复 / generation 回退 / 假 key）→ `corrupt`，**不会在坏状态上覆盖生成**。

## 4. SecureVault（命名空间加密 KV）

```ts
const vault = new SecureVault({ keyring, storage, namespace: 'ns', now?, crypto? })
await vault.set('secret-key', value)          // 始终用 current kid，写后回读校验
await vault.get('secret-key')                 // v2 + AAD；缺 → null；坏/错 key → typed error
await vault.reencryptAll()                    // 渐进轮换：旧 kid 记录用旧 key 解 → 当前 key 重封
```

- `storage` 是**注入的 sync 字符串 KV 端口**（`getItem` / `setItem` / `removeItem` / `key` / `length`）；核心不假设 DOM / wx / 原生实现。
- **写失败不覆盖旧值**：先加密；`setItem` 抛错 → `write-failed`（旧值未动）；写入后读回并解密校验，不一致 / 校验失败 → 尽力回滚到旧 raw（或删除新 key）→ 抛 `write-failed`。`reencryptAll` 逐条同样校验 + 回滚（崩溃点保留旧 kid 记录，仍可读）。
- **写顺序**：`set/remove/clear/reencryptAll` 在 vault 内按调用顺序串行（进程内队列），慢加密不会晚落覆盖新写；跨标签由 adapter 的锁 + keyring CAS/refresh 处理。
- **`reencryptAll()`** 返回 `{ reencrypted, alreadyCurrent, expiredRemoved, skipped }`；跳过非 v2 / 其它 ns；过期记录删除；未知 kid → `missing-key`。
- **`clear()`** 仅删本 namespace 的 v2 记录并返回数量；不动无关明文 / 其它 namespace。
- **`keys()`** 列出本 namespace 有效记录 key（排序；损坏值不在列表，`get` 时抛错）。

## 5. Web 平台 adapter（Round5 迁出 → `@walnut/client`）

Web adapter **不再从 SDK 导出**，完整实现与状态机在 `packages/platform-web/client/src/persistent/storage-vault/`：

- `web.ts`：`WebStorageVault` / `openWebStorageVault` / `createNonExtractableVaultKey` + 迁移状态机（`no-legacy` / `legacy-readonly` / `complete` / `failed`）。
- `legacy.ts`：旧 `base64(iv|ct|tag)`（`enhancedAesGcmLocalStorage` 产物）只读解码，仅迁移期使用。
- `web.test.ts`（11 tests）：新装 non-extractable、并发首启 / 轮换、迁移成功 / 部分失败 / 崩溃恢复 / legacy-readonly、RSA 响应端到端、无关 key 不被触碰。
- 接线：`client/src/persistent/idb/index.ts`（IDB keyring port、`createStorageVault`、admin namespace / legacy allowlist 常量）、`client/src/persistent/enhance/index.ts`。
- 迁移白名单、状态机表与 client 侧测试读数见 `packages/platform-web/client/README.md`「Web storage vault adapter」一节；admin 的 `app-security` / `user-auth` 自动经 `enhancedAesGcmLocalStorage(true)` 接入。

## 6. 平台适配（miniapp / mobile）

**miniapp（真实接入，`apps/miniapp/src/utils/storage-crypto.ts`）**

- 值：`walnut-storage:v2:{v,alg,kid,ns,iv,ct,tag}`，`ns = 'walnut-miniapp.credential-store'`，`recordKey = 原 storage key`（AT / RT / signKey 不变）；AAD 由 `buildRecordAad` 绑定 ns + recordKey + kid + v + alg + exp。
- keyring：raw 32B 根 key（`wx.getRandomValues` 生成）经 `Keyring`（`Keyring.open` / `Keyring.restore` + raw `Uint8Array`）管理 generation / kid；状态落 `walnut-mini-vault.keyring`（写后回读校验、`assertKeyringState` 校验）；旧 `walnut-mini-vault.key` 只读保留，首次 prepare 以旧 key 建 generation 1（不换 key，旧 v1 可读）。
- **`.bak` 自动恢复 + `.anchor`（Round6）**：主文件成功后 `.bak` = 最新已提交 keyring（last-known-good）；写失败/崩溃时 `.bak` 仍是上一份成功状态。读取时主文件缺失/空/截断/损坏/被回滚 → 校验 `.bak`（`assertKeyringState`）→ 与 `.anchor`（`revision` / `nextGeneration` / `currentKid`，**不含 key**）比较 → 仅当备份不低于锚点才回写主文件并记录 `lastRecovery`；主好备坏以主为准、主+备都坏 / 过期备份 / 锚点损坏 fail-closed（绝不静默重建）。**这是本地单调一致性/损坏恢复，不是 anti-rollback 安全边界**（同沙箱可同时回滚三文件；RT reuse detection 才是会话回滚兜底）。
- **轮换接线（Round6）**：`rotate()` 只换 key（保留旧 generation 双读）；`EncryptedStorage.rotateKeys(keys)` = rotate → `reencryptAll(keys)`（重封旧 kid 记录 + 迁移 v1/明文，逐条回读解密校验）→ **全部成功才** `retireOldKeys()`；失败保留旧 generation，可重试。`rotateStorageVaultIfDue()` 为生产入口（默认当前根 key 满 30 天，`onShow` 调用）；`closeMemory` 后同步读写 fail-closed，直到下次 `prepare` 从文件重载。
- 双读：`WALNUT_MINI_ENC_V1:` 旧 v1 → 旧 key 解密 → 写 v2 + 回读校验（失败保留 v1）；旧明文仅 vault 可用且迁移写 + 回读成功时返回，vault 不可用 → `null` 且保留旧值（fail-closed，不再长期返回明文）。损坏 v2 / 认证失败返回 `null` 且不删除旧值。
- 同步 API：`KeyValueStorage` 同步契约不变，用纯 JS AES-GCM（`aes-gcm.ts` 增加 AAD；KAT 对拍 Node `setAAD`）+ storage-sdk **`sealRecordSync` / `openRecordSync`**（记录编码、AAD、严格解析、大小/exp 校验在 SDK；纯 JS cipher 注入）；异步 `sealRecord`/`openRecord` 与同步层互操作对拍。随机 IV 从 `wx.getRandomValues` 预取池同步切片，耗尽 fail-closed。

**mobile（native adapter，Android 仍由 Keystore 保根）**

- 加密仍是原生 `SecureStore.kt`（AndroidKeyStore AES-256-GCM，不可导出 key；JS 不接触 key/密文，**不做 JS 加密 / 双层加密**）。`SecureStoragePort.get/set` 增加可选 `aad`：原生用它作为 GCM AAD；缺省保持旧口径 AAD = key 名。
- AAD = storage-sdk `buildRecordAad({ namespace:'walnut-mobile.secure-store', recordKey: <SESSION|SIGN_CREDENTIALS>, kid:'k1-android-keystore', version:2, alg:'AES-256-GCM', exp:null })`；旧 `walnut_secure_store_v1` 记录（AAD = key 名）仍可读：v2 AAD 读失败 → legacy 读 → 回写 v2 AAD + 回读校验；迁移失败保留旧值并本次返回已解出的旧值、`degraded`，下次重试。
- 旧原生插件忽略 `aad` 字段时行为不变（前向兼容）；新原生 + 旧 JS 仍走 key 名 AAD。**迁移后降级到旧原生**会解不开 v2 AAD 记录（fail-closed → 重登），发布策略由 lead 评估。
- 存储 key / 值形状 / 刷新协议不变（仍 `WALNUT_MOBILE_APP_SESSION` / `WALNUT_MOBILE_APP_SIGN_KEY`，RT 不绑生物识别）；**未做** kid 轮换（需原生 alias 迭代 / 旧 alias 双读，本轮只评估：Keystore key 不可导出，SDK 记录层不能接管原生密文；保留 AAD 规范 + 原生 adapter 是正确取舍）。

## 7. 边界 / 未做（如实）

- **不是 XSS 边界**：non-extractable 只降低离线导出面；同源脚本 / XSS 仍可调用 `CryptoKey` 解密（CryptoKey handle 存 IDB 的可用性正是 XSS 模型）。真正边界是 CSP / 依赖治理 / 服务端撤销 / 短 TTL；Android Keystore 是 OS 级，Web 不是。
- **Phase B 已落地（Round5 起）**：设备 RSA 私钥走 non-extractable `CryptoKey` 新 IDB 槽位（`@walnut/client/persistent/rsa-keypair`），旧装迁移 / 旧 PEM 双读 / 迁移开关已删除；生成或落盘失败 fail-closed。当前「设备身份」生命周期归 `@walnut/device-identity-sdk`（三套端已收编），本包不再持有设备 RSA 生命周期。
- **无 escrow / 备份**：根密钥丢失（IDB 清空）→ 旧 v2 记录不可读 → 重建设备密钥 / 重登；与既有约束一致（不做 key escrow）。
- **无 BroadcastChannel 失效**：跨标签新鲜度由「读/写时刷新 keyring + Web Locks」保证；没有单独的失效广播。`navigator.locks` 缺失时只有进程内队列 + IDB CAS（跨标签写竞争最后写者胜；初始化 / 轮换 CAS 仍安全，迁移在无锁多标签同时首启下有竞争窗口，建议生产浏览器保持 Web Locks）。
- **IDB `CryptoKey` 句柄**依赖浏览器 structured clone（Chromium / Firefox / Safari 现代版本支持）；老浏览器无能力探测降级（失败会抛 typed error / 不静默退回可导出 key）。
- **回滚**：v2 是单向升级。回滚旧版 app → 旧版读不了 v2（会当作缺值并重新生成 `aes-gcm-master` / 重建 RSA 密钥 → 需重登）；之后新版本仍可把旧版写回的 v1 值当作 legacy 迁移。凭据迁移的发布 / 强制升级策略由 lead 决策。

## 8. 测试与门禁（worktree 内实测）

> **Round5 审计修复（HEAD `29736f64`）**：P0-1 mobile AAD 失败不再 `reset()` 清空全部（`b0e5f9df`）；P1-1 admin 坏值当缺失重建（`837c953d`）；P1-2 miniapp 空 / 截断 keyring fail-closed + 原子写 / `.bak`（`e0fb1d24`）；另修 `maxPlaintextBytes > 512KiB` 契约、`assertKeyringState`、rotate 写前校验（`e2580bb9`）。**Round6**：miniapp `.bak` 自动恢复 + `.anchor` 单调检测、同步记录层泛化（`sealRecordSync`/`openRecordSync`）、`clearMemory`/`retire` 零化 raw key、miniapp/Web 轮换重加密 + 退役接线。**仍未做**：mobile kid 轮换（新 alias / 旧 alias 双读）、mobile anti-rollback、真实浏览器多标签 / 微信真机。**Round6 旧 v0.2.8 APK → 新桥接真实 AVD 升级 E2E PASS**（升级后需重验一次 TOTP；CAP 未覆盖；未在最终 HEAD 重打重跑；见 `storage-upgrade-e2e.md`）。本地持久 vault 最终统一 **app 级解锁 / 设备根，不按登录方式分叉**（`exportKey` 只是客户端加密根 helper；当前未接消费）。见 Round6 报告 `verification-artifacts/2026-12-19-round6/reports/storage-hardening.md`。

```bash
pnpm --filter @walnut/storage-sdk test        # 4 files / 52 tests（record 15 / keyring 13 / vault 17 / red-line 7；Round6 口径）
pnpm --filter @walnut/storage-sdk types:check
pnpm --filter @walnut/client test             # 含 Web adapter 13 + idb/enhance 10（Round6 定向 23 tests）
pnpm --filter @walnut/client types:check
pnpm --filter @walnut/admin test              # 56 files / 494 tests（2026-12-19 Round6 最终口径）
```

- 用例矩阵：`record.test.ts`（KAT / AAD / 篡改 / 严格解析 / 超限）、`keyring.test.ts`（不可导出 / 并发首启 / 并发 rotate / retire / 跨标签 resolve / 畸形状态 / clearMemory）、`vault.test.ts`（KV / 过期 / 写失败回滚 / 回读回滚 / 写顺序 / 轮换+渐进重加密 / 旧 key 退役 / AAD 替换）、`red-line.test.ts`（导入白名单 / 无 DOM/wx/HTTP/console / 无业务码 / 无 admin key / 不导出 Web adapter / 无原始 key 导出 / 无 `extractable:true`）。
- Web adapter 的用例矩阵见 `packages/platform-web/client/README.md`；`pnpm walnut boundaries` / lint / oxfmt / knip 结果见 Round5 分层报告。

## 9. 设计取舍备忘

- **记录存放在调用方的 sync KV**：保持既有 key 语义；Web adapter 选择 localStorage（按原 key），miniapp 用 wx 存储，mobile 用原生 Keystore。代价（localStorage 体积 / 同步写 / 迁移时大量 key 改写）属各 adapter 取舍，核心不感知。
- **why `ns` 同时写记录与 AAD**：AAD 绑定是防替换的核心；记录里带 `ns` 才能让 `clear()` / `keys()` 在共享 KV 上按 namespace 收口（即便 `ns` 被改，AAD 也会拒绝）。
- **`refresh()` 每次 resolve 读持久端口**：换取「跨标签轮换 / 退役立即生效」；加密读写频率低时代价可接受（adapter 可自行优化）。

---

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
