import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import {
  AUTH_ADMISSION_SOURCE_DIGEST_ARTIFACT,
  computeAuthAdmissionSourceDigest,
} from '@walnut-server/config/utils/auth-admission-source-digest'

/**
 * `pnpm build` 末尾把源码 digest 写进 dist，供生产镜像里的 K6 启动闸核对清单绑定。
 *
 * 镜像没有 `apps/api/src` / `libs` 源码，只能读构建时算出的这份产物；与清单生成器共用
 * `computeAuthAdmissionSourceDigest`。用法（cwd 必须是 `apps/server`）：
 * `node dist/apps/cli/src/auth-source-digest.js --out dist/auth-admission-source-digest.json`
 */

function readOutPath(argv: readonly string[]): string | undefined {
  const index = argv.indexOf('--out')
  if (index === -1) return undefined

  const value = argv[index + 1]
  if (value === undefined || value.trim() === '') {
    throw new Error('[auth-source-digest] --out 需要一个文件路径。')
  }

  return resolve(process.cwd(), value)
}

function main(): void {
  const outPath =
    readOutPath(process.argv.slice(2)) ??
    resolve(process.cwd(), 'dist', AUTH_ADMISSION_SOURCE_DIGEST_ARTIFACT)

  const sourceDigest = computeAuthAdmissionSourceDigest(process.cwd())
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, `${JSON.stringify({ sourceDigest }, null, 2)}\n`)

  console.log(`[auth-source-digest] ${sourceDigest} -> ${outPath}`)
}

main()
