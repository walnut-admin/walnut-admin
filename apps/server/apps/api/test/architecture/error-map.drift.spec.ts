import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import * as serverExceptions from '@walnut-server/exceptions'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { stripComments } from './text-utils'

/**
 * 错误演练 ErrorMap 全覆盖守卫（C4 / C0 review 挂账转正）。
 *
 * `libs/app-domain/src/error/error.controller.ts` 的 `GET /app/error/:code` 是**全站唯一**
 * 能按码点播错误的入口：它用一张 `ErrorMap` 把响应码映射到异常类，未命中的 key 会
 * `new undefined()` → 50000，把「这个码长什么样」的演练结果变成另一个错。
 *
 * 现实缺口：`NOT_FOUND_ROUTE_NOT_FOUND (40402)` 的异常类（`WalnutAdminExceptionRouteNotFound`）
 * 一直存在，但 ErrorMap 没登记 —— 演练 40402 得到 50000。ErrorMap 是 `Partial<Record<…>>`，
 * TS 不会报缺项；`error.api-spec.ts` 的码表是手抄清单，也会漏（C0 新增的 9 码当时就漏了）。
 *
 * 本守卫的判据：**响应码 enum（除 20000 SUCCESS）的键集 == ErrorMap 的键集**。
 * 双向都要：少一个 = 演练 50000；多一个 = 映射到 enum 之外的码（类型上也不该存在）。
 * 且每个映射都要**机械实例化**核验 `new 类().getResponse().errCode === 映射键`（C4 review
 * P3-4）—— 只比键集的话，「40100 挂到 Forbidden（40300）」这种错位全绿。
 *
 * 实现口径与其余 drift spec 一致：纯 fs + 正则解析**源码文本**（不 import controller ——
 * 它会拉起 guards / pipes / contract 的整张图），enum 从 contract 运行期导入（值集真源）。
 */

export const ERROR_CONTROLLER_FILE = resolve(
  process.cwd(),
  'libs/app-domain/src/error/error.controller.ts',
)

/** ErrorMap 的一条映射：响应码 → 异常类名 */
export interface IErrorMapEntry {
  code: number
  className: string
}

/** 从 ErrorMap 源码里提取码 → 类映射（只认 `40000: WalnutAdminExceptionXxx` 形态） */
export function parseErrorMapEntries(source: string): IErrorMapEntry[] {
  const stripped = stripComments(source)
  const entries = [...stripped.matchAll(/\b(\d{5})\s*:\s*(WalnutAdminException\w+)/g)].map(
    (match) => ({ code: Number(match[1]), className: match[2]! }),
  )

  // 按码去重（保留首个），与 parseErrorMapCodes 的口径一致
  const seen = new Set<number>()
  return entries
    .filter((entry) => {
      if (seen.has(entry.code)) return false
      seen.add(entry.code)
      return true
    })
    .sort((left, right) => left.code - right.code)
}

/** 从 ErrorMap 源码里提取码键（只认 `40000: WalnutAdminExceptionXxx` 形态） */
export function parseErrorMapCodes(source: string): number[] {
  return parseErrorMapEntries(source).map((entry) => entry.code)
}

/**
 * 差集判定（纯函数；篡改自测与真实断言共用同一实现）。
 * 返回人类可读的问题清单，空数组 = 全覆盖。
 */
export function collectErrorMapProblems(source: string, enumCodes: readonly number[]): string[] {
  const mapped = parseErrorMapCodes(source)
  const mappedSet = new Set(mapped)
  const expected = new Set(enumCodes)
  const problems: string[] = []

  for (const code of [...expected].sort((left, right) => left - right)) {
    if (!mappedSet.has(code))
      problems.push(
        `ErrorMap 缺少响应码 ${code} 的异常类映射（演练该码会 new undefined() → 50000）`,
      )
  }

  for (const code of mapped) {
    if (!expected.has(code))
      problems.push(
        `ErrorMap 含 enum 之外的响应码 ${code}（contract 没有这个码，演练参数会被 pipe 拒绝）`,
      )
  }

  return problems
}

/** 响应码 enum 去掉 20000 SUCCESS（成功码没有对应异常） */
const ENUM_ERROR_CODES: readonly number[] = Object.values(WalnutAdminConstAppResponseCode).filter(
  (code) => typeof code === 'number' && code !== 20000,
)

/**
 * 映射类与码键的**机械对齐**（C4 review P3-4）：`new 类().getResponse().errCode` 必须
 * 等于 ErrorMap 的键。只查键覆盖的话，`40100: WalnutAdminExceptionForbidden` 这种「键对、
 * 类错位」会全绿 —— 演练 40100 实际吐出 40300，前端按 40100 的分支永远走不到。
 *
 * 类从 `@walnut-server/exceptions` 运行期注册表取（index 已 re-export 全部子模块）；找不到
 * 类 / 构造失败一律报错，不静默跳过。类实例化在测试里约 1.5s，可接受。
 */
