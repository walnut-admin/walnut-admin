/**
 * `pnpm lint:seed` —— 初始化数据集（`apps/server/db/seed/`）的形态门禁。
 *
 * ## 为什么它必须存在
 *
 * 这份数据是**随仓库发布、且被 `db:seed:pg` 直接灌进库**的。它的失效方式全是静默的：
 *
 * | 失效 | 症状 |
 * |------|------|
 */
import type { SeedPolicy } from '../db/policy.ts'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { findUnmaskedPersonal } from '../db/anonymize.ts'
import { applyPolicy, SEED_POLICY } from '../db/policy.ts'
import { JUNCTION_TABLES, SEED_TABLES } from '../db/seed-reshape.ts'
import { UUID_RE } from '../db/uuid5.ts'
import { runSync } from '../lib/child-run.ts'
import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import { stripComments } from './check-dynamic-imports.ts'

/**
 * seed 的**输入面**：动到其中任一个，双库对拍（`pnpm db:seed:verify`）就必须手动跑一次。
 *
 * 这是**判据**不是清单装饰：它只被 `seedInputsTouched` 读，而后者只产出一条提示
 * （见文件头「本门禁查不到的那一面」）。加/删这里等于改「什么时候必须手动验」的口径。
 */
export const SEED_INPUT_PATTERNS = [
  'apps/server/db/seed/',
  'tooling/scripts/src/db/seed-reshape.ts',
  'tooling/scripts/src/db/policy.ts',
  'tooling/scripts/src/db/seed-pg.ts',
] as const

/**
 * 从 `git diff --name-only` 的输出里挑出 seed 输入面（纯函数，便于用例）。
 *
 * git 输出的路径永远是正斜杠（Windows 上也是），所以直接前缀比对就够，不必 `path.normalize`。
 */
export function seedInputsTouched(changedPaths: readonly string[]): string[] {
  return changedPaths.filter((changed) =>
    SEED_INPUT_PATTERNS.some((pattern) => changed.startsWith(pattern)),
  )
}

/**
 * 取「本次改动路径」的 git 出口，**任何一步失败都返回 `null`**。
 *
 * 两个已知必然失败的场景，都不该是错误：CI 是 shallow clone（`HEAD~1` 可能不存在）、
 * 分支没有 upstream（`@{upstream}` 解析不了）。本条判据的失败模式**必须**是「少一条提示」，
 */
function changedPathsBestEffort(root: string): string[] | null {
  const attempts: string[][] = [
    ['diff', '--name-only', '@{upstream}...HEAD'],
    ['diff', '--name-only', 'HEAD~1', 'HEAD'],
  ]
  for (const args of attempts) {
    const result = runSync('git', args, { cwd: root })
    if (result.code === 0)
      return result.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
  }
  return null
}

/** 数据集总预算与单文件预算（字节）。当前约 0.9MB / 最大单文件 0.6MB，留了余量。 */
export const TOTAL_BUDGET_BYTES = 2 * 1024 * 1024
export const FILE_BUDGET_BYTES = 1024 * 1024

/** 必须存在的表（少一个，装出来的环境就缺一块） */
export const REQUIRED_COLLECTIONS = [
  'app_setting',
  'sys_dict_data',
  'sys_dict_type',
  'sys_lang',
  'sys_locale',
  'sys_menu',
  'sys_role',
  'sys_user',
]

/** 必须存在的 junction 文件（少了它，登录后权限/菜单是空的，而没有任何报错） */
export const REQUIRED_JUNCTION_COLLECTIONS = ['sys_role_menu', 'sys_user_role']

/** 明确**不许**进仓的集合 —— 与 `apps/server/db/seed/README.md` 里那张表一一对应 */
export const FORBIDDEN_COLLECTIONS = [
  'app_key',
  'shared_area',
  'sys_device',
  'sys_user_device',
  'sys_user_identity',
  'sys_user_mfa',
  'sys_user_oauth',
]

/**
 * OTP 通道配置（`app.auth.email` / `app.auth.phone`）的 `adminSignup` 默认行：
 * BE-02 把 admin realm 自助注册收紧为显式开关；seed 必须显式写 0（关闭），不能靠
 * 旧配置行缺字段时的「undefined ⇒ false」兜底 —— 那样无法机械区分「显式关闭」与
 * 「忘记配置」，运营开启前没有可改的锚点。
 */
function validateAdminSignupDefault(key: string): (value: string) => string | null {
  return (value) => {
    try {
      const parsed = JSON.parse(value) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
        return 'value 必须是 JSON 对象（如 {"authEnable":0,"adminSignup":0}）'
      const adminSignup = (parsed as { adminSignup?: unknown }).adminSignup
      if (adminSignup !== 0)
        return `${key} 的 adminSignup 必须是显式 0（BE-02：admin realm 自助注册默认关闭；收到 ${JSON.stringify(adminSignup)}）`
      return null
    } catch {
      return 'value 不是合法 JSON（getAuthEmailConfig / getAuthSmsConfig 会回落默认值，seed 配置不生效）'
    }
  }
}

/**
 * `app_setting` 里必须存在的显式默认行。
 *
 * 为什么进机械门禁：`app.global.ipBlackList` 是永久 IP 黑名单的**唯一写回锚点** ——
 * `addToPermanentBlackList` 先 findAppSettingByKey 再 updateAppSettingByKey，后者对
 * 不存在的 key 静默 no-op（对齐 Mongo findOneAndUpdate 语义）。零配置部署只跑 migration 时，
 * 黑名单永远不会真正积累，扫描器每次只拿到 40610、IP 不被记住，读取腿还会把缺失键兜底成
 * `[]` —— 问题完全静默。seed 是唯一能补上这一行的通道，所以「这一行在 seed 里」本身必须是
 * 可机械核对的判据，不能靠人记得。OTP 的 `adminSignup` 默认 0 同属「必须显式锚定」的决策。
 */
export const REQUIRED_APP_SETTING_KEYS: ReadonlyArray<{
  key: string
  validate: (value: string) => string | null
}> = [
  {
    key: 'app.global.ipBlackList',
    validate: (value) => {
      try {
        const parsed = JSON.parse(value) as unknown
        return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
          ? null
          : 'value 必须是 JSON 字符串数组（如 "[]"）'
      } catch {
        return 'value 不是合法 JSON（读腿 JSON.parse 会兜底成 []，黑名单静默失效）'
      }
    },
  },
  {
    key: 'app.auth.email',
    validate: validateAdminSignupDefault('app.auth.email'),
  },
  {
    key: 'app.auth.phone',
    validate: validateAdminSignupDefault('app.auth.phone'),
  },
]

