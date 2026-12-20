/**
 * `@walnut/utils/sign-raw` 的运行期桥（v1 + v2 canonical）。
 *
 * 为什么不能直接 `import { buildSignRaw } from '@walnut/utils/sign-raw'`：
 * 该包的 `exports.import` 指向 **源码**（`./src/*.ts`，仓库里是「源码直消费」），
 * 而源码内部是**无扩展名的相对导入**（`./object-paths`）—— Node 原生 ESM 不做扩展名推断，
 * 直接 import 会在解析阶段 `ERR_MODULE_NOT_FOUND`（tsc / Vite / vitest 各自有解析器，
 * 所以只有「Node 原生跑」的这条腿会炸）。
 *
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/** 运行期走 `require` 条件（`dist/sign-raw.cjs`）；类型直接取包的公开导出，不手抄一份。 */
type SignRawModule = typeof import('@walnut/utils/sign-raw')

function load(): SignRawModule {
  try {
    return require('@walnut/utils/sign-raw') as SignRawModule
  } catch (error) {
    const pkgDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../packages/platform-any/utils-core',
    )
    const distHint = existsSync(resolve(pkgDir, 'dist/sign-raw.cjs'))
      ? '（dist 存在但解析失败，检查 node_modules 链接）'
      : '（dist 不存在 —— 先跑 `pnpm --filter @walnut/utils build`）'
    throw new Error(
      `[e2e] 加载 @walnut/utils/sign-raw 的 CJS 产物失败${distHint}：${(error as Error).message}`,
    )
  }
}

const mod = load()

export const buildSignRaw = mod.buildSignRaw
export const buildSignV2Raw = mod.buildSignV2Raw
export const splitPathAndQuery = mod.splitPathAndQuery
export const signV2EpochForTimestamp = mod.signV2EpochForTimestamp
export const signV2KidForEpoch = mod.signV2KidForEpoch
export const formatSignV2Envelope = mod.formatSignV2Envelope
