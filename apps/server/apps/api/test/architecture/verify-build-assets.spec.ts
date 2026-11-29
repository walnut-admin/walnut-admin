import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// 四层 `../` 回到 apps/server/：apps/api/test/architecture → test → api → apps → server。
import {
  checkAssets,
  checkBuildOutput,
  checkEntries,
  checkLibArtifacts,
  collectAliasLeaks,
  readLibNamesFromTsconfig,
  REQUIRED_ASSETS,
  REQUIRED_ENTRIES,
} from '../../../../infra/scripts/verify-build-assets'

// 构建后断言的逻辑单测（脚本本体在 infra/scripts/，cli 入口 main() 不在此测）。
// 钉四组契约：
//   1. 静态资产：全就位 → 空数组；缺一个 → 只报缺的那个；
//   2. 入口与 lib 产物：清单里的文件缺了就报；
//   3. lib 清单由根 tsconfig paths 推出（不另手抄一份）；
//   4. 产物里残留 `require('@/…')` / `require('@walnut-server/…')` 必须被抓到。

let root: string
let tsconfigPath: string
let fixtureCount = 0

const LIB_NAMES = ['bar', 'foo'] as const

beforeEach(() => {
  fixtureCount += 1
  root = join(tmpdir(), `verify-assets-spec-${process.pid}-${fixtureCount}`)
  mkdirSync(root, { recursive: true })

  for (const asset of REQUIRED_ASSETS) {
    mkdirSync(join(root, asset, '..'), { recursive: true })
    writeFileSync(join(root, asset), 'x')
  }

  for (const entry of REQUIRED_ENTRIES) {
    mkdirSync(join(root, entry, '..'), { recursive: true })
    writeFileSync(join(root, entry), 'exports.x = 1\n')
  }

  for (const lib of LIB_NAMES) {
    mkdirSync(join(root, 'libs', lib, 'src'), { recursive: true })
    writeFileSync(join(root, 'libs', lib, 'src', 'index.js'), 'exports.x = 1\n')
  }

  tsconfigPath = join(root, 'tsconfig.json')
  writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        paths: {
          '@/*': ['./apps/api/src/*'],
          '@walnut-server/bar': ['./libs/bar/src'],
          '@walnut-server/bar/*': ['./libs/bar/src/*'],
          '@walnut-server/foo': ['./libs/foo/src'],
          '@walnut-server/foo/*': ['./libs/foo/src/*'],
        },
      },
    }),
  )
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('verify-build-assets', () => {
  it('资产全就位 → 空数组', () => {
    expect(checkAssets(root)).toEqual([])
  })

  it('缺一个资产 → 只报缺的那个（不误报其余）', () => {
    rmSync(join(root, 'apps/api/src/public/favicon.ico'))
    expect(checkAssets(root)).toEqual(['apps/api/src/public/favicon.ico'])
  })

  it('根目录不存在 → 全量缺失', () => {
    expect(checkAssets(join(root, '__nope__'))).toEqual([...REQUIRED_ASSETS])
  })

  it('清单必须覆盖 healthcheck 依赖的静态资产（demo.png / favicon.ico）', () => {
    expect(REQUIRED_ASSETS).toContain('apps/api/src/public/images/demo.png')
    expect(REQUIRED_ASSETS).toContain('apps/api/src/public/favicon.ico')
  })

  it('构建入口全就位 → 空数组；删掉 worker 入口 → 只报它', () => {
    expect(checkEntries(root)).toEqual([])
    rmSync(join(root, 'apps/worker/src/main.js'))
    expect(checkEntries(root)).toEqual(['apps/worker/src/main.js'])
  })

  it('lib 清单由 tsconfig paths 推出（含 /* 变体归并、去重、排序）', () => {
    expect(readLibNamesFromTsconfig(tsconfigPath)).toEqual(['bar', 'foo'])
  })

  it('lib 产物入口：全就位 → 空数组；缺一个 → 只报那个', () => {
    expect(checkLibArtifacts(root, LIB_NAMES)).toEqual([])
    rmSync(join(root, 'libs/bar/src/index.js'))
    expect(checkLibArtifacts(root, LIB_NAMES)).toEqual(['bar'])
  })

  it('产物里的 require("@/…") / require("@walnut-server/…") 必须被抓到', () => {
    const clean = join(root, 'apps/api/src/app/clean.js')
    mkdirSync(join(root, 'apps/api/src/app'), { recursive: true })
    writeFileSync(clean, 'const x = require("../libs/foo/src")\nconst y = require("zod")\n')

    expect(collectAliasLeaks(root)).toEqual([])

    writeFileSync(clean, 'const x = require("@walnut-server/foo")\n')
    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/clean.js'])

    writeFileSync(clean, "const x = require('@/app/app.module')\n")
    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/clean.js'])

    writeFileSync(clean, "const x = from '@walnut-server/foo'\n")
    expect(collectAliasLeaks(root)).toEqual(['apps/api/src/app/clean.js'])
  })

  it('node_modules 下的文件不参与别名扫描（第三方包自带的别名不是本仓的问题）', () => {
    const dependency = join(root, 'node_modules/some-dep/index.js')
    mkdirSync(join(root, 'node_modules/some-dep'), { recursive: true })
    writeFileSync(dependency, 'const x = require("@/whatever")\n')

    expect(collectAliasLeaks(root)).toEqual([])
  })

  it('checkBuildOutput 全绿；任一类问题都并入同一份清单', () => {
    expect(checkBuildOutput(root, tsconfigPath)).toEqual([])

    rmSync(join(root, 'apps/api/src/public/favicon.ico'))
    rmSync(join(root, 'apps/worker/src/main.js'))
    rmSync(join(root, 'libs/foo/src/index.js'))
    writeFileSync(join(root, 'apps/api/src/leak.js'), 'require("@/app/app.module")\n')

    const problems = checkBuildOutput(root, tsconfigPath)
    expect(problems).toContain('缺少必需资产：apps/api/src/public/favicon.ico')
    expect(problems).toContain('缺少构建入口：apps/worker/src/main.js')
    expect(problems).toContain('缺少 lib 产物入口：libs/foo/src/index.js')
    expect(problems).toContain('产物仍含未改写的编译期别名导入：apps/api/src/leak.js')
  })
})