/**
 * 凭据形状的键名：出现即说明有人把不该发的数据导进来了。
 * 文档形态（驼峰，历史导出）与行形态（snake_case，现真源）两种都列 —— 名单要能拦住两种入口。
 */
export const FORBIDDEN_KEYS = [
  'privateKeyPem',
  'keyB64',
  'totpSecretCiphertext',
  'backupCodesCiphertext',
  'valueHash',
  'private_key_pem',
  'key_b64',
  'totp_secret_ciphertext',
  'backup_codes_ciphertext',
  'value_hash',
]

/** Extended JSON 包装：曾经的真源形态，现在是「退化信号」 */
export const LEGACY_EJSON_MARKERS = ['"$oid"', '"$date"']

/**
 * 权限码契约的**源码路径**（C3：权限码上收）。
 *
 * 本门禁不 import `@walnut/contract`（tooling/scripts 没有该 workspace 依赖，且这里要的是
 * 「随仓库提交的源码文本」而不是构建产物）；按 `KEY: '值'` 的字面量形态解析。
 * 解析结果为空 = 契约文件被改成了生成式/计算式形态 —— 直接 fail loudly，不能静默变成空集
 * （空集会让本门禁永远通过）。
 */
export const CONTRACT_PERMISSIONS_FILE = 'packages/platform-any/contract/src/permissions.ts'

/** 权限串形态（与 contract permissions.ts 的叶子一致：前缀 + 非空段，允许连字符 / 驼峰） */
export const PERMISSION_VALUE_PATTERN = /^(?:system|app|me):[\w-]+(?::[\w-]+)*$/

/**
 * 从 contract permissions.ts 源码提取权限全集。
 * 只认单引号字面量叶子；值形态受 `PERMISSION_VALUE_PATTERN` 约束。
 *
 * C4（C3 review 挂账）：**先剥注释再取串**。旧实现直接对原文 `/…/g`，注释里被
 */
export function parseContractPermissions(text: string): Set<string> {
  const code = stripComments(text)
  const values = [...code.matchAll(/'([^']+)'/g)]
    .map((match) => match[1]!)
    .filter((value) => PERMISSION_VALUE_PATTERN.test(value))

  if (values.length === 0) {
    throw new Error(
      `${CONTRACT_PERMISSIONS_FILE} 里没有解析到任何权限串（只支持 KEY: '字面量' 形态）。` +
        '解析为空会让 seed 权限 parity 静默通过 —— 请恢复字面量形态或同步本解析器。',
    )
  }

  return new Set(values)
}

/** 读取真实仓库里的 contract 权限全集（用例的默认值；夹具根目录里没有 packages/） */
export function loadContractPermissions(repoRoot = REPO_ROOT): ReadonlySet<string> {
  return parseContractPermissions(readFileSync(join(repoRoot, CONTRACT_PERMISSIONS_FILE), 'utf8'))
}

/**
 * 菜单枚举契约的源码路径（C4 review）。
 *
 * `sys_menu.type` / `sys_menu.ternal` 的值集真源是 contract 的 `MenuType` / `MenuTernal`
 * （`export const NAME = { KEY: '字面量' } as const`，与字典 parity 同一解析手法）。
 * 为什么单列：component/name 对账只查 `type = 'menu'` 且 `ternal = 'none'` 的行 ——
 * `type: 'Menu'` 这类拼错值会让整行从对账里**静默消失**，所以必须先做枚举校验。
 */
export const CONTRACT_MENU_FILE = 'packages/platform-any/contract/src/menu.ts'

export interface IContractMenuEnums {
  types: ReadonlySet<string>
  ternals: ReadonlySet<string>
}

/**
 * 读取真实仓库的菜单枚举值集（`MenuType` / `MenuTernal`）。
 * 文件缺失 / 常量形态变化一律抛（复用 `parseContractConstValues` 的 fail loudly 口径）。
 */
export function loadContractMenuEnums(repoRoot = REPO_ROOT): IContractMenuEnums {
  const text = readFileSync(join(repoRoot, CONTRACT_MENU_FILE), 'utf8')
  return {
    types: parseContractConstValues(text, 'MenuType', `${CONTRACT_MENU_FILE}#MenuType`),
    ternals: parseContractConstValues(text, 'MenuTernal', `${CONTRACT_MENU_FILE}#MenuTernal`),
  }
}

/**
 * contract 值 → `sys_dict_data.value`（字符列）的映射规则。
 *
 * 只在**显式声明**时生效，parity 比对处不做任何隐式转换：字典值列是字符串，而部分
 * contract 常量是数值（GB 标准小整数等），两种形态必须由条目自己说清怎么对齐。
 */
export type DictValueMapping = 'stringifiedNumber'

/** 一张字典的 parity 来源：字典类型名 + contract 源码文件 + 常量名（+ 可选值映射） */
export interface DictParitySource {
  dictType: string
  contractFile: string
  contractConst: string
  valueMapping?: DictValueMapping
}

/**
 * 字典 parity 表（C7 / C4 /）—— 语义枚举型 4 张 + 字典布尔值协议 1 组 +
 * 性别数值映射 1 组。
 *
 * 值集真源是 contract 的领域模块（C5 上收），字典数据只是它们的**展示副本**：
 * server 写日志 / 缓存时落下的是 contract 值，admin 的 `dictType` 列按值查字典行取标签。
 * seed 少一个值 = 该值显示裸串；多一个值 = 死行（永远匹配不到新数据）。
 * 纯展示型字典（`gbt_nation` / `gbt_edu` 等）不纳管 —— 它们的值集是国标文本，
 * 不是交叉 wire 枚举。`gbt_sex` 例外：它是 `sys_user.gender` 的字典副本，
 */
