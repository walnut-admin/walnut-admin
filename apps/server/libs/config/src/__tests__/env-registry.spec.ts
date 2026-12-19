import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  ENV_ENTRY_BY_NAME,
  ENV_REGISTRY,
  PROCESS_DTS_ENV_NAMES,
  RETIRED_ENV_NAMES,
  RETIRED_ENV_REGISTRY,
  TEMPLATE_PRODUCTION_ENV_NAMES,
  TEMPLATE_REQUIRED_ENV_NAMES,
  VALIDATED_ENV_NAMES,
} from '../env-registry'

/**
 * env registry 门禁：registry 完整性 + validation / process.d.ts 双向零漂移 + 模板对账 +
 * 生产源码 process.env.X 字面量读取登记。模板只强制必填键；可选键缺口由计划文档登记。
 * // LINK: apps/docs/src/zh-CN/content/plans/backend-env-config-governance-plan.md
 */

const SERVER_ROOT = process.cwd()
const VALIDATION_FILE = 'libs/config/src/validation.ts'
const PROCESS_ENV_FILE = 'libs/types/src/process.d.ts'
const TEMPLATE_FILES = ['.env.development', '.env.stage', '.env.production'] as const

function parseSource(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(resolve(SERVER_ROOT, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

function collectValidationKeys(): string[] {
  const keys: string[] = []

  walk(parseSource(VALIDATION_FILE), (node) => {
    if (!ts.isClassDeclaration(node) || node.name?.text !== 'EnvironmentVariables') return

    for (const member of node.members) {
      if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)) {
        keys.push(member.name.text)
      }
    }
  })

  return keys
}

function collectProcessEnvKeys(): string[] {
  const keys: string[] = []

  walk(parseSource(PROCESS_ENV_FILE), (node) => {
    if (!ts.isInterfaceDeclaration(node) || node.name.text !== 'ProcessEnv') return

    for (const member of node.members) {
      if (ts.isPropertySignature(member) && ts.isIdentifier(member.name)) {
        keys.push(member.name.text)
      }
    }
  })

  return keys
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort()
}

function diffLines(keys: string[]): string {
  return keys.length === 0 ? '  (无)' : keys.map((key) => `  - ${key}`).join('\n')
}

interface ITemplateParse {
  keys: string[]
  duplicates: string[]
}

function parseTemplate(file: string): ITemplateParse {
  const content = readFileSync(resolve(SERVER_ROOT, 'env-encrypted', file), 'utf8')
  const keys = [...content.matchAll(/^(\w+)=/gm)]
    .map((match) => match[1]!)
    // dotenvx 自身的公钥声明（DOTENV_PUBLIC_KEY_<ENV>）不是应用 env
    .filter((key) => !key.startsWith('DOTENV_'))
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return { keys, duplicates: sorted(duplicates) }
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function walkProductionSource(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-stage', '__tests__', 'test'].includes(entry.name)) continue

    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkProductionSource(abs, out)
      continue
    }

    if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(abs)
    }
  }
  return out
}

const PRODUCTION_ROOTS = ['libs', 'apps/api/src', 'apps/worker/src', 'apps/cli/src'] as const

describe('env registry 元数据完整性', () => {
  it('名字唯一、非空，且没有重复键', () => {
    const names = ENV_REGISTRY.map((entry) => entry.name)
    const duplicates = sorted(names.filter((name, index) => names.indexOf(name) !== index))

    expect(duplicates, `registry 重复键:\n${diffLines(duplicates)}`).toEqual([])
    expect(names.length).toBeGreaterThan(0)
  })

  it('每条记录都有 owner / consumers / description / policyFamily 形状', () => {
    for (const entry of ENV_REGISTRY) {
      expect(entry.owner.length, `${entry.name} owner`).toBeGreaterThan(0)
      expect(entry.consumers.length, `${entry.name} consumers`).toBeGreaterThan(0)
      expect(entry.description.length, `${entry.name} description`).toBeGreaterThan(0)
      if (entry.classification === 'policy-center') {
        expect(entry.policyFamily, `${entry.name} policyFamily`).toBeDefined()
      }
    }
  })

  it('secret 条目不得带 default；非 secret 允许无 default', () => {
    for (const entry of ENV_REGISTRY) {
      if (entry.secret) {
        expect(entry.default, `${entry.name} 是密钥，不得登记 default`).toBeUndefined()
      }
    }
  })

  it('已移除登记表无重复、日期合法，且不再出现在当前 registry', () => {
    const retiredNames = RETIRED_ENV_REGISTRY.map((entry) => entry.name)
    expect(sorted(retiredNames).length).toBe(new Set(retiredNames).size)

    for (const entry of RETIRED_ENV_REGISTRY) {
      expect(entry.name, 'retired name').not.toContain('undefined')
      expect(entry.replacement.length, `${entry.name} replacement`).toBeGreaterThan(0)
      expect(entry.reason.length, `${entry.name} reason`).toBeGreaterThan(0)
      expect(entry.removedAt, `${entry.name} removedAt`).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(ENV_ENTRY_BY_NAME.has(entry.name), `${entry.name} 同时出现在当前与 retired 表`).toBe(
        false,
      )
    }
  })
})

