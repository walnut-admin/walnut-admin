import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  applyScaffold,
  assertLibName,
  DRIFT_SPEC,
  insertLayerList,
  insertLayerLiteral,
  insertMatrixRow,
  insertTsconfigPaths,
  planScaffold,
  renderBarrel,
  SERVER_ESLINT,
  SERVER_TSCONFIG,
} from '../lib-registration.ts'
/** 真实注册面清单（与 planScaffold 内部读的是同一批文件） */
const REGISTRATION_FILES = [SERVER_TSCONFIG, SERVER_ESLINT, DRIFT_SPEC]
const lineCount = (text: string): number => text.split('\n').length

describe('lib 名形态', () => {
  it('接受小写 kebab，拒绝其它写法', () => {
    for (const good of ['scope-resolver', 'cache', 'a1-b2'])
      expect(() => assertLibName(good), `${good} 应该被接受`).not.toThrow()
    for (const bad of ['Scope', 'scope resolver', 'scope_resolver', '-scope', 'scope-', ''])
      expect(() => assertLibName(bad), `${bad} 应该被拒绝`).toThrow()
  })
})

describe('文本变换（每个都必须幂等）', () => {
  it('① tsconfig paths：两个键 + 保持 JSON 合法', () => {
    const fixture = [
      '{',
      '  "paths": {',
      '      "@walnut-server/token": [',
      '        "./libs/token/src"',
      '      ],',
      '      "@walnut-server/token/*": [',
      '        "./libs/token/src/*"',
      '      ]',
      '  }',
      '}',
      '',
    ].join('\n')
    const once = insertTsconfigPaths(fixture, 'probe')
    expect(lineCount(once) - lineCount(fixture)).toBe(6)
    expect(JSON.parse(once).paths['@walnut-server/probe']).toEqual(['./libs/probe/src'])
    expect(JSON.parse(once).paths['@walnut-server/probe/*']).toEqual(['./libs/probe/src/*'])
    expect(insertTsconfigPaths(once, 'probe')).toBe(once)
  })

  it('② eslint 名单：仍在同一行（drift 守卫按单行正则读）', () => {
    const fixture = "const INFRA_LIBS = ['config', 'utils'] as const\n"
    const once = insertLayerList(fixture, 'INFRA_LIBS', 'probe')
    expect(once).toBe("const INFRA_LIBS = ['config', 'utils', 'probe'] as const\n")
    expect(lineCount(once)).toBe(lineCount(fixture))
    expect(insertLayerList(once, 'INFRA_LIBS', 'probe')).toBe(once)
  })

  it('②b 单成员层的 layer(...) 字面量数组', () => {
    const fixture = "layer('guards', ['guards'], ['app-domain'], 'guards 装配层')\n"
    const once = insertLayerLiteral(fixture, 'guards', 'probe')
    expect(once).toBe("layer('guards', ['guards', 'probe'], ['app-domain'], 'guards 装配层')\n")
    expect(insertLayerLiteral(once, 'guards', 'probe')).toBe(once)
  })

  it('③ drift spec 的 LAYER_MATRIX 行仍是单行、且可被解析', () => {
    const fixture = "  { name: 'tech-base', libs: ['als', 'ip'] },\n"
    const once = insertMatrixRow(fixture, 'tech-base', 'probe')
    expect(once).toBe("  { name: 'tech-base', libs: ['als', 'ip', 'probe'] },\n")
    expect(insertMatrixRow(once, 'tech-base', 'probe')).toBe(once)
  })
})

describe('planScaffold 在真实文件上：幂等 + 增量可解释', () => {
  const worker = (): { root: string; cleanup: () => void } => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'walnut-scaffold-'))
    for (const relative of REGISTRATION_FILES) {
      const target = path.join(root, relative)
      mkdirSync(path.dirname(target), { recursive: true })
      copyFileSync(path.join(REPO_ROOT, relative), target)
    }
    return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
  }

  it('第一次 3 个注册面全改（净增 6 行）+ 1 个新 barrel，第二次零改动', () => {
    const { root, cleanup } = worker()
    try {
      const first = planScaffold(root, 'probe-lib', 'tech-base')
      const pending = first.filter((file) => file.before !== file.after)
      // 3 个既有注册面 + 1 个新文件（src/index.ts）
      expect(pending.map((file) => file.path)).toHaveLength(4)
      const changed = applyScaffold(root, first)
      expect(changed).toHaveLength(4)
      const netLines = first
        .filter((file) => file.before !== null)
        .reduce((sum, file) => sum + lineCount(file.after) - lineCount(file.before as string), 0)
      // 6（paths）+ 0（eslint 名单 / drift 矩阵都是改同一行 ⇒ 净增 0）
      expect(netLines).toBe(6)
      const second = planScaffold(root, 'probe-lib', 'tech-base')
      expect(second.filter((file) => file.before !== file.after)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it('新 barrel 是可编译的占位（export {} + 指向守卫的注释）', () => {
    const barrel = renderBarrel('probe-lib')
    expect(barrel).toContain('probe-lib')
    expect(barrel).toContain('export {}')
    expect(barrel).toContain('lib-registration.drift.spec.ts')
  })
})