export const DICT_CONTRACT_PARITY: ReadonlyArray<DictParitySource> = [
  {
    dictType: 'sys_auth_type',
    contractFile: 'packages/platform-any/contract/src/audit.ts',
    contractConst: 'WalnutAdminConstDecoratorLogAuthType',
  },
  {
    dictType: 'sys_action_type',
    contractFile: 'packages/platform-any/contract/src/audit.ts',
    contractConst: 'WalnutAdminConstDecoratorLogOperateAction',
  },
  {
    dictType: 'sys_operate_type',
    contractFile: 'packages/platform-any/contract/src/audit.ts',
    contractConst: 'WalnutAdminConstDecoratorLogOperateType',
  },
  {
    dictType: 'app_cache_type',
    contractFile: 'packages/platform-any/contract/src/cache.ts',
    contractConst: 'WalnutAdminConstAppCacheType',
  },
  {
    dictType: 'sys_shared_status',
    contractFile: 'packages/platform-any/contract/src/dict.ts',
    contractConst: 'DictBooleanValueConst',
  },
  // C4（C7 review 挂账）：两张「值已一致、有真实消费点」的字典并入 parity。
  // app_setting_type 是 `sys_setting.setting_type` 的 wire 值集（server 设置行 / admin
  // 设置页筛选都消费）；sys_type 是 `sys_dict_data.tag_type`（Naive UI tag type 同形）。
  {
    dictType: 'app_setting_type',
    contractFile: 'packages/platform-any/contract/src/setting.ts',
    contractConst: 'WalnutAdminConstAppSettingType',
  },
  {
    dictType: 'sys_type',
    contractFile: 'packages/platform-any/contract/src/domain.ts',
    contractConst: 'SysDictDataTagTypeConst',
  },
  //`gbt_sex` 的 dict value 是字符串 `'0'`/`'1'`/`'2'`/`'9'`，contract
  // `SysUserGenderConst` 是数值 0/1/2/9（GB 标准；wire / DTO 面保持数值，历史语义如此）。
  // 映射规则在条目上显式声明，parity 按 `String(v)` 对齐后全等比对。
  {
    dictType: 'gbt_sex',
    contractFile: 'packages/platform-any/contract/src/domain.ts',
    contractConst: 'SysUserGenderConst',
    valueMapping: 'stringifiedNumber',
  },
]

/**
 * 定位 contract 源码里 `export const NAME = { … } as const` 的常量块。
 *
 * 找不到 —— 直接抛：静默空集会让 parity 永远通过。
 */
function extractContractConstBlock(text: string, constName: string, source: string): string {
  const block = text.match(
    new RegExp(`export const ${constName}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as const`),
  )?.[1]

  if (block === undefined) {
    throw new Error(
      `${source} 里找不到 \`export const ${constName} = { … } as const\` —— ` +
        '字典 parity 只支持字面量对象形态；请恢复该形态或同步本解析器。',
    )
  }

  return block
}

/**
 * 从 contract 源码提取某个 `as const` 常量对象的**字符串**值集。
 *
 * 只认 `export const NAME = { KEY: '字面量' … } as const` 形态（与仓内常量写法一致）。
 * 块里一个值都没解析到 —— 直接抛：静默空集会让 parity 永远通过。
 */
export function parseContractConstValues(
  text: string,
  constName: string,
  source = `${constName}`,
): Set<string> {
  const block = extractContractConstBlock(text, constName, source)

  const values = [...block.matchAll(/:\s*'([^']+)'/g)].map((match) => match[1]!)

  if (values.length === 0) {
    throw new Error(
      `${source} 的 ${constName} 里没有解析到任何 \`KEY: '字面量'\` 值 —— ` +
        '空值集会让字典 parity 静默通过，请同步本解析器。',
    )
  }

  return new Set(values)
}

/**
 * 从 contract 源码提取某个 `as const` 常量对象的**数值**值集。
 *
 * 只认 `export const NAME = { KEY: 数字 … } as const` 形态。供 `stringifiedNumber`
 * 映射使用；块里一个数值都没解析到同样直接抛（防止映射静默退化成空集）。
 */
export function parseContractConstNumberValues(
  text: string,
  constName: string,
  source = `${constName}`,
): Set<number> {
  const block = extractContractConstBlock(text, constName, source)

  const values = [...block.matchAll(/:\s*(-?\d+(?:\.\d+)?)/g)].map((match) => Number(match[1]))

  if (values.length === 0) {
    throw new Error(
      `${source} 的 ${constName} 里没有解析到任何 \`KEY: 数值字面量\` 值 —— ` +
        '数值映射（stringifiedNumber）只支持数值字面量对象形态；请恢复该形态或同步本解析器。',
    )
  }

  return new Set(values)
}

/**
 * 映射规则实现表：规则名 → 「contract 源码 → seed 值集（字符串）」。
 *
 * `Record<DictValueMapping, …>` 强制穷举：新增规则必须在这里落实现，parity 比对处
 * 永远拿不到「未映射的数值」—— 隐式转换没有入口。
 *
 * `stringifiedNumber` 的原因：`sys_dict_data.value` 是字符列，`gbt_sex` 历史
 * 落库值就是 `'0'`/`'1'`/`'2'`/`'9'`；而 contract `SysUserGenderConst` 是 DTO / wire
 * 面的数值 0/1/2/9（GB 标准 + `sys_user.gender` smallint + CHECK 约束）。两侧都不能
 */
const DICT_VALUE_MAPPING_IMPLS: Record<
  DictValueMapping,
  (text: string, constName: string, source: string) => ReadonlySet<string>
> = {
  stringifiedNumber: (text, constName, source) =>
    new Set([...parseContractConstNumberValues(text, constName, source)].map((v) => String(v))),
}

/**
 * 读取真实仓库里全部受管字典的 contract 值集（`dictType → 值集`）。
 *
 * 与权限 parity 同一口径：读**源码文本**，不 import 构建产物；文件缺失 / 常量形态变化
 * 一律抛（fail loudly），不静默退化成空集。条目声明了 `valueMapping` 的，按映射表
 */
export function loadContractDictValues(
  repoRoot = REPO_ROOT,
): ReadonlyMap<string, ReadonlySet<string>> {
  const sources = new Map<string, string>()
  const result = new Map<string, ReadonlySet<string>>()

  for (const entry of DICT_CONTRACT_PARITY) {
    let text = sources.get(entry.contractFile)
    if (text === undefined) {
      text = readFileSync(join(repoRoot, entry.contractFile), 'utf8')
      sources.set(entry.contractFile, text)
    }

    const source = `${entry.contractFile}#${entry.contractConst}`
    const parse =
      entry.valueMapping === undefined
        ? parseContractConstValues
        : DICT_VALUE_MAPPING_IMPLS[entry.valueMapping]

    result.set(entry.dictType, parse(text, entry.contractConst, source))
  }

  return result
}