export function collectErrorMapClassProblems(
  entries: readonly IErrorMapEntry[],
  registry: Readonly<Record<string, unknown>> = serverExceptions,
): string[] {
  const problems: string[] = []

  for (const { code, className } of entries) {
    const ExceptionClass = registry[className]
    if (typeof ExceptionClass !== 'function') {
      problems.push(
        `ErrorMap 的 ${code} 映射到 ${className}，但 @walnut-server/exceptions 没有导出这个类` +
          '（演练会 new undefined() → 50000）',
      )
      continue
    }

    let errCode: unknown
    try {
      const instance = new (ExceptionClass as new () => {
        getResponse: () => unknown
      })()
      errCode = (instance.getResponse() as { errCode?: unknown } | null)?.errCode
    } catch (error) {
      problems.push(
        `ErrorMap 的 ${code} 映射到 ${className}，实例化失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      continue
    }

    if (errCode !== code)
      problems.push(
        `ErrorMap 把 ${code} 映射到 ${className}，但该异常的 errCode 是 ${String(errCode)}` +
          ' —— 演练响应会变成另一个码（前端按映射键的分支永远走不到）',
      )
  }

  return problems
}

describe('错误演练 ErrorMap 全覆盖（响应码 enum 除 20000 == ErrorMap 键集）', () => {
  const source = readFileSync(ERROR_CONTROLLER_FILE, 'utf8')

  it('基础面非空（enum / ErrorMap 任一解析为空时必须报警，而不是静默通过）', () => {
    expect(ENUM_ERROR_CODES.length, '响应码 enum 的错误码数').toBeGreaterThan(10)
    expect(parseErrorMapCodes(source).length, 'ErrorMap 解析到的码数').toBeGreaterThan(10)
  })

  it('响应码 enum 与 ErrorMap 逐码全等（含 40402）', () => {
    expect(
      collectErrorMapProblems(source, ENUM_ERROR_CODES),
      'ErrorMap 与 contract 响应码 enum 漂移：补映射（或删 enum 之外的键），' +
        '并同步 error.api-spec.ts 的 ERROR_MAP_CODES 清单',
    ).toEqual([])

    expect(parseErrorMapCodes(source)).toContain(
      WalnutAdminConstAppResponseCode.NOT_FOUND_ROUTE_NOT_FOUND,
    )
  })

  it('每个映射类的 errCode 都与映射键一致（防「键对、类错位」）', () => {
    const entries = parseErrorMapEntries(source)
    expect(entries.length, 'ErrorMap 解析到的码 → 类映射数').toBeGreaterThan(10)

    expect(
      collectErrorMapClassProblems(entries),
      'ErrorMap 映射类与响应码错位：把映射键换成该异常类真实的 errCode（或反向修正映射）',
    ).toEqual([])

    // 显式钉住历史错位点：40402 必须真的映射到 RouteNotFound 类
    expect(entries.find((entry) => entry.code === 40402)?.className).toBe(
      'WalnutAdminExceptionRouteNotFound',
    )
  })

  it('篡改自测：把某个映射类换成 errCode 不同的异常类后必须报红', () => {
    const tampered = source.replace(
      /(\n\s*40100:\s*)WalnutAdminExceptionUnauthorized,/,
      '$1WalnutAdminExceptionForbidden,',
    )
    expect(tampered, '篡改锚点没命中（40100 映射被重排了？同步本自测）').not.toBe(source)

    const problems = collectErrorMapClassProblems(parseErrorMapEntries(tampered))
    expect(
      problems.some((problem) => problem.includes('40100') && problem.includes('40300')),
      `把 40100 换成 Forbidden 后必须报「errCode 是 40300」，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('篡改自测：删掉 40402 的映射后必须报红（证明守卫不是空转）', () => {
    const tampered = source.replace(/\s*40402:\s*WalnutAdminExceptionRouteNotFound,/, '')
    expect(tampered, '篡改锚点没命中（40402 映射被重排了？同步本自测）').not.toBe(source)

    const problems = collectErrorMapProblems(tampered, ENUM_ERROR_CODES)
    expect(
      problems.some((problem) => problem.includes('缺少响应码 40402')),
      `删掉 40402 映射后必须报缺，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('篡改自测：映射到 enum 之外的码也必须报红', () => {
    const tampered = source.replace(
      /(\n\s*50500: WalnutAdminExceptionHttpVersionNotSupported,)/,
      '$1\n      50999: WalnutAdminExceptionInternalServerError,',
    )
    expect(tampered, '篡改锚点没命中（50500 映射被重排了？同步本自测）').not.toBe(source)

    const problems = collectErrorMapProblems(tampered, ENUM_ERROR_CODES)
    expect(
      problems.some((problem) => problem.includes('enum 之外的响应码 50999')),
      `插入 50999 后必须报多，实际：${problems.join(' | ')}`,
    ).toBe(true)
  })

  it('源码路径同源（防止测试跑在别的 cwd / 旧产物上）', () => {
    expect(relative(process.cwd(), ERROR_CONTROLLER_FILE).split('\\').join('/')).toBe(
      'libs/app-domain/src/error/error.controller.ts',
    )
  })
})
