import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import process from 'node:process'

/**
 * 产出 P0 口径的 debug APK：`infra/native/android/app/build/outputs/apk/debug/app-debug.apk`。
 *
 * Gradle wrapper 的目录在 app 外（D6），所以不能用 `pnpm --filter` 的 cwd；
 * 这里显式切过去。JAVA_HOME / ANDROID_HOME 由「本机环境准备」一节设置。
 */
const androidRoot = resolve(import.meta.dirname, '../../../infra/native/android')
const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew'

const child = spawn(gradlew, ['assembleDebug'], {
  cwd: androidRoot,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

child.on('error', (error) => {
  console.error('[android:assemble] Gradle 启动失败：', error)
  process.exit(1)
})

child.on('exit', (code) => {
  process.exit(code ?? 0)
})