export interface SeedFinding {
  file: string
  detail: string
}

interface Row extends Record<string, unknown> {}

/**
 * 收集所有问题（纯函数式：给个仓库根目录就能跑，便于用例拿临时目录构造反例）。
 *
 * `contractPermissions` / `contractDictValues` / `contractMenuEnums` 缺省用真实仓库的
 * contract 值集：夹具根目录是临时目录、不含 `packages/`，判据的来源必须是「仓库当前
 */
export function collectFindings(
  repoRoot: string,
  seedDir = 'apps/server/db/seed',
  contractPermissions: ReadonlySet<string> = loadContractPermissions(),
  contractDictValues: ReadonlyMap<string, ReadonlySet<string>> = loadContractDictValues(),
  adminViewModules: readonly IAdminViewModule[] | null = readAdminViewModules(repoRoot),
  contractMenuEnums: IContractMenuEnums = loadContractMenuEnums(),
): SeedFinding[] {
  const dir = join(repoRoot, seedDir)
  const findings: SeedFinding[] = []
  const add = (file: string, detail: string): void => {
    findings.push({ file, detail })
  }

  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
  const names = files.map((f) => f.replace(/\.json$/, ''))

  for (const required of REQUIRED_COLLECTIONS) {
    if (!names.includes(required))
      add(seedDir, `缺少必需集合 ${required}.json（装出来的环境会缺一块）`)
  }
  for (const required of REQUIRED_JUNCTION_COLLECTIONS) {
    if (!names.includes(required))
      add(seedDir, `缺少必需 junction 文件 ${required}.json（登录后权限/菜单会空掉且不报错）`)
  }
  for (const forbidden of FORBIDDEN_COLLECTIONS) {
    if (names.includes(forbidden))
      add(`${seedDir}/${forbidden}.json`, `这个集合**刻意不进仓**（理由见该目录 README），请删掉它`)
  }
  const known = new Set<string>([...SEED_TABLES, ...JUNCTION_TABLES])
  for (const name of names) {
    if (!known.has(name))
      add(
        `${seedDir}/${name}.json`,
        `未登记的表文件（既不是业务集合也不是 junction）—— 先确认它该不该进仓`,
      )
  }

  let total = 0
  for (const file of files) {
    const rel = `${seedDir}/${file}`
    const size = statSync(join(dir, file)).size
    total += size
    if (size > FILE_BUDGET_BYTES)
      add(
        rel,
        `单文件 ${(size / 1024).toFixed(0)}KB 超过预算 ${FILE_BUDGET_BYTES / 1024}KB —— 这种体量该考虑当发版资产发`,
      )

    const text = readFileSync(join(dir, file), 'utf8')

    // 凭据形状（先扫原文：解析失败也照样能报出来）
    for (const key of FORBIDDEN_KEYS) {
      if (text.includes(`"${key}"`))
        add(rel, `出现凭据形状的字段 \`${key}\` —— 这类数据（密钥/凭证/MFA 密文）不能进公开仓`)
    }
    // 真源形态：出现 Extended JSON 包装说明有人把历史导出原样塞回来了
    for (const marker of LEGACY_EJSON_MARKERS) {
      if (text.includes(marker))
        add(
          rel,
          `出现 Extended JSON 包装 ${marker} —— 真源是 PG 行形态（\`{ id, created_at, … }\`），历史导出请先 reshape`,
        )
    }

    let rows: Row[]
    try {
      rows = parseSeedFile(text)
    } catch (error) {
      add(rel, `解析失败：${error instanceof Error ? error.message : String(error)}`)
      continue
    }

    findings.push(...findRowShape(file, rel, rows))

    // 未脱敏的个人数据：用**与 `db:export:pg --anonymize` 同一套规则**自检（`db/anonymize.ts`）——
    // 于是"有人把带真实个人数据的集合放进仓"与"字段改名绕过脱敏规则"都会在这里被点名到字段路径。
    for (const hit of rows.flatMap((row) => findUnmaskedPersonal(row)).slice(0, 5))
      add(rel, `未脱敏的个人数据：${hit}（判据见 db/anonymize.ts；这类数据不该进仓）`)

    // 裁剪必须已经生效：拿策略再跑一遍，结果必须与文件内容一致（否则说明有人导了未裁剪的原始数据）
    const collection = file.replace(/\.json$/, '')
    const policy = SEED_POLICY[collection] as SeedPolicy | undefined
    if (policy !== undefined) {
      const curated = applyPolicy(collection, rows)
      if (JSON.stringify(curated) !== JSON.stringify(rows))
        add(
          rel,
          `内容未按 policy.ts 裁剪（例如 ${collection} 里混进了非演示账号或未置空的头像）—— 请重新生成 seed`,
        )
    }
  }

  if (total > TOTAL_BUDGET_BYTES)
    add(
      seedDir,
      `数据集合计 ${(total / 1024).toFixed(0)}KB 超过预算 ${TOTAL_BUDGET_BYTES / 1024}KB`,
    )

  const loaded = new Map<string, Row[] | undefined>()
  for (const file of files) {
    try {
      loaded.set(file.replace(/\.json$/, ''), parseSeedFile(readFileSync(join(dir, file), 'utf8')))
    } catch {
      loaded.set(file.replace(/\.json$/, ''), undefined)
    }
  }

  findings.push(...referentialFindings(loaded, seedDir))
  findings.push(...appSettingFindings(loaded.get('app_setting'), seedDir))
  findings.push(...menuEnumFindings(loaded.get('sys_menu'), contractMenuEnums, seedDir))
  findings.push(...menuPermissionFindings(loaded.get('sys_menu'), contractPermissions, seedDir))
  findings.push(...collectMenuViewFindings(loaded.get('sys_menu'), adminViewModules, seedDir))
  findings.push(
    ...dictParityFindings(
      loaded.get('sys_dict_type'),
      loaded.get('sys_dict_data'),
      loaded.get('sys_lang'),
      loaded.get('sys_locale'),
      contractDictValues,
      seedDir,
    ),
  )
  return findings
}

/**
 * 字典值集 parity（C7 / C4 增强）：受管字典的 `sys_dict_data.value` 集合必须与 contract
 * 值集**全等**，且每组值集显式按**排序数组**比较。
 *
 * 为什么是两个方向都要查：
 */
