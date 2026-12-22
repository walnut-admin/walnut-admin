import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// 四层 `../` 回到 apps/server/：apps/api/test/architecture → test → api → apps → server。
import {
  ALIAS_LEAK_PATTERNS,
  checkContractResolve,
  checkEntrySyntax,
  checkStageArtifacts,
  checkStagePackageType,
  collectEntryAliasLeaks,
  RESOLVE_SPECIFIER,
  runStageChecks,
  STAGE_ENTRY,
} from '../../../../infra/scripts/verify-deploy-stage'

/*
 * `verify-deploy-stage.ts` 的逻辑单测（脚本本体在 infra/scripts/，cli 入口 main() 不在此测）。
 * 钉五条部署面断言的正反用例：
 * 1. stage 的 package.json type=module；
 * 2. workspace 包的 ESM dist 随包进 stage；
 * 3. stage 目录里 import.meta.resolve('@walnut/contract') 必须落到 dist/index.js
 * （部署面回归守卫：src/index.ts 必须被报出来）；
 * 4. 入口通过 node --check；5. 入口没有未改写的编译期别名。
 * 另外钉四态的两档：stage 缺失 = 前置未满足（2 的表达面）、探针不可执行 = 未验证（3 的表达面）。
 */

let root: string
let stageDir: string
let fixtureCount = 0

/** 相对 stageDir 写文件（自动建父目录）。 */
function writeStage(file: string, content: string): void {
  mkdirSync(join(stageDir, file, '..'), { recursive: true })
  writeFileSync(join(stageDir, file), content)
}

/** 改 contract 的 exports.import（第 3 条断言的正/反夹具）。 */
function writeContractManifest(importTarget: string): void {
  writeStage(
    'node_modules/@walnut/contract/package.json',
    JSON.stringify({
      name: '@walnut/contract',
      version: '0.0.0',
      type: 'module',
      exports: {
        '.': {
          types: './src/index.ts',
          import: importTarget,
          require: './dist/index.cjs',
          default: './dist/index.cjs',
        },
      },
    }),
  )
}

