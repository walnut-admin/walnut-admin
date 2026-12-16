/**
 * 生成小程序 WXWebAssembly 资产（可重复、确定性）。
 * 从钉版 `@serenity-kit/opaque@1.1.0` 提取 wasm + 剥离内联 base64 的 patched glue，
 * 并从 admin vendor 复制 `cap_wasm_bg.wasm`；产物哈希写入 manifest（漂移测试见
 * `test/node/wasm-assets.test.ts`，细节见 `src/assets/wasm/README.md`）。
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

const APP_ROOT = resolve(import.meta.dirname, '..')
const REPO_ROOT = resolve(APP_ROOT, '..', '..')

const OPAQUE_VERSION = '1.1.0'
const OPAQUE_WASM_SHA256 = '32255973125fe9ac1fdf54d7f152361b302299f4b6678a1cb1c9baa978f0d6db'
const CAP_WASM_SHA256 = '4eb7b21e7cf87d2a5a0bb76380e9b758e959fd286943ce2209ea362b93cfee2d'
const CAP_SOURCE = join(REPO_ROOT, 'apps', 'admin', 'public', 'vendor', 'cap', 'cap_wasm_bg.wasm')

const WASM_DIR = join(APP_ROOT, 'src', 'assets', 'wasm')
const GENERATED_DIR = join(APP_ROOT, 'src', 'wasm')

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function findOpaquePackageRoot(): string {
  const pnpmDir = join(REPO_ROOT, 'node_modules', '.pnpm')
  const candidates = readdirSync(pnpmDir).filter((name) =>
    name.startsWith(`@serenity-kit+opaque@${OPAQUE_VERSION}`),
  )
  if (candidates.length === 0) {
    throw new Error(
      `[extract-wasm] 找不到 @serenity-kit/opaque@${OPAQUE_VERSION}（先跑 pnpm install）`,
    )
  }
  return join(pnpmDir, candidates[0]!, 'node_modules', '@serenity-kit', 'opaque')
}

function extractOpaque(): { wasm: Uint8Array; glue: string } {
  const packageRoot = findOpaquePackageRoot()
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
    version?: string
  }
  if (pkg.version !== OPAQUE_VERSION) {
    throw new Error(`[extract-wasm] opaque 版本漂移：${String(pkg.version)} != ${OPAQUE_VERSION}`)
  }

  const esm = readFileSync(join(packageRoot, 'esm', 'index.js'), 'utf8')
  const match = /wasmData\(imports\)\{return _loadWasmModule\(0, null, '([A-Za-z0-9+/=]+)'\)/.exec(
    esm,
  )
  if (match === null || match[1] === undefined) {
    throw new Error('[extract-wasm] 无法定位 @serenity-kit/opaque 的内联 wasm base64')
  }

  const wasm = Buffer.from(match[1], 'base64')
  const wasmHash = sha256(wasm)
  if (wasmHash !== OPAQUE_WASM_SHA256) {
    throw new Error(
      `[extract-wasm] opaque wasm 哈希漂移：${wasmHash} != ${OPAQUE_WASM_SHA256}（升级包时同步更新脚本与测试）`,
    )
  }

  const glueStart = esm.indexOf('/* @ts-self-types', match.index + match[0].length)
  if (glueStart < 0) {
    throw new Error('[extract-wasm] 无法定位 opaque glue 起点')
  }
  let glue = esm.slice(glueStart)
  glue = glue.slice(glue.indexOf('\n') + 1)
  if (glue.includes('_loadWasmModule') || glue.includes(match[1].slice(0, 1024))) {
    throw new Error('[extract-wasm] opaque glue 仍含内联 base64（禁止回潮）')
  }

  return { wasm, glue }
}

function patchOpaqueGlue(glue: string): string {
  // 1. 去掉 ready 自动初始化与 esm 导出（改由适配层显式 initOpaque 并注入 loader）。
  const readyIndex = glue.indexOf('const ready = __wbg_init')
  const exportIndex = glue.indexOf('export { client, ready, server };')
  if (readyIndex < 0 || exportIndex < 0) {
    throw new Error('[extract-wasm] opaque glue 形态变化：找不到 ready/export（检查升级）')
  }
  let body = glue.slice(0, readyIndex)
  body = body.slice(0, exportIndex)

  // 2. 替换 __wbg_load / __wbg_init：只通过注入的 loader 实例化（WXWebAssembly path 或 Node 字节）。
  const loadStart = body.indexOf('async function __wbg_load(')
  const initStart = body.indexOf('async function __wbg_init(')
  const clientVar = body.indexOf('\nvar client =')
  if (loadStart < 0 || initStart < 0 || clientVar < 0) {
    throw new Error('[extract-wasm] opaque glue 形态变化：找不到 __wbg_load/__wbg_init/client')
  }
  const newLoadInit = `async function __wbg_load(_module, imports) {
    if (typeof __opaqueLoader !== 'function') {
        throw new Error('opaque wasm loader is not configured');
    }
    const result = await __opaqueLoader(imports);
    if (result && result.instance && result.instance.exports) {
        return { instance: result.instance, module: result.module };
    }
    if (result && result.exports) {
        return { instance: { exports: result.exports }, module: undefined };
    }
    throw new Error('opaque wasm loader returned an unsupported result');
}

async function __wbg_init() {
    if (wasm !== undefined) return wasm;
    const imports = __wbg_get_imports();
    const { instance, module } = await __wbg_load(undefined, imports);
    return __wbg_finalize_init(instance, module);
}
`
  body = body.slice(0, loadStart) + newLoadInit + body.slice(clientVar)

  // 3. 禁止 new Function 路径：小程序禁止动态函数构造；该 wasm-bindgen helper 未被
  //    注册/登录流程调用，改成 fail-closed 抛错。
  const newFunctionBlock =
    'const ret = new Function(getStringFromWasm0(arg0, arg1));\n            return ret;'
  if (!body.includes(newFunctionBlock)) {
    throw new Error('[extract-wasm] opaque glue 形态变化：找不到 new Function helper')
  }
  body = body.replace(
    newFunctionBlock,
    "throw new Error('opaque glue: dynamic Function constructor is disabled in miniapp');",
  )

  // 4. 同步随机数：wasm 通过 globalThis.crypto.getRandomValues 取随机；这里直接改接
  //    注入的 __opaqueCrypto（由预取随机池填充，耗尽/未初始化 fail-closed）。
  const cryptoLine = 'const ret = arg0.crypto;'
  const randomLine = 'arg0.getRandomValues(arg1);'
  if (!body.includes(cryptoLine) || !body.includes(randomLine)) {
    throw new Error('[extract-wasm] opaque glue 形态变化：找不到 crypto import')
  }
  body = body.replace(cryptoLine, 'const ret = __opaqueCrypto;')
  body = body.replace(randomLine, '__opaqueCrypto.getRandomValues(arg1);')

  const prefix = `// @ts-nocheck
// 生成物：由 apps/miniapp/scripts/extract-wasm-assets.ts 从 @serenity-kit/opaque@${OPAQUE_VERSION} 生成。
// 不要手改；升级包时改脚本并重跑 extract:wasm。内联 base64 已剥离，wasm 走路径加载。
import '../utils/wx-web-polyfills';

let __opaqueLoader = null;
let __opaqueRandom = null;
const __opaqueCrypto = {
  getRandomValues(view) {
    if (typeof __opaqueRandom !== 'function') {
      throw new Error('opaque random source is not initialized');
    }
    __opaqueRandom(view);
  },
};
`
  const suffix = `
export async function initOpaque(options) {
  if (options && typeof options.instantiate === 'function') __opaqueLoader = options.instantiate;
  if (options && typeof options.fillRandom === 'function') __opaqueRandom = options.fillRandom;
  return __wbg_init();
}

export { client };
`
  return prefix + body + suffix
}

function main(): void {
  const opaque = extractOpaque()
  const patchedGlue = patchOpaqueGlue(opaque.glue)
  const capWasm = readFileSync(CAP_SOURCE)
  const capHash = sha256(capWasm)
  if (capHash !== CAP_WASM_SHA256) {
    throw new Error(`[extract-wasm] cap wasm 哈希漂移：${capHash} != ${CAP_WASM_SHA256}`)
  }

  mkdirSync(WASM_DIR, { recursive: true })
  mkdirSync(GENERATED_DIR, { recursive: true })

  writeFileSync(join(WASM_DIR, 'opaque_bg.wasm'), opaque.wasm)
  writeFileSync(join(WASM_DIR, 'cap_wasm_bg.wasm'), capWasm)
  writeFileSync(join(GENERATED_DIR, 'opaque_bg_glue.ts'), patchedGlue)

  const manifest = `// 生成物：由 apps/miniapp/scripts/extract-wasm-assets.ts 写出；不要手改。
export const WASM_ASSETS_MANIFEST = {
  opaque: {
    package: '@serenity-kit/opaque',
    version: '${OPAQUE_VERSION}',
    wasmFile: 'src/assets/wasm/opaque_bg.wasm',
    wasmSha256: '${OPAQUE_WASM_SHA256}',
    wasmBytes: ${opaque.wasm.length},
    glueFile: 'src/wasm/opaque_bg_glue.ts',
    glueSha256: '${sha256(patchedGlue)}',
  },
  cap: {
    package: '@cap.js/wasm',
    version: '0.0.6',
    wasmFile: 'src/assets/wasm/cap_wasm_bg.wasm',
    wasmSha256: '${CAP_WASM_SHA256}',
    wasmBytes: ${capWasm.length},
  },
} as const
`
  writeFileSync(join(GENERATED_DIR, 'wasm-assets.manifest.ts'), manifest)

  process.stdout.write(
    `[extract-wasm] opaque wasm ${opaque.wasm.length} B (${OPAQUE_WASM_SHA256.slice(0, 12)}…), ` +
      `glue ${patchedGlue.length} chars, cap wasm ${capWasm.length} B\n`,
  )
}

main()
