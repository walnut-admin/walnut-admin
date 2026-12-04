import type { AndroidVersion } from './android-version'
import { describe, expect, it } from 'vitest'
import { computeAndroidVersion, patchAndroidBuildGradle } from './android-version'

describe('computeAndroidVersion', () => {
  it('versionName 用包版本，versionCode 按 major*1e6 + minor*1e3 + patch', () => {
    expect(computeAndroidVersion('0.1.24')).toEqual({ versionName: '0.1.24', versionCode: 1024 })
    expect(computeAndroidVersion('1.2.3')).toEqual({ versionName: '1.2.3', versionCode: 1_002_003 })
  })

  it('拒绝非 major.minor.patch 形态', () => {
    expect(() => computeAndroidVersion('v0.1.24')).toThrow(/不支持的版本号/)
    expect(() => computeAndroidVersion('0.1.24-beta.1')).toThrow(/不支持的版本号/)
  })

  it('minor / patch 超出 3 位时拒绝（versionCode 会串位）', () => {
    expect(() => computeAndroidVersion('0.1000.0')).toThrow(/超出 3 位/)
    expect(() => computeAndroidVersion('0.0.1000')).toThrow(/超出 3 位/)
  })
})

const GRADLE = `android {
    defaultConfig {
        applicationId "com.walnut.mobile"
        versionCode 1
        versionName "1.0"
    }
}
`

describe('patchAndroidBuildGradle', () => {
  const version: AndroidVersion = { versionName: '0.1.24', versionCode: 1024 }

  it('替换两行并保留缩进与其余内容', () => {
    expect(patchAndroidBuildGradle(GRADLE, version)).toBe(`android {
    defaultConfig {
        applicationId "com.walnut.mobile"
        versionCode 1024
        versionName "0.1.24"
    }
}
`)
  })

  it('已对齐时幂等', () => {
    const once = patchAndroidBuildGradle(GRADLE, version)
    expect(patchAndroidBuildGradle(once, version)).toBe(once)
  })

  it('缺字段或多处命中时抛错', () => {
    expect(() => patchAndroidBuildGradle('android {}\n', version)).toThrow(/versionCode/)
    expect(() =>
      patchAndroidBuildGradle(`${GRADLE}versionCode 2\nversionName "2.0"\n`, version),
    ).toThrow(/versionCode/)
  })
})
