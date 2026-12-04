/**
 * Android 版本号对齐（release 资产用）。
 *
 * 版本真源是 `apps/mobile-app/package.json`（fixed 组与全仓锁步，tag 必须是 v<version>）；
 * Gradle 侧由脚本改写、不手抄 —— 手抄在每次发版都会漂。
 *
 * versionCode 口径：`major * 1_000_000 + minor * 1_000 + patch`
 *   · 单调递增：semver 主 / 次 / 修订位各留 3 位；
 *   · 人眼可读：0.1.24 → 1024；
 *   · Play 上限 2_100_000_000，本口径在 major < 2100 时成立。
 */
export interface AndroidVersion {
  versionName: string
  versionCode: number
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

export function computeAndroidVersion(version: string): AndroidVersion {
  const match = SEMVER.exec(version)
  if (!match) {
    throw new Error(`不支持的版本号 ${version}：只接受 major.minor.patch（不带前缀 / 预发布后缀）`)
  }

  const [, majorText, minorText, patchText] = match
  if (majorText === undefined || minorText === undefined || patchText === undefined) {
    throw new Error(`版本号 ${version} 解析失败`)
  }

  const major = Number(majorText)
  const minor = Number(minorText)
  const patch = Number(patchText)

  if (minor > 999 || patch > 999) {
    throw new Error(`版本号 ${version} 的 minor / patch 超出 3 位（versionCode 口径放不下）`)
  }

  return {
    versionName: version,
    versionCode: major * 1_000_000 + minor * 1_000 + patch,
  }
}

function assertExactlyOne(content: string, pattern: RegExp, field: string) {
  const matches = content.match(pattern)
  if (matches?.length !== 1) {
    throw new Error(`app/build.gradle 应恰好有 1 处 ${field}，实际 ${matches?.length ?? 0} 处`)
  }
}

/** 只改 defaultConfig 里那两行；缺失 / 多处命中直接抛错，避免静默改错文件。 */
export function patchAndroidBuildGradle(content: string, version: AndroidVersion): string {
  assertExactlyOne(content, /^[ \t]*versionCode[ \t]+\d+[ \t\r]*$/gm, 'versionCode')
  assertExactlyOne(content, /^[ \t]*versionName[ \t]+"[^"]*"[ \t\r]*$/gm, 'versionName')

  return content
    .replace(
      /^([ \t]*versionCode[ \t]+)\d+([ \t\r]*)$/m,
      (_match, prefix: string, suffix: string) => `${prefix}${version.versionCode}${suffix}`,
    )
    .replace(
      /^([ \t]*versionName[ \t]+)"[^"]*"([ \t\r]*)$/m,
      (_match, prefix: string, suffix: string) => `${prefix}"${version.versionName}"${suffix}`,
    )
}
