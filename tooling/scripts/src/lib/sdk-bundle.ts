/**
 * platform-any 四个 SDK（sign / crypto / storage / auth）的**共享打包后处理与产物验证**工具。
 * 四个 tsdown 配置各自声明入口，但 IIFE 后处理策略 / 无外部依赖判定 / 混淆特征 / artifact 读数必须
 * 逐字一致，否则「四包打包一致」会退化成四份会漂移的复制品；这里只放与具体 SDK 业务无关的机械部分，
 * 向量 / 往返 / 不变量断仍留在各包 `scripts/verify-bundle.ts`。
 * 约束：只依赖 Node 内置模块，被构建脚本用 `@walnut/scripts/lib/sdk-bundle` 导入（Node 24 原生执行）；
 * 不进入任何 SDK 的运行时代码或 IIFE。
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import vm from 'node:vm'
import { gzipSync } from 'node:zlib'

export interface SdkBundleSpec {
  /** npm 包名（写进 artifacts 报告）。 */
  package: string
  /** 报告文件名与日志前缀：`<label>-artifacts.json` / `[<label>]`。 */
  label: string
  /** 产物 basename：`<basename>.iife.js` / `<basename>.min.js`。 */
  basename: string
  /** IIFE 暴露的全局名（`globalThis.<globalName>`）。 */
  globalName: string
}

/** 四个 SDK 的产物命名真源；obfuscate 与 verify 两侧都读这里，避免手抄漂移。 */
export const SDK_BUNDLE_SPECS = {
  sign: {
    package: '@walnut/sign-sdk',
    label: 'sign-sdk',
    basename: 'walnut-sign-sdk',
    globalName: 'WalnutSignSdk',
  },
  crypto: {
    package: '@walnut/crypto-sdk',
    label: 'crypto-sdk',
    basename: 'walnut-crypto-sdk',
    globalName: 'WalnutCryptoSDK',
  },
  storage: {
    package: '@walnut/storage-sdk',
    label: 'storage-sdk',
    basename: 'walnut-storage-sdk',
    globalName: 'WalnutStorageSDK',
  },
  auth: {
    package: '@walnut/auth-sdk',
    label: 'auth-sdk',
    basename: 'walnut-auth-sdk',
    globalName: 'WalnutAuthSDK',
  },
} as const satisfies Record<string, SdkBundleSpec>

export type SdkBundleId = keyof typeof SDK_BUNDLE_SPECS

export function sdkBundleSpec(id: SdkBundleId): SdkBundleSpec {
  return SDK_BUNDLE_SPECS[id]
}

/** 固定 seed：同源码重复构建得到同一份混淆产物（可缓存、可 diff）。 */
export const SDK_BUNDLE_SEED = 20261219

/**
 * javascript-obfuscator 的共享策略（自 sign-sdk 的既有配置原样抽出，四包同口径）：
 * 字符串数组 base64（阈值 1）+ 标识符 hex 改名 + simplify；关闭控制流平坦化 / 死代码 /
 * 自防御（体积 / 性能 / 稳定性优先）；`renameGlobals: false` 保留公开全局名。
 * 这只是提高逆向成本，**不是安全边界**。
 */
export const SDK_OBFUSCATION_OPTIONS: Readonly<Record<string, unknown>> = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: false,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: false,
  stringArray: true,
  stringArrayCallsTransform: false,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  // 全部可编码字符串进字符串数组，避免关键常量仍以明文躺在产物里。
  stringArrayThreshold: 1,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  sourceMap: false,
  target: 'browser',
}

export interface ObfuscateResult {
  getObfuscatedCode: () => string
}

export type Obfuscate = (sourceCode: string, options: Record<string, unknown>) => ObfuscateResult

export interface ObfuscateIifeOptions {
  root: string
  spec: SdkBundleSpec
  /** 由各包自己的 `createRequire` 加载（javascript-obfuscator 是各包 devDependency）。 */
  obfuscator: { obfuscate: Obfuscate }
}

