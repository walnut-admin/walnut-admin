import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * env 契约的双向 drift spec（2026-11 P6）。
 *
 * 同一批 env 键有两份**必然**存在的副本：
 * - `libs/config/src/validation.ts` 的 `EnvironmentVariables` —— 启动守卫的**行为真源**
 *   （装饰器决定「能不能启动」）；
 * - `libs/types/src/process.d.ts` 的 `ProcessEnv` —— `process.env.X` 的**类型真源**
 *   （缺声明 = 读了值但类型上看不见 / 写错名字不报错）。
 *
 * 复制是必然的（schema 要被 class-validator 反射、d.ts 要被 tsc 全局合并），**漂移不是**：
 * 探测实证过一次双向漂移 —— 6 个新键（CORS / trust proxy / RLS 运行时角色 / admin UI）
 * 只进了 schema 没进 d.ts，7 个 SMS 死键只留在 d.ts。这条 spec 读两份源码（不 import 应用
 * 代码、不需要 DB / Redis），把键集双向对账并打印可直接照抄的差集。
 *
 * ## 唯一的例外：NODE_ENV
 * 它由进程侧注入（`cross-env NODE_ENV=...` / 部署环境），校验走
 * `validateConfig` 里的 `assertWalnutPgAppBootstrapPassword` + `IWalnutAdminConstAppEnv`
 * 类型约束，不属于 `EnvironmentVariables` 的字段 —— 只在 ProcessEnv 侧声明是刻意的。
 * 除它以外的任何单边键都算漂移。
 */

const SERVER_ROOT = process.cwd()

const PROCESS_ENV_FILE = 'libs/types/src/process.d.ts'
const VALIDATION_FILE = 'libs/config/src/validation.ts'

/** 只在 ProcessEnv 声明、刻意不进 validation schema 的键（见文件头注释） */
const PROCESS_ENV_ONLY = new Set(['NODE_ENV'])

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

/** `ProcessEnv` 的属性签名键集（声明合并前的单处声明） */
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

interface ValidationProperty {
  name: string
  decorators: number
}

/** `EnvironmentVariables` 的字段（PropertyDeclaration）与各自装饰器数 */
function collectValidationProperties(): ValidationProperty[] {
  const properties: ValidationProperty[] = []

  walk(parseSource(VALIDATION_FILE), (node) => {
    if (!ts.isClassDeclaration(node) || node.name?.text !== 'EnvironmentVariables') return

    for (const member of node.members) {
      if (ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name)) {
        properties.push({
          name: member.name.text,
          decorators: ts.canHaveDecorators(member) ? (ts.getDecorators(member)?.length ?? 0) : 0,
        })
      }
    }
  })

  return properties
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort()
}

/** 差集的可读形态：每行一个键，直接照抄就能补齐 */
function diffLines(keys: string[]): string {
  return keys.length === 0 ? '  (无)' : keys.map((key) => `  - ${key}`).join('\n')
}

describe('env 键集：process.d.ts ↔ validation.ts 双向无差集（P6）', () => {
  const processEnvKeys = collectProcessEnvKeys()
  const validationProperties = collectValidationProperties()
  const validationKeys = validationProperties.map((property) => property.name)

  it('两侧源码都能解析出键集（解析失败会以空集伪装成通过，这里先钉住非空）', () => {
    expect(processEnvKeys.length).toBeGreaterThan(0)
    expect(validationKeys.length).toBeGreaterThan(0)

    // 同一 interface 内重复声明在 TS 里合法（合并），但键集对账会因此失真
    const duplicatedInProcessEnv = sorted(
      processEnvKeys.filter((key, index) => processEnvKeys.indexOf(key) !== index),
    )
    expect(
      duplicatedInProcessEnv,
      `ProcessEnv 里有重复声明：\n${diffLines(duplicatedInProcessEnv)}`,
    ).toEqual([])
  })

  it('validation 声明的每个键都在 process.d.ts 里（缺键 = 读 process.env 时类型看不见）', () => {
    const declared = new Set(processEnvKeys)
    const missingInProcessEnv = sorted(validationKeys.filter((key) => !declared.has(key)))

    expect(
      missingInProcessEnv,
      `process.d.ts 的 ProcessEnv 缺少这些键（validation.ts 已声明，需补进 ${PROCESS_ENV_FILE}）：\n${diffLines(missingInProcessEnv)}`,
    ).toEqual([])
  })

  it('process.d.ts 的每个键都在 validation 里（多键 = 死声明或漏了的启动校验）', () => {
    const declared = new Set(validationKeys)
    const missingInValidation = sorted(
      processEnvKeys.filter((key) => !PROCESS_ENV_ONLY.has(key) && !declared.has(key)),
    )

    expect(
      missingInValidation,
      `validation.ts 的 EnvironmentVariables 缺少这些键（只存在于 ${PROCESS_ENV_FILE}，是死声明或未加校验）：\n${diffLines(missingInValidation)}`,
    ).toEqual([])
  })

  it('validation.ts 的每个字段都挂了装饰器（裸字段 = 不参与校验的假声明）', () => {
    const undecorated = sorted(
      validationProperties.filter((property) => property.decorators === 0).map((p) => p.name),
    )

    expect(
      undecorated,
      `validation.ts 里这些字段没有装饰器（不会被 class-validator 校验）：\n${diffLines(undecorated)}`,
    ).toEqual([])
  })
})
