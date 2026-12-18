import type { DataPlaneOptions, Direction } from './types.ts'
/** `db-data-plane` CLI 参数解析（纯函数，便于单测）。 */
import { PreconditionError } from '../../lib/errors.ts'

export const DIRECTIONS: readonly Direction[] = [
  'demo-to-prod',
  'prod-to-demo',
  'schema-diff',
  'schema-snapshot',
  'restore',
  'check-bundle',
  'check-migrations',
]

export interface ParsedDataPlaneArgs {
  help: boolean
  options: DataPlaneOptions
}

export interface HelpFlag {
  help?: boolean
}

export function usageText(): string {
  return [
    '用法：pnpm walnut db:data-plane --direction <dir> [选项]',
    '      pnpm walnut db:data-plane:<dir> [选项]   （等价于 --direction <dir>）',
    '',
    '方向（--direction）：',
    '  demo-to-prod      Demo/仓内 bundle → Prod：参考/演示数据；可加性 schema（缺表/列/索引）',
    '  prod-to-demo      Prod 真实用户/设备/日志 → Demo（默认 keep 保留真实业务值；凭据/密钥/会话/环境私有表永不跨环境）',
    '  schema-diff       比较源=期望 schema 与目标=实际 schema；只读；破坏性不兼容变更时 exit 1',
    '  schema-snapshot   抓取源库 schema 快照（JSON，供 bundle 新表建表）',
    '  restore           按 backup.json 逆操作恢复（默认 dry-run；--apply 才写）',
    '  check-bundle      离线校验 bundle/manifest（sha256/行数/列集/PK/自然键/允许面）',
    '  check-migrations  migration 边界门禁（历史冻结 + 新文件日期命名 + 禁止新数据 migration）',
    '',
    '连接（各选一种；target 无默认，必须显式）：',
    '  --source-env <profile> | --source-env-file <path> | --source-dsn <postgres://user:pass@host:port/db>',
    '  --target-env <profile> | --target-env-file <path> | --target-dsn <postgres://...>',
    '  --source-dir <dir>  可重复；bundle 目录（demo 默认 apps/server/db/demo）或 legacy seed 目录',
    '  --schema-file <path>  源 schema 快照（或 bundle 内 schema.json）—— 新表/缺列可加性建表用',
    '  --schema-out <path>   schema-snapshot 输出（默认 apps/server/db/demo/schema.json）',
    '',
    '写入与安全：',
    '  --apply            真正写入（默认 dry-run；只读方向不可用）',
    '  --strict           有冲突/跳过时退出 1（且不写入）',
    '  --only a,b         只处理指定表（bundle/运行态允许面内）',
    '  --since <ISO>      仅 prod-to-demo：三张事件表按时间增量（实体表仍全量保 FK 闭包）',
    '  --privacy keep|redact   prod-to-demo 默认 keep（Demo 本地保留真实业务值；不落 git、不反射回 Prod）；',
    '                          redact = 可选脱敏（引用保持假名 + 邮箱/手机/IP/姓名/自由文本掩码）',
    '  --allow-raw-pii    （已废弃：keep 已是默认，无需此开关；仅兼容旧脚本，无效果）',
    '  --force            restore 时允许覆盖运行后被修改的行/删除运行后新增行（慎用）',
    '  --allow-different-target  restore 时允许目标库名与备份记录不同',
    '  --allow-new-tables demo-to-prod：允许「目标库已存在但 catalog 未登记」的未分类表（默认跳过）；',
    '                     目标缺失的新表（非敏感名）默认即可加性建表+写默认数据（bundle 需 schema 来源）',
    '  --allow-schema-drift 抑制 migration 账本落后提示（不改变实际行为；仍会 fail-closed 于不兼容列）',
    '  --batch-size <n>   每批行数（默认 200；并自动受 PG 参数上限约束）',
    '  --out-dir <dir>    报告/计划/备份/审计输出目录（默认 apps/server/.tmp/db-data-plane/<runId>）',
    '  --backup <dir|backup.json>  restore 的备份来源（run 目录或 backup.json）',
    '  --migrations-dir <dir>      check-migrations 目录（默认 apps/server/apps/api/migrations）',
    '  --help             打印本帮助',
    '',
    '环境变量：DB_DATA_PLANE_PSEUDONYM_KEY  Prod→Demo strict 的 HMAC 假名密钥（生产请设置；不落报告/日志）',
  ].join('\n')
}