/**
 * tsdown IIFE → 单行混淆 `.min.js`。硬约束与 sign 原脚本一致：
 * 输入存在、输出单行、保留公开全局名；只写 `dist/`（gitignored）。
 */
export function obfuscateIife(options: ObfuscateIifeOptions): void {
  const { root, spec, obfuscator } = options
  const distDir = path.join(root, 'dist')
  const inputFile = path.join(distDir, `${spec.basename}.iife.js`)
  const outputFile = path.join(distDir, `${spec.basename}.min.js`)

  if (!fs.existsSync(inputFile)) {
    console.error(`[${spec.label}] 找不到 ${inputFile}；先运行 tsdown。`)
    process.exit(1)
  }

  const source = fs.readFileSync(inputFile, 'utf8')
  const code = obfuscator
    .obfuscate(source, { ...SDK_OBFUSCATION_OPTIONS, seed: SDK_BUNDLE_SEED })
    .getObfuscatedCode()

  // 单行硬约束：除去文件末尾的换行，正文不得出现 CR/LF。
  const singleLine = code.trim()
  if (/[\r\n]/.test(singleLine)) {
    console.error(`[${spec.label}] 混淆产物不是单行；拒绝写出（检查 obfuscator compact 配置）。`)
    process.exit(1)
  }

  // 外层再包一层 IIFE：混淆器的字符串数组 / decoder 辅助变量会以 `_0x…` 顶层 var 出现，不包会在
  // classic script / VM 里泄漏成额外全局；公开全局由 `src/iife.ts` 的 globalThis 赋值挂载，
  // 所以仍只暴露声明的 globalName。
  const wrapped = `(function(){${singleLine};})();`
  if (/[\r\n]/.test(wrapped)) {
    console.error(`[${spec.label}] 包 IIFE 外壳后不是单行；拒绝写出。`)
    process.exit(1)
  }
  if (!wrapped.includes(spec.globalName)) {
    console.error(`[${spec.label}] 混淆产物丢失 ${spec.globalName} 全局名；拒绝写出。`)
    process.exit(1)
  }
  if (wrapped === source.trim()) {
    console.error(`[${spec.label}] 混淆产物与 IIFE 完全相同；拒绝写出。`)
    process.exit(1)
  }

  fs.writeFileSync(outputFile, `${wrapped}\n`, 'utf8')
  console.log(
    `[${spec.label}] obfuscated: ${path.basename(inputFile)} ${Buffer.byteLength(source, 'utf8')} B -> ` +
      `${path.basename(outputFile)} ${Buffer.byteLength(wrapped, 'utf8')} B（单行、外层 IIFE）`,
  )
}

export interface ArtifactInfo {
  bytes: number
  gzipBytes: number
  lines: number
  sha256: string
}

export function artifactInfo(text: string): ArtifactInfo {
  return {
    bytes: Buffer.byteLength(text, 'utf8'),
    gzipBytes: gzipSync(Buffer.from(text, 'utf8')).length,
    lines: text === '' ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length,
    sha256: createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16),
  }
}

export interface BundleVerifier {
  readonly spec: SdkBundleSpec
  readonly distDir: string
  /** 失败项；`finish()` 非空则退出码 1。 */
  readonly failures: string[]
  check: (condition: unknown, message: string) => void
  /** 读 dist 文件；缺失会登记失败并返回空串（后续断言自然失败但不抛）。 */
  read: (name: string) => string
  info: (name: string) => ArtifactInfo
  readonly esm: string
  readonly cjs: string
  readonly dts: string
  readonly iife: string
  readonly min: string
  /** 写 `<label>-artifacts.json`、打印读数、按 failures 退出。 */
  finish: (checks: Record<string, unknown>) => void
}