function dictParityFindings(
  typeRows: Row[] | undefined,
  dataRows: Row[] | undefined,
  langRows: Row[] | undefined,
  localeRows: Row[] | undefined,
  contractValues: ReadonlyMap<string, ReadonlySet<string>>,
  seedDir: string,
): SeedFinding[] {
  if (typeRows === undefined || dataRows === undefined) return []

  const findings: SeedFinding[] = []
  const typeIdByName = new Map(typeRows.map((row) => [String(row.type), String(row.id)]))

  // label 必须在两种语言的 sys_locale 里都存在（缺 lang 行 / 缺 locale 行都判红）
  const langIdByCode = new Map((langRows ?? []).map((row) => [String(row.lang), String(row.id)]))
  const localeKeysByLang = new Map<string, Set<string>>()
  for (const row of localeRows ?? []) {
    const langId = String(row.lang_id)
    const keys = localeKeysByLang.get(langId) ?? new Set<string>()
    keys.add(String(row.key))
    localeKeysByLang.set(langId, keys)
  }

  const TRANSLATED_LANGS = ['zh_CN', 'en_US'] as const
  // 受管字典行有翻译核对面 ⇒ 两种语言的语言行必须存在（缺了就无法核对；不重复报
  // 「缺 sys_lang.json 文件」，那是 REQUIRED_COLLECTIONS 的职责）
  if (langRows !== undefined) {
    for (const lang of TRANSLATED_LANGS) {
      if (!langIdByCode.has(lang))
        findings.push({
          file: `${seedDir}/sys_lang.json`,
          detail:
            `缺少语言 ${lang} 的 sys_lang 行 —— 受管字典 label 的翻译完整性无法核对` +
            '（缺翻译会以裸 key 显示在页面上）',
        })
    }
  }

  for (const [dictType, expected] of contractValues) {
    const typeId = typeIdByName.get(dictType)
    if (typeId === undefined) {
      findings.push({
        file: `${seedDir}/sys_dict_type.json`,
        detail:
          `缺少受管字典类型 ${dictType}（contract 有对应值集，字典 seed 却没有这张表）—— ` +
          'parity 会因空集恒通过，所以这里直接判红',
      })
      continue
    }

    const rows = dataRows.filter((row) => String(row.type_id) === typeId)
    const actualValues = rows.map((row) => String(row.value))
    const uniqueActual = new Set(actualValues)

    // 重复值：同类型同值多行（旧实现 Set 去重后会静默通过）
    const duplicated = [
      ...new Set(actualValues.filter((value, index) => actualValues.indexOf(value) !== index)),
    ]
    for (const value of duplicated.sort())
      findings.push({
        file: `${seedDir}/sys_dict_data.json`,
        detail:
          `字典 ${dictType} 的值 \`${value}\` 重复出现（同一 type_id + value 多行）—— ` +
          '下拉会出现两个同值选项且排序不确定；删到只剩一行',
      })

    const actualSorted = [...uniqueActual].sort()
    const expectedSorted = [...expected].sort()

    for (const value of expectedSorted) {
      if (!uniqueActual.has(value))
        findings.push({
          file: `${seedDir}/sys_dict_data.json`,
          detail:
            `字典 ${dictType} 缺少值 \`${value}\`（contract 有、seed 没有）—— ` +
            `该值落库后日志 / 缓存页会显示裸串；contract 值集 = [${expectedSorted.join(', ')}]，` +
            `seed 值集 = [${actualSorted.join(', ')}]`,
        })
    }

    for (const value of actualSorted) {
      if (!expected.has(value))
        findings.push({
          file: `${seedDir}/sys_dict_data.json`,
          detail:
            `字典 ${dictType} 含 contract 之外的值 \`${value}\`（死行：没有代码会写入这个值）` +
            `—— contract 值集 = [${expectedSorted.join(', ')}]，seed 值集 = [${actualSorted.join(', ')}]`,
        })
    }

    // 受管字典行 label 必须在 zh_CN / en_US 的 sys_locale 存在（缺翻译判红）
    for (const row of rows) {
      const value = String(row.value)
      const label = row.label

      if (typeof label !== 'string' || label === '') {
        findings.push({
          file: `${seedDir}/sys_dict_data.json`,
          detail: `字典 ${dictType} 的值 \`${value}\` 的 label 必须是非空 i18n key（收到 ${typeof label}）`,
        })
        continue
      }

      for (const lang of TRANSLATED_LANGS) {
        const langId = langIdByCode.get(lang)
        if (langId === undefined) continue

        if (!(localeKeysByLang.get(langId)?.has(label) ?? false))
          findings.push({
            file: `${seedDir}/sys_locale.json`,
            detail:
              `字典 ${dictType} 的值 \`${value}\` 的 label \`${label}\` 在 ${lang} 的 sys_locale 里不存在` +
              '—— 页面会显示裸 key，补一行翻译（两个语言都要）',
          })
      }
    }
  }

  return findings
}

// ─── 菜单 ↔ admin 视图对账（C4 / G4）────────────────────────────────────────────

/**
 * admin 视图根目录。**glob 集合的真源是 admin 构建面**
 * （`src/router/utils/route.ts` 的 `import.meta.glob`，以 `../../views` 为根递归匹配
 * 全部 `.vue`），这里按文件系统递归枚举同一集合（判定规则完全相同：
 * `views/<component>.vue` 是 component 的归属文件）。
 */
export const ADMIN_VIEWS_DIR = 'apps/admin/src/views'

/**
 * glob 锚点（C4 review）：`ADMIN_VIEWS_DIR` 的 fs 枚举镜像的是 route.ts 里那行
 * `import.meta.glob`（`../../views` 递归匹配全部 `.vue`）。route.ts 把 glob 改窄（例如只收
 * `views/system`）时，门禁仍按全量视图对账 —— 判定口径分叉且无人发现。用例直接断言
 * route.ts 源码含该字面量（真实仓库用例），改窄 / 换形态立刻红。
 */
export const ADMIN_ROUTE_FILE = 'apps/admin/src/router/utils/route.ts'
export const ADMIN_VIEWS_GLOB = '../../views/**/*.vue'

/** 一个 admin 视图组件：component 标识（相对 views 的路径去掉 .vue）+ defineOptions name */
export interface IAdminViewModule {
  component: string
  name: string | null
  file: string
}

function listVueFiles(dir: string, prefix = ''): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) found.push(...listVueFiles(join(dir, entry.name), rel))
    else if (entry.isFile() && entry.name.endsWith('.vue')) found.push(rel)
  }
  return found
}

