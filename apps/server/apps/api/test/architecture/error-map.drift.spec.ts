import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { stripComments } from './route-scan'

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
 *
 * 实现口径与其余 drift spec 一致：纯 fs + 正则解析**源码文本**（不 import controller ——
 * 它会拉起 guards / pipes / contract 的整张图），enum 从 contract 运行期导入（值集真源）。
 */

export const ERROR_CONTROLLER_FILE = resolve(
  process.cwd(),
  'libs/app-domain/src/error/error.controller.ts',
)

/** 从 ErrorMap 源码里提取码键（只认 `40000: WalnutAdminExceptionXxx` 形态） */
export function parseErrorMapCodes(source: string): number[] {
  const stripped = stripComments(source)
  const codes = [...stripped.matchAll(/\b(\d{5})\s*:\s*WalnutAdminException\w+/g)].map((match) =>
    Number(match[1]),
  )

  return [...new Set(codes)].sort((left, right) => left - right)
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