export function startBundleVerification(root: string, spec: SdkBundleSpec): BundleVerifier {
  const distDir = path.join(root, 'dist')
  const failures: string[] = []

  const check = (condition: unknown, message: string): void => {
    if (condition) {
      console.log(`  ✓ ${message}`)
    } else {
      failures.push(message)
      console.error(`  ✗ ${message}`)
    }
  }

  const read = (name: string): string => {
    const file = path.join(distDir, name)
    if (!fs.existsSync(file)) {
      failures.push(`缺少产物 dist/${name}`)
      console.error(`  ✗ 缺少产物 dist/${name}`)
      return ''
    }
    return fs.readFileSync(file, 'utf8')
  }

  const info = (name: string): ArtifactInfo => artifactInfo(read(name))

  const verifier: BundleVerifier = {
    spec,
    distDir,
    failures,
    check,
    read,
    info,
    get esm() {
      return read('index.js')
    },
    get cjs() {
      return read('index.cjs')
    },
    get dts() {
      return read('index.d.ts')
    },
    get iife() {
      return read(`${spec.basename}.iife.js`)
    },
    get min() {
      return read(`${spec.basename}.min.js`)
    },
    finish(checks) {
      const reportName = `${spec.label}-artifacts.json`
      const artifacts: Record<string, ArtifactInfo> = {}
      if (fs.existsSync(distDir)) {
        for (const name of fs.readdirSync(distDir).sort()) {
          if (name === reportName) continue
          if (!fs.statSync(path.join(distDir, name)).isFile()) continue
          artifacts[name] = info(name)
        }
      }
      const report = {
        package: spec.package,
        generatedBy: 'scripts/verify-bundle.ts',
        checks: { ...checks, failures: [...failures] },
        artifacts,
      }
      fs.writeFileSync(
        path.join(distDir, reportName),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      )

      console.log(`\n[${spec.label}] 产物读数：`)
      for (const [name, entry] of Object.entries(artifacts)) {
        console.log(
          `  ${name.padEnd(32)} ${String(entry.bytes).padStart(7)} B  gzip ${String(entry.gzipBytes).padStart(6)} B  ${entry.lines} line(s)  sha256:${entry.sha256}`,
        )
      }

      if (failures.length > 0) {
        console.error(`\n[${spec.label}] 产物验证失败：${failures.length} 项`)
        process.exit(1)
      }
      console.log(`\n[${spec.label}] 产物验证通过。`)
    },
  }

  return verifier
}

/** 仅允许相对路径（`./chunk`、`../chunk`）—— 静态 import / export-from / 动态 import 均算。 */
export function isRelativeSpecifier(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../')
}