/**
 * 读 admin 视图组件清单（component → defineOptions name）。
 *
 * 目录不存在返回 `null`：本函数同时被单元测试的临时仓库根复用（夹具里没有 admin 源码）。
 * **真实门禁路径（`main`）会先断言目录存在**，所以「admin 目录被删/搬走」不会静默跳过。
 */
export function readAdminViewModules(repoRoot = REPO_ROOT): IAdminViewModule[] | null {
  const viewsRoot = join(repoRoot, ADMIN_VIEWS_DIR)
  if (!existsSync(viewsRoot)) return null

  return listVueFiles(viewsRoot)
    .map((file) => {
      const text = readFileSync(join(viewsRoot, file), 'utf8')
      // 组件名只认 `defineOptions({ … name: 'X' … })` 的顶层写法（仓内视图的约定；
      // 无名的都是非菜单组件，不参与本对账）
      const options = /defineOptions\s*\(\s*\{([\s\S]*?)\}\s*\)/.exec(text)?.[1] ?? ''
      const name = /\bname\s*:\s*['"]([^'"]+)['"]/.exec(options)?.[1] ?? null

      return {
        component: file.replace(/\.vue$/, ''),
        name,
        file: `${ADMIN_VIEWS_DIR}/${file}`,
      }
    })
    .sort((left, right) => left.component.localeCompare(right.component))
}

/**
 * seed 菜单 ↔ admin 视图对账（C4 实测结论见文件头）：
 *
 * `resolveViewModules(node.component)` 在 glob 集合里匹配不到时返回 `undefined`，
 * `buildRoutes` 仍然把这条记录注册进 vue-router（组件缺失 / 子路由缺失）—— 访问该菜单
 */
export function collectMenuViewFindings(
  menuRows: Row[] | undefined,
  viewModules: readonly IAdminViewModule[] | null,
  seedDir: string,
): SeedFinding[] {
  if (menuRows === undefined || viewModules === null) return []

  const findings: SeedFinding[] = []
  const byComponent = new Map(viewModules.map((module) => [module.component, module]))

  for (const [index, row] of menuRows.entries()) {
    if (row.type !== 'menu') continue
    if (String(row.ternal ?? 'none') !== 'none') continue

    const where = `第 ${index} 行（${String(row.name ?? row.title ?? row.id)}）`
    const name = row.name
    const component = row.component

    if (typeof name !== 'string' || name === '') {
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail: `${where} 是 menu 行，但 name 不是非空字符串（路由名 / keep-alive 依赖它）`,
      })
      continue
    }

    if (typeof component !== 'string' || component === '') {
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail:
          `${where} 是 ternal=none 的 menu 行，但 component 为空 —— ` +
          'buildRoutes 会拿到 undefined 组件并照样注册（空白页）',
      })
      continue
    }

    const module = byComponent.get(component)
    if (module === undefined) {
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail:
          `${where} 的 component \`${component}\` 在 ${ADMIN_VIEWS_DIR} 下找不到对应 .vue` +
          `（import.meta.glob 集合里没有它）—— resolveViewModules 返回 undefined，` +
          '菜单访问是空白页且构建不报错',
      })
      continue
    }

    if (module.name === null) {
      findings.push({
        file: module.file,
        detail:
          `菜单 ${name} 对应的视图没有 defineOptions({ name }) —— keep-alive 按组件名匹配，` +
          '缓存会静默失效；补上 name 并与 seed 菜单 name 对齐',
      })
      continue
    }

    if (module.name !== name) {
      findings.push({
        file: module.file,
        detail:
          `视图的 defineOptions name \`${module.name}\` 与 seed 菜单 name \`${name}\` 不一致` +
          '（keep-alive include 用的是菜单 name，组件名不一致时该页缓存静默失效）—— ' +
          '两边对齐到同一个名字',
      })
    }
  }

  return findings
}

/**
 * `sys_menu.type` / `sys_menu.ternal` 枚举校验（C4 review）。
 *
 * 为什么必须做在 component/name 对账**之前**：对账只查 `type = 'menu'` 且
 * `ternal = 'none'` 的行。把 `type` 拼成 `Menu` / `elementt` 之类的未知值，整行就会从
 */
export function menuEnumFindings(
  rows: Row[] | undefined,
  enums: IContractMenuEnums,
  seedDir: string,
): SeedFinding[] {
  if (rows === undefined) return []

  const findings: SeedFinding[] = []
  const types = [...enums.types].sort().join(', ')
  const ternals = [...enums.ternals].sort().join(', ')

  for (const [index, row] of rows.entries()) {
    const where = `第 ${index} 行（${String(row.title ?? row.name ?? row.id)}）`

    if (typeof row.type !== 'string' || !enums.types.has(row.type))
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail:
          `${where} 的 type 不是 contract MenuType 值集 [${types}] 之一` +
          `（收到 ${JSON.stringify(row.type)}）—— 未知 type 会让菜单对账整行静默跳过`,
      })

    // ternal 缺省 = none（列默认值），只有显式值才参与枚举校验
    if (row.ternal !== null && row.ternal !== undefined) {
      if (typeof row.ternal !== 'string' || !enums.ternals.has(row.ternal))
        findings.push({
          file: `${seedDir}/sys_menu.json`,
          detail:
            `${where} 的 ternal 不是 contract MenuTernal 值集 [${ternals}] 之一` +
            `（收到 ${JSON.stringify(row.ternal)}）—— 未知 ternal 会让菜单对账整行静默跳过`,
        })
    }
  }

  return findings
}

/**
 * `sys_menu.permission ⊆ contract 权限全集`（C3：seed 权限 parity，单向往）。
 *
 * 为什么单向往：菜单登记是**产品侧**决策（哪些权限点进菜单、授给哪个角色），
 * 「每个权限都必须有菜单行」不是机械事实；但反过来「菜单里出现没有 controller 执行点的
 */
function menuPermissionFindings(
  rows: Row[] | undefined,
  allowed: ReadonlySet<string>,
  seedDir: string,
): SeedFinding[] {
  if (rows === undefined) return []

  const findings: SeedFinding[] = []
  for (const [index, row] of rows.entries()) {
    const permission = row.permission
    if (permission === null || permission === undefined || permission === '') continue

    if (typeof permission !== 'string') {
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail: `第 ${index} 行的 permission 必须是字符串或 null（收到 ${typeof permission}）`,
      })
      continue
    }

    if (!allowed.has(permission)) {
      const title = typeof row.title === 'string' ? row.title : String(row.id)
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail:
          `第 ${index} 行（${title}）的权限串 ${permission} 不在 contract 权限全集里` +
          '（死权限：没有 HasPermission 执行点；从 seed 删除该行，或先给 controller 补端点并在 contract 登记）',
      })
    }
  }

  return findings
}