beforeEach(() => {
  fixtureCount += 1
  root = join(tmpdir(), `verify-deploy-stage-spec-${process.pid}-${fixtureCount}`)
  stageDir = join(root, 'stage')
  mkdirSync(stageDir, { recursive: true })

  // pnpm deploy 必须把 type: module 带进 stage（翻转后镜像里的 .js 才是 ESM）
  writeStage('package.json', JSON.stringify({ name: '@walnut/server', type: 'module' }))

  // workspace 包的 ESM dist（部署面必须看到 dist/*.js，不是 src/*.ts）
  writeContractManifest('./dist/index.js')
  writeStage('node_modules/@walnut/contract/dist/index.js', 'export const x = 1\n')
  writeStage('node_modules/@walnut/contract/dist/index.cjs', 'module.exports = { x: 1 }\n')
  writeStage('node_modules/@walnut/contract/src/index.ts', 'export const x = 1\n')
  writeStage(
    'node_modules/@walnut/utils/package.json',
    JSON.stringify({ name: '@walnut/utils', type: 'module' }),
  )
  writeStage('node_modules/@walnut/utils/dist/sign-raw.js', 'export const signRaw = 1\n')
  writeStage('node_modules/@walnut/utils/dist/sign-raw.cjs', 'module.exports = { signRaw: 1 }\n')
  writeStage('node_modules/@walnut/sign-sdk/dist/protocol.js', 'export const protocol = 1\n')
  writeStage('node_modules/@walnut/crypto-sdk/dist/p256/index.js', 'export const p256 = 1\n')

  // 镜像入口（ESM）
  writeStage(STAGE_ENTRY, "import { x } from './app.module.js'\nexport const main = x\n")
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('verify-deploy-stage', () => {
  it('全绿：五条断言都不报，读数里带 package type / dist / import.meta.resolve / node --check', () => {
    const result = runStageChecks(stageDir)

    expect(result.preconditions).toEqual([])
    expect(result.unverified).toEqual([])
    expect(result.problems).toEqual([])
    expect(result.evidence.join('\n')).toContain('package.json type=module')
    expect(result.evidence.join('\n')).toContain('workspace 包产物就位')
    expect(result.evidence.join('\n')).toContain(`${RESOLVE_SPECIFIER}') -> file://`)
    expect(result.evidence.join('\n')).toContain('/node_modules/@walnut/contract/dist/index.js')
    expect(result.evidence.join('\n')).toContain('node --check 通过')
  })

  it('stage 的 package.json 不是 type=module → 报（pnpm deploy 没把 type 带进镜像）', () => {
    writeStage('package.json', JSON.stringify({ name: '@walnut/server', type: 'commonjs' }))

    const result = checkStagePackageType(stageDir)
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toContain('type 必须是 "module"')
    expect(result.problems[0]).toContain('"commonjs"')
  })

  it('package.json 缺 type → 同样报；非法 JSON → 报非法 JSON（不是静默通过）', () => {
    writeStage('package.json', JSON.stringify({ name: '@walnut/server' }))
    expect(checkStagePackageType(stageDir).problems[0]).toContain('type 必须是 "module"')

    writeStage('package.json', '{ not json')
    expect(checkStagePackageType(stageDir).problems[0]).toContain('不是合法 JSON')
  })

  it('workspace 包的 ESM dist 缺失 → 逐条报缺哪个（P1 后只带源码 / 只带 CJS 都不行）', () => {
    expect(checkStageArtifacts(stageDir)).toEqual({
      problems: [],
      evidence: [expect.stringContaining('workspace 包产物就位')],
    })

    rmSync(join(stageDir, 'node_modules/@walnut/contract/dist/index.js'))
    expect(checkStageArtifacts(stageDir).problems).toEqual([
      '部署产物缺少 workspace 包产物：node_modules/@walnut/contract/dist/index.js（ESM dist 没随包进 stage）',
    ])

    rmSync(join(stageDir, 'node_modules/@walnut/utils/dist/sign-raw.js'))
    expect(checkStageArtifacts(stageDir).problems).toHaveLength(2)
  })

  it('第 3 条是全绿路径：在 stage 目录里解析到 dist/index.js（不是工作区链接）', () => {
    const result = checkContractResolve(stageDir)

    expect(result.problems).toEqual([])
    expect(result.unverified).toEqual([])
    expect(result.evidence[0]).toContain('/node_modules/@walnut/contract/dist/index.js')
  })

  it('部署面回归夹具（P0）：exports.import 指回 src/index.ts → 报「解析到了 TS 源码」', () => {
    writeContractManifest('./src/index.ts')

    const result = checkContractResolve(stageDir)
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toContain('解析到了 TS 源码')
    expect(result.problems[0]).toContain('/src/index.ts')
  })

  it('exports.import 指到 CJS（dist/index.cjs）→ 报「必须以 /dist/index.js 结尾」', () => {
    writeContractManifest('./dist/index.cjs')

    const result = checkContractResolve(stageDir)
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toContain('必须以 /dist/index.js 结尾')
    expect(result.problems[0]).toContain('/dist/index.cjs')
  })

  it('入口缺失 → 第 4 条报缺入口（不静默、不误报成语法问题）', () => {
    rmSync(join(stageDir, STAGE_ENTRY))

    const result = checkEntrySyntax(stageDir)
    expect(result.problems).toEqual([`缺少镜像入口：${STAGE_ENTRY}`])
  })

  it('入口有语法错 → node --check 报出来', () => {
    writeStage(STAGE_ENTRY, 'export const = 1\n')

    const result = checkEntrySyntax(stageDir)
    expect(result.problems).toHaveLength(1)
    expect(result.problems[0]).toContain('未通过 node --check')
  })

  it('入口里的 require("@walnut-server/…") / from "@/…" 必须被抓到（含 minify 的 from"…"）', () => {
    expect(collectEntryAliasLeaks(stageDir)).toEqual([])

    writeStage(STAGE_ENTRY, 'const x = require("@walnut-server/foo")\n')
    expect(collectEntryAliasLeaks(stageDir)).toEqual([
      `镜像入口仍含未改写的编译期别名导入：${STAGE_ENTRY}`,
    ])

    writeStage(STAGE_ENTRY, 'export{x}from"@/app/app.module"\n')
    expect(collectEntryAliasLeaks(stageDir)).toHaveLength(1)
  })

  it('别名规则与 verify-build-assets 同口径：require / from 两种写法都在模式表里', () => {
    expect(ALIAS_LEAK_PATTERNS.some((pattern) => pattern.test("require('@walnut-server/x')"))).toBe(
      true,
    )
    expect(ALIAS_LEAK_PATTERNS.some((pattern) => pattern.test("import x from '@/app/x'"))).toBe(
      true,
    )
    expect(ALIAS_LEAK_PATTERNS.some((pattern) => pattern.test("import x from 'zod'"))).toBe(false)
  })

  it('stage 目录不存在 → 前置条件（退出码 2 的表达面），不误报成产物违规', () => {
    const result = runStageChecks(join(root, '__missing__'))

    expect(result.preconditions).toHaveLength(1)
    expect(result.preconditions[0]).toContain('stage 目录不存在')
    expect(result.problems).toEqual([])
    expect(result.unverified).toEqual([])
  })

  it('stage 目录存在但没有 package.json → 前置条件（不是 pnpm deploy 的产物）', () => {
    rmSync(join(stageDir, 'package.json'))

    const result = runStageChecks(stageDir)
    expect(result.preconditions).toHaveLength(1)
    expect(result.preconditions[0]).toContain('不是 pnpm deploy 的产物')
    expect(result.problems).toEqual([])
  })

  it('探针的 node 可执行文件不存在 → 未验证（退出码 3 的表达面），不判成产物违规', () => {
    const result = runStageChecks(stageDir, { nodeBin: join(root, '__no-such-node__') })

    expect(result.problems).toEqual([])
    expect(result.unverified).toHaveLength(2)
    expect(result.unverified.join('\n')).toContain('无法执行 import.meta.resolve 探针')
    expect(result.unverified.join('\n')).toContain('无法执行 node --check')
  })

  it('runStageChecks 汇总：任一类问题都进同一份 problems（type + 缺 dist + 别名）', () => {
    writeStage('package.json', JSON.stringify({ type: 'commonjs' }))
    rmSync(join(stageDir, 'node_modules/@walnut/utils/dist/sign-raw.js'))
    writeStage(STAGE_ENTRY, 'const x = require("@/app/app.module")\n')

    const result = runStageChecks(stageDir)
    expect(result.problems.join('\n')).toContain('type 必须是 "module"')
    expect(result.problems.join('\n')).toContain('sign-raw.js')
    expect(result.problems.join('\n')).toContain('编译期别名')
  })
})