export function collectModuleSpecifiers(code: string, format: 'esm' | 'cjs'): string[] {
  const patterns: RegExp[] =
    format === 'esm'
      ? [
          /\bfrom\s*["']([^"']+)["']/g,
          /\bimport\s*\(\s*["']([^"']+)["']/g,
          /^\s*import\s*["']([^"']+)["']/gm,
        ]
      : [/\brequire\s*\(\s*["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']/g]
  const found = new Set<string>()
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1]
      if (specifier !== undefined && specifier !== '') found.add(specifier)
    }
  }
  return [...found].sort()
}

/**
 * 四包共用的产物基线断言：ESM/CJS/d.ts + IIFE + min 存在；`.min.js` 单行；ESM/CJS 只允许相对
 * chunk（不得有裸包名 import/require），IIFE 文本无 require / import；workspace 包已内联
 * （dist 文本不出现 `@walnut/` 模块引用）；混淆产物保留 `_0x…` 与全局名、与 IIFE 不同、无
 * eval / new Function。
 */
export function verifyCommonBundle(
  v: BundleVerifier,
  expected: { publicApis: readonly string[] },
): void {
  const { spec } = v
  v.check(v.esm.length > 0, 'dist/index.js 存在（ESM）')
  v.check(v.cjs.length > 0, 'dist/index.cjs 存在（CJS）')
  v.check(v.dts.length > 0, 'dist/index.d.ts 存在（类型声明）')
  v.check(v.iife.length > 0, `dist/${spec.basename}.iife.js 存在（tsdown IIFE）`)
  v.check(v.min.length > 0, `dist/${spec.basename}.min.js 存在（混淆单行 IIFE）`)

  const minBody = v.min.replace(/\r?\n$/, '')
  const iifeBody = v.iife.replace(/\r?\n$/, '')
  v.check(
    minBody.length > 0 && !/[\r\n]/.test(minBody),
    `dist/${spec.basename}.min.js 单行（无 CR/LF）`,
  )
  // `.iife.js` 是 tsdown minify 的单文件 IIFE；**单行硬约束只落在后处理后的 `.min.js`**。
  // tsdown 的 oxc minifier 会把源码里的 `'\n'` 折叠成含字面换行的模板字符串（如 crypto/storage
  // 的 PEM 导出），因此 `.iife.js` 可能物理上是 1–2 行但仍是合法单文件；`.min.js` 必须严格单行。
  v.check(iifeBody.length > 0, `dist/${spec.basename}.iife.js 单文件非空（tsdown minify）`)

  v.check(!/\brequire\s*\(/.test(v.min), 'IIFE 文本无 require(...)')
  v.check(
    !/^\s*import\s/m.test(v.min) && !/\bfrom\s*["']/.test(v.min),
    'IIFE 文本无 import/from 外部依赖',
  )

  for (const [format, code] of [
    ['ESM', v.esm],
    ['CJS', v.cjs],
  ] as const) {
    const specifiers = collectModuleSpecifiers(code, format === 'ESM' ? 'esm' : 'cjs')
    const external = specifiers.filter((specifier) => !isRelativeSpecifier(specifier))
    v.check(
      external.length === 0,
      `${format} dist 无外部包 import/require（仅允许相对 chunk；外部：${external.join(', ') || '无'}）`,
    )
    v.check(
      !(format === 'ESM'
        ? /\bfrom\s*["']@walnut\//.test(code)
        : /\brequire\s*\(\s*["']@walnut\//.test(code)),
      `${format} dist 不引用 workspace 包（@walnut/* 已内联）`,
    )
  }
  v.check(!/@walnut\//.test(v.iife), 'IIFE 文本不含 @walnut/ 运行时引用（workspace 包已内联）')
  v.check(!/@walnut\//.test(v.min), '混淆产物不含 @walnut/ 运行时引用（workspace 包已内联）')

  // 逐个 chunk 扫外部依赖（不只入口）：多入口 / 拆 chunk 时 chunk 里漏出的裸包名同样会炸运行时。
  const chunkNames = fs
    .readdirSync(v.distDir)
    .filter(
      (name) =>
        (name.endsWith('.js') || name.endsWith('.cjs')) &&
        !name.endsWith('.iife.js') &&
        !name.endsWith('.min.js'),
    )
    .sort()
  v.check(chunkNames.length > 0, `dist 下存在 ESM/CJS chunk（${chunkNames.length} 个）`)
  for (const name of chunkNames) {
    const code = v.read(name)
    const external = collectModuleSpecifiers(code, name.endsWith('.cjs') ? 'cjs' : 'esm').filter(
      (specifier) => !isRelativeSpecifier(specifier),
    )
    v.check(
      external.length === 0,
      `dist/${name} 无外部包 import/require（仅相对 chunk；外部：${external.join(', ') || '无'}）`,
    )
  }

  v.check(v.min.includes(spec.globalName), `混淆产物保留公开全局名 ${spec.globalName}`)
  v.check(/_0x[0-9a-f]+/i.test(v.min), '混淆产物含 hex 改名标识符（_0x…）')
  v.check(
    v.min !== v.iife && v.min.length !== v.iife.length,
    '混淆产物与 tsdown IIFE 不同（确实经过后处理）',
  )

  for (const [format, code] of [
    ['IIFE', v.iife],
    ['min', v.min],
    ['ESM', v.esm],
    ['CJS', v.cjs],
  ] as const) {
    v.check(!/\beval\s*\(/.test(code), `${format} 产物不含 eval(...)`)
    v.check(!/\bnew\s+Function\b/.test(code), `${format} 产物不含 new Function(...)`)
  }

  const missingApis = expected.publicApis.filter((name) => !v.min.includes(name))
  v.check(
    missingApis.length === 0,
    `混淆产物保留公开 API 属性名（缺失：${missingApis.join(', ') || '无'}）`,
  )
}

/**
 * VM 全局键集合断言：混淆 IIFE 外层包 IIFE 后，除注入的 Web API 外，沙箱只允许出现声明的
 * globalName。`injectedKeys` 是验证时显式注入的标准 Web API（crypto / TextEncoder 等）。
 */
export function verifyVmGlobalKeys(
  v: BundleVerifier,
  sandbox: Record<string, unknown>,
  globalName: string,
  injectedKeys: readonly string[] = [],
): string[] {
  const injected = new Set(injectedKeys)
  const keys = Object.getOwnPropertyNames(sandbox)
    .filter((key) => !injected.has(key))
    .sort()
  v.check(
    keys.length === 1 && keys[0] === globalName,
    `VM 全局键恰为 ${globalName}（实际：${keys.join(', ') || '无'}）`,
  )
  return keys
}

/** 运行时 API 形状断言：公开导出名必须是全局对象上的真实属性（不只是文本里残留）。 */
export function verifyRuntimeApis(
  v: BundleVerifier,
  api: unknown,
  publicApis: readonly string[],
): void {
  const target = (api ?? {}) as Record<string, unknown>
  const missing = publicApis.filter((name) => !(name in target))
  v.check(missing.length === 0, `运行时对象保留全部公开 API（缺失：${missing.join(', ') || '无'}）`)
}

export interface ObfuscationExpectations {
  /** 不应再以明文字符串形式出现的源码常量（字符串数组编码后应为 base64）。 */
  plaintext: readonly string[]
  /** 不应再保留的内部函数 / 变量名（导出属性名不在此列）。 */
  internalNames?: readonly string[]
}

/** 逐条断言「明文常量不外露 / 内部标识符消失」。 */
export function verifyObfuscatedConstants(
  v: BundleVerifier,
  expected: ObfuscationExpectations,
): void {
  for (const text of expected.plaintext) {
    v.check(
      !v.min.includes(text),
      `混淆产物不再以明文包含常量 ${JSON.stringify(text)}（字符串数组）`,
    )
  }
  for (const name of expected.internalNames ?? []) {
    v.check(!v.min.includes(name), `混淆产物不再保留内部标识符 ${name}`)
  }
}

/** 在**没有** require / module / exports / process / Buffer / TextEncoder 的 Node VM 沙箱加载 IIFE。 */
export function loadIifeInVm(
  code: string,
  globals: Record<string, unknown> = {},
  filename = 'sdk.min.js',
): { sandbox: Record<string, unknown>; context: vm.Context } {
  const sandbox: Record<string, unknown> = { ...globals }
  const context = vm.createContext(sandbox)
  vm.runInContext(code, context, { filename, timeout: 10_000 })
  return { sandbox, context }
}

/** 在 VM realm 内重建普通对象（跨 realm 的 prototype 不等于 `Object.prototype`）。 */
export function vmToRealm(context: vm.Context, value: unknown): unknown {
  return vm.runInContext(`(${JSON.stringify(value)})`, context)
}

/** 在 VM realm 内重建 Uint8Array（`instanceof Uint8Array` 在 SDK 内是 realm 本地的）。 */
export function vmBytes(context: vm.Context, bytes: Uint8Array): Uint8Array {
  return vm.runInContext(
    `new Uint8Array(${JSON.stringify(Array.from(bytes))})`,
    context,
  ) as Uint8Array
}