/** 解析一个 seed 文件：必须是**行数组**（纯 JSON，不认 Extended JSON 包装） */
export function parseSeedFile(text: string): Row[] {
  const parsed = JSON.parse(text) as unknown
  if (!Array.isArray(parsed)) throw new TypeError('seed 文件必须是行数组（JSON array）')
  return parsed as Row[]
}

/**
 * 行形态判据：
 * - 业务表每行必须有 uuid 的 `id` 与 `created_at` / `updated_at`（ISO 字符串）；
 * - junction 表两列都必须是 uuid（复合主键，没有 `id`）；
 * - 同一文件里所有行的列集一致（不一致说明有人手改了某一行，灌库时会错位/静默漏列）。
 */
function findRowShape(file: string, rel: string, rows: Row[]): SeedFinding[] {
  const [first] = rows
  if (!first) return []
  const collection = file.replace(/\.json$/, '')
  const isJunction = JUNCTION_TABLES.includes(collection)
  const cols = Object.keys(first)
  const local: SeedFinding[] = []

  for (const [index, row] of rows.entries()) {
    const where = `${rel} 第 ${index} 行`
    const keys = Object.keys(row)
    if (keys.length !== cols.length || keys.some((key) => !cols.includes(key))) {
      local.push({
        file: rel,
        detail: `${where} 的列集与首行不一致（列集必须逐行一致：${cols.join(', ')}）`,
      })
      break
    }
    if (isJunction) {
      const bad = keys.filter(
        (key) => typeof row[key] !== 'string' || !UUID_RE.test(String(row[key])),
      )
      if (bad.length > 0)
        local.push({
          file: rel,
          detail: `${where} 的 ${bad.join(', ')} 必须是 uuid（junction 表是复合主键）`,
        })
      if (keys.includes('id'))
        local.push({
          file: rel,
          detail: `${where} 不该有 id 列（${collection} 是 junction 表，主键是两列引用）`,
        })
      continue
    }
    if (typeof row.id !== 'string' || !UUID_RE.test(row.id))
      local.push({
        file: rel,
        detail: `${where} 的 id 必须是 uuid（PG 主键本体），收到：${String(row.id)}`,
      })
    for (const column of ['created_at', 'updated_at']) {
      const value = row[column]
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
        local.push({
          file: rel,
          detail: `${where} 的 ${column} 必须是 ISO 时间字符串（PG timestamptz 直接吃它）`,
        })
    }
  }

  if (!isJunction && !cols.includes('id'))
    local.push({ file: rel, detail: `业务表文件没有 id 列 —— 必须是行形态（\`{ id, … }\`）` })

  return local
}

/**
 * `app_setting` 显式默认行：键必须存在、值必须可被读腿原样解析。
 * 缺行 / 形态不对都点名到 setting_key，避免「seed 跑完看起来成功、黑名单写腿永远 no-op」。
 */
function appSettingFindings(rows: Row[] | undefined, seedDir: string): SeedFinding[] {
  if (rows === undefined) return []

  const findings: SeedFinding[] = []
  for (const requirement of REQUIRED_APP_SETTING_KEYS) {
    const row = rows.find((item) => item.setting_key === requirement.key)
    if (row === undefined) {
      findings.push({
        file: `${seedDir}/app_setting.json`,
        detail: `缺少显式默认行 ${requirement.key}（seed 必须显式给出该默认值，缺行会退回代码兜底或静默失效）`,
      })
      continue
    }

    const value = row.setting_value
    if (typeof value !== 'string') {
      findings.push({
        file: `${seedDir}/app_setting.json`,
        detail: `${requirement.key} 的 setting_value 必须是 JSON 字符串`,
      })
      continue
    }

    const error = requirement.validate(value)
    if (error !== null)
      findings.push({
        file: `${seedDir}/app_setting.json`,
        detail: `${requirement.key} 形态不对：${error}`,
      })
  }

  return findings
}

/**
 * 引用完整性：junction 的两端、用户当前角色、设置的默认角色、菜单父子、语言/字典的外键。
 *
 * 为什么要在**数据侧**再查一遍（PG 有 FK）：这些行是**分文件**的，删掉一个文件/改坏一个 id
 * 时 PG 会在灌库那一刻报错，而报错信息只在你真的去灌库时才看得到；这里是「提交就红」。
 */
