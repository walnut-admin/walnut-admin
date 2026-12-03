import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { computeAndroidVersion, patchAndroidBuildGradle } from '../build/android-version.ts'

/**
 * 把 `apps/mobile-app/package.json` 的版本写进 Android 工程的 build.gradle。
 *
 * 为什么单独一步而不是 sed：版本号有派生规则（versionCode），并且必须「恰好命中一处」；
 * 规则 + 守卫在 `build/android-version.ts` 里有单测，workflow 与本地跑的是同一份实现。
 *
 * 用法（release job / 本地打 APK 前）：
 *   pnpm --filter @walnut/mobile-app android:version
 */
const appRoot = resolve(import.meta.dirname, '..')
const buildGradlePath = resolve(appRoot, '../../infra/native/android/app/build.gradle')

const pkg = JSON.parse(readFileSync(resolve(appRoot, 'package.json'), 'utf8')) as {
  version: string
}
const androidVersion = computeAndroidVersion(pkg.version)
const before = readFileSync(buildGradlePath, 'utf8')
const after = patchAndroidBuildGradle(before, androidVersion)

if (after !== before) {
  writeFileSync(buildGradlePath, after)
}

console.log(
  `[android:version] versionName=${androidVersion.versionName} versionCode=${androidVersion.versionCode}`,
)