export function parseDataPlaneArgs(argv: readonly string[]): ParsedDataPlaneArgs {
  const options: DataPlaneOptions = {
    direction: 'demo-to-prod',
    sourceDirs: [],
    apply: false,
    privacy: 'keep',
    allowRawPii: false,
    allowSchemaDrift: false,
    allowNewTables: false,
    strict: false,
    batchSize: 200,
    force: false,
    allowDifferentTarget: false,
    since: undefined,
    verbose: false,
  }
  let help = false
  let directionGiven = false
  let applyGiven = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    const next = (): string => {
      const value = argv[++index]
      if (value === undefined) throw new PreconditionError(`${arg} 后面缺参数值`)
      return value
    }
    switch (arg) {
      case '--help':
      case '-h':
        help = true
        break
      case '--direction': {
        const value = next()
        if (!DIRECTIONS.includes(value as Direction))
          throw new PreconditionError(
            `未知 --direction：${value}（支持 ${DIRECTIONS.join(' / ')}）`,
          )
        options.direction = value as Direction
        directionGiven = true
        break
      }
      case '--source-dir':
        options.sourceDirs.push(next())
        break
      case '--source-env':
        options.sourceEnv = next()
        break
      case '--source-env-file':
        options.sourceEnvFile = next()
        break
      case '--source-dsn':
        options.sourceDsn = next()
        break
      case '--target-env':
        options.targetEnv = next()
        break
      case '--target-env-file':
        options.targetEnvFile = next()
        break
      case '--target-dsn':
        options.targetDsn = next()
        break
      case '--schema-file':
        options.schemaFile = next()
        break
      case '--schema-out':
        options.schemaOut = next()
        break
      case '--migrations-dir':
        options.migrationsDir = next()
        break
      case '--apply':
        options.apply = true
        applyGiven = true
        break
      case '--strict':
        options.strict = true
        break
      case '--only':
        options.only = next()
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
        if (options.only.length === 0) throw new PreconditionError('--only 不能为空')
        break
      case '--since': {
        const value = next()
        if (Number.isNaN(new Date(value).getTime()))
          throw new PreconditionError(`--since 不是合法 ISO 时间：${value}`)
        options.since = value
        break
      }
      case '--privacy': {
        const value = next()
        // 兼容旧枚举：strict→redact、none→keep（2026-12-18 用户拍板后 keep 为默认）
        if (value === 'keep' || value === 'none') options.privacy = 'keep'
        else if (value === 'redact' || value === 'strict') options.privacy = 'redact'
        else throw new PreconditionError(`--privacy 只能是 keep 或 redact（收到 ${value}）`)
        break
      }
      case '--allow-raw-pii':
        options.allowRawPii = true
        break
      case '--allow-schema-drift':
        options.allowSchemaDrift = true
        break
      case '--allow-new-tables':
        options.allowNewTables = true
        break
      case '--force':
        options.force = true
        break
      case '--allow-different-target':
        options.allowDifferentTarget = true
        break
      case '--batch-size': {
        const value = Number.parseInt(next(), 10)
        if (!Number.isInteger(value) || value < 1 || value > 10000)
          throw new PreconditionError('--batch-size 必须是 1..10000 的整数')
        options.batchSize = value
        break
      }
      case '--out-dir':
        options.outDir = next()
        break
      case '--backup':
        options.backup = next()
        break
      case '--verbose':
        options.verbose = true
        break
      default:
        throw new PreconditionError(
          `未知参数 ${arg}${arg.startsWith('-') ? '' : `（位置参数请写在命令后；或检查是否漏了 --direction）`}\n${usageText()}`,
        )
    }
  }
  if (help) return { help: true, options }
  if (!directionGiven) throw new PreconditionError(`缺少 --direction\n${usageText()}`)
  if (
    applyGiven &&
    ['schema-diff', 'schema-snapshot', 'check-bundle', 'check-migrations'].includes(
      options.direction,
    )
  )
    throw new PreconditionError(`--apply 对只读方向 ${options.direction} 无意义（拒绝执行）`)
  if (options.only !== undefined && options.direction === 'restore')
    throw new PreconditionError('--only 不适用于 restore')
  return { help: false, options }
}