function referentialFindings(
  loaded: ReadonlyMap<string, Row[] | undefined>,
  seedDir: string,
): SeedFinding[] {
  const findings: SeedFinding[] = []
  const ids = (name: string): Set<string> =>
    new Set((loaded.get(name) ?? []).map((row) => String(row.id)))

  const roleIds = ids('sys_role')
  const menuIds = ids('sys_menu')
  const userIds = ids('sys_user')
  const langIds = ids('sys_lang')
  const dictTypeIds = ids('sys_dict_type')

  // ── realm 值域与跨域授权（账号域隔离的 seed 侧判据） ───────────────────────
  // 缺省按 admin 处理（与 PG 列 DEFAULT / 实体默认一致）；显式值只允许 admin / app。
  const SEED_REALMS = new Set(['admin', 'app'])
  const realmOf = (row: Row): string =>
    row.realm === undefined || row.realm === null ? 'admin' : String(row.realm)
  const realmById = (name: string): Map<string, string> =>
    new Map((loaded.get(name) ?? []).map((row) => [String(row.id), realmOf(row)]))

  for (const collection of ['sys_user', 'sys_role', 'sys_menu'] as const) {
    for (const row of loaded.get(collection) ?? []) {
      if (row.realm !== undefined && !SEED_REALMS.has(String(row.realm)))
        findings.push({
          file: `${seedDir}/${collection}.json`,
          detail: `realm 只能是 admin / app（${String(row.id)} 收到 ${String(row.realm)}）`,
        })
    }
  }

  const userRealmById = realmById('sys_user')
  const roleRealmById = realmById('sys_role')
  const menuRealmById = realmById('sys_menu')

  for (const row of loaded.get('sys_user_role') ?? []) {
    const userRealm = userRealmById.get(String(row.user_id))
    const roleRealm = roleRealmById.get(String(row.role_id))
    if (userRealm !== undefined && roleRealm !== undefined && userRealm !== roleRealm)
      findings.push({
        file: `${seedDir}/sys_user_role.json`,
        detail: `跨 realm 授权：用户 ${String(row.user_id)}（${userRealm}）挂角色 ${String(
          row.role_id,
        )}（${roleRealm}）`,
      })
  }

  for (const row of loaded.get('sys_role_menu') ?? []) {
    const roleRealm = roleRealmById.get(String(row.role_id))
    const menuRealm = menuRealmById.get(String(row.menu_id))
    if (roleRealm !== undefined && menuRealm !== undefined && roleRealm !== menuRealm)
      findings.push({
        file: `${seedDir}/sys_role_menu.json`,
        detail: `跨 realm 授权：角色 ${String(row.role_id)}（${roleRealm}）挂菜单 ${String(
          row.menu_id,
        )}（${menuRealm}）`,
      })
  }

  for (const row of loaded.get('sys_user_role') ?? []) {
    if (!userIds.has(String(row.user_id)))
      findings.push({
        file: `${seedDir}/sys_user_role.json`,
        detail: `授权行指向不存在的用户 ${String(row.user_id)}（这条授权会被静静丢掉）`,
      })
    if (!roleIds.has(String(row.role_id)))
      findings.push({
        file: `${seedDir}/sys_user_role.json`,
        detail: `授权行指向不存在的角色 ${String(row.role_id)}（登录后权限会空掉且不报错）`,
      })
  }

  for (const row of loaded.get('sys_role_menu') ?? []) {
    if (!roleIds.has(String(row.role_id)))
      findings.push({
        file: `${seedDir}/sys_role_menu.json`,
        detail: `授权行指向不存在的角色 ${String(row.role_id)}`,
      })
    if (!menuIds.has(String(row.menu_id)))
      findings.push({
        file: `${seedDir}/sys_role_menu.json`,
        detail: `角色 ${String(row.role_id)} 指向不存在的菜单 ${String(row.menu_id)}`,
      })
  }

  for (const row of loaded.get('sys_user') ?? []) {
    const current = row.current_role_id
    if (current !== null && current !== undefined && !roleIds.has(String(current)))
      findings.push({
        file: `${seedDir}/sys_user.json`,
        detail: `${String(row.user_name)} 的 current_role_id 指向不存在的角色 ${String(current)}`,
      })
  }

  const defaultRole = String(
    (loaded.get('app_setting') ?? []).find((row) => row.setting_key === 'app.default.role')
      ?.setting_value ?? '',
  )
  if (defaultRole !== '' && !roleIds.has(defaultRole))
    findings.push({
      file: `${seedDir}/app_setting.json`,
      detail: `app.default.role 指向不存在的角色 ${defaultRole}（新用户注册会落到空角色）`,
    })

  for (const row of loaded.get('sys_menu') ?? []) {
    const pid = row.pid
    if (pid !== null && pid !== undefined && !menuIds.has(String(pid)))
      findings.push({
        file: `${seedDir}/sys_menu.json`,
        detail: `菜单 ${String(row.title ?? row.id)} 的 pid 指向不存在的菜单 ${String(pid)}`,
      })
  }

  for (const row of loaded.get('sys_locale') ?? []) {
    if (!langIds.has(String(row.lang_id)))
      findings.push({
        file: `${seedDir}/sys_locale.json`,
        detail: `语言包 ${String(row.key)} 的 lang_id 指向不存在的语言 ${String(row.lang_id)}`,
      })
  }

  for (const row of loaded.get('sys_dict_data') ?? []) {
    if (!dictTypeIds.has(String(row.type_id)))
      findings.push({
        file: `${seedDir}/sys_dict_data.json`,
        detail: `字典 ${String(row.label)} 的 type_id 指向不存在的字典类型 ${String(row.type_id)}`,
      })
  }

  return findings
}

export function main(): void {
  const repoRoot = process.cwd()
  // admin 视图是菜单对账的另一半真源：目录不在 ⇒ 该判据会静默跳过，所以拒绝当绿灯
  if (!existsSync(join(repoRoot, ADMIN_VIEWS_DIR)))
    throw new PreconditionError(
      `${ADMIN_VIEWS_DIR} 不存在 —— 菜单 ↔ 视图对账（component ∈ glob / name ↔ defineOptions）` +
        '无法执行；这不是「没有问题」，先确认 admin 源码树完整',
    )

  const files = readdirSync(join(repoRoot, 'apps/server/db/seed')).filter((f) =>
    f.endsWith('.json'),
  )
  out(
    `初始化数据检查：${files.length} 个表文件（必需 ${REQUIRED_COLLECTIONS.length} + junction ${REQUIRED_JUNCTION_COLLECTIONS.length} / 禁入 ${FORBIDDEN_COLLECTIONS.length}）`,
  )

  const findings = collectFindings(repoRoot)
  if (findings.length === 0) {
    line(
      'ok',
      '数据集形态正确：必需表齐全、无凭据形状、无 Extended JSON 残留、体积在预算内、引用完整、裁剪已生效、菜单 type/ternal ∈ contract 枚举、菜单权限 ⊆ contract 全集、受管字典值集 ⇔ contract 全等（label 双语齐全、无重复值）、菜单 component ∈ admin 视图集合且 name 与 defineOptions 一致',
    )
    // best effort：只在「seed 输入面真的变了」时提醒一句（口径见文件头）。
    // 拿不到 diff、git 不在、路径形态变了 —— 一律安静跳过，**绝不判红**。
    const changed = changedPathsBestEffort(REPO_ROOT)
    const touched = changed === null ? [] : seedInputsTouched(changed)
    if (touched.length > 0) {
      line(
        'warning',
        `seed 的输入面变了（${touched.join(', ')}）：本门禁只查形态；` +
          '「与 db:export:pg 往返一致」需要真实库，请手动跑一次 pnpm walnut db:seed:verify（它不进 prepush / CI）',
      )
    }
    return
  }

  for (const f of findings) lineErr('violation', `${f.file}\n    ${f.detail}`)
  err(
    `\n共 ${findings.length} 处。这份数据会**随仓库发布并直接灌进库**，所以它的形态就是运行期行为。`,
  )
  throw new ViolationError(`初始化数据有 ${findings.length} 处问题（明细见上）`)
}