describe('registry ↔ validation.ts ↔ process.d.ts（双向零漂移）', () => {
  const validationKeys = collectValidationKeys()
  const processKeys = collectProcessEnvKeys()

  it('validation 键集 == registry inValidation 键集（增删 env 必须同步 registry）', () => {
    expect(
      sorted(validationKeys),
      'registry 与 validation 不一致（新增/删除环境变量后请同步 env-registry.ts）',
    ).toEqual(sorted(VALIDATED_ENV_NAMES))
  })

  it('process.d.ts 键集 == registry inProcessDts 键集（类型声明必须同步）', () => {
    expect(
      sorted(processKeys),
      'registry 与 process.d.ts 不一致（新增/删除环境变量后请同步 env-registry.ts）',
    ).toEqual(sorted(PROCESS_DTS_ENV_NAMES))
  })

  it('validation 的每个键都进 process.d.ts；NODE_ENV 是唯一 process-only', () => {
    const processSet = new Set(processKeys)
    expect(sorted(validationKeys.filter((key) => !processSet.has(key)))).toEqual([])
    const registryProcessOnly = ENV_REGISTRY.filter(
      (entry) => entry.inProcessDts && !entry.inValidation,
    ).map((entry) => entry.name)
    expect(sorted(registryProcessOnly)).toEqual(['NODE_ENV'])
  })
})

describe('registry ↔ env-encrypted/.env.* 模板对账', () => {
  const parsed = Object.fromEntries(
    TEMPLATE_FILES.map((file) => [file, parseTemplate(file)] as const),
  ) as Record<(typeof TEMPLATE_FILES)[number], ITemplateParse>

  it('每份模板无重复键', () => {
    for (const file of TEMPLATE_FILES) {
      expect(parsed[file].duplicates, `${file} 重复键`).toEqual([])
    }
  })

  it('模板不出现未知键 / 已移除键 / 内部或测试键', () => {
    for (const file of TEMPLATE_FILES) {
      const offenders = parsed[file].keys.filter((key) => {
        if (RETIRED_ENV_NAMES.has(key)) return true
        const entry = ENV_ENTRY_BY_NAME.get(key)
        return entry === undefined || entry.lifecycle !== 'validated' || entry.template === 'none'
      })
      expect(
        sorted(offenders),
        `${file} 含未登记 / 已移除 / 不应进模板的键:\n${diffLines(sorted(offenders))}`,
      ).toEqual([])
    }
  })

  it('必填部署键（template=required）三份模板全部存在', () => {
    for (const file of TEMPLATE_FILES) {
      const present = new Set(parsed[file].keys)
      const missing = TEMPLATE_REQUIRED_ENV_NAMES.filter((key) => !present.has(key))
      expect(sorted(missing), `${file} 缺少必填部署键:\n${diffLines(sorted(missing))}`).toEqual([])
    }
  })

  it('生产专属键（template=production，如 AUTH_ADMISSION_MODE / AUTH_ADMISSION_COVERAGE_MANIFEST）出现在 production 模板', () => {
    const present = new Set(parsed['.env.production'].keys)
    const missing = TEMPLATE_PRODUCTION_ENV_NAMES.filter((key) => !present.has(key))
    expect(
      sorted(missing),
      `.env.production 缺少生产专属键:\n${diffLines(sorted(missing))}`,
    ).toEqual([])
    // AUTH-SEC-01：生产模板必须自带覆盖清单键（all 与 default-deny 都要求）。
    expect(present.has('AUTH_ADMISSION_COVERAGE_MANIFEST')).toBe(true)
  })

  it('生产模板不启用 AUTH_ALLOW_OBSERVE_IN_PROD（临时豁免只允许手动回滚路径，不得成为模板默认）', () => {
    expect(parsed['.env.production'].keys).not.toContain('AUTH_ALLOW_OBSERVE_IN_PROD')
  })

  it('可选 env 可以缺省模板（由计划文档登记），且不存在「必填键被标成可选」的漏网', () => {
    const templateKeys = new Set(Object.values(parsed).flatMap((entry) => entry.keys))
    const missingOptional = ENV_REGISTRY.filter(
      (entry) =>
        entry.lifecycle === 'validated' &&
        entry.template === 'optional' &&
        !templateKeys.has(entry.name),
    )
    for (const entry of missingOptional) {
      expect(entry.required, `${entry.name} 必填但模板缺失且标成 optional`).toBe(false)
    }
  })
})

describe('生产源码直接的 process.env.X 读取必须已登记', () => {
  it('所有启动 / 运行时 env 字面量读取都在 registry 中（不得读 retired / 未登记键）', () => {
    const missing = new Set<string>()
    for (const root of PRODUCTION_ROOTS) {
      for (const abs of walkProductionSource(resolve(SERVER_ROOT, root))) {
        const code = stripComments(readFileSync(abs, 'utf8'))
        const matches = [
          ...code.matchAll(/\bprocess\.env\.(\w+)/g),
          ...code.matchAll(/\bprocess\.env\[['"](\w+)['"]\]/g),
        ]
        for (const match of matches) {
          const key = match[1]!
          if (RETIRED_ENV_NAMES.has(key) || !ENV_ENTRY_BY_NAME.has(key)) {
            missing.add(
              `${abs.slice(resolve(SERVER_ROOT).length + 1).replaceAll('\\', '/')}#${key}`,
            )
          }
        }
      }
    }
    expect(
      [...missing].sort(),
      `未在 env-registry 登记的 process.env 读取:\n${[...missing].sort().join('\n')}`,
    ).toEqual([])
  })

  it('registry 保留的必填/可选计数非空（防止解析失败伪装通过）', () => {
    expect(VALIDATED_ENV_NAMES.length).toBeGreaterThan(50)
    expect(TEMPLATE_REQUIRED_ENV_NAMES.length).toBeGreaterThan(40)
    expect(process.env.NODE_ENV).toBeDefined()
  })
})
