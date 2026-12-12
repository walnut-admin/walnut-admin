import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import process from 'node:process'

/**
 * Android live reload 编排：先起 Vite dev server，再 `cap run android`。
 *
 * `server.url` **只经环境变量传给 Capacitor**（capacitor.config.ts 读 MOBILE_APP_SERVER_URL），
 * 不写进任何提交文件。模拟器里 10.0.2.2 是宿主机回环；真机用 `MOBILE_APP_DEV_HOST=<LAN IP>`。
 *
 * 用法：
 *   pnpm --filter @walnut/mobile-app dev:android
 *   MOBILE_APP_DEV_HOST=192.168.1.10 pnpm --filter @walnut/mobile-app dev:android
 */
const appRoot = resolve(import.meta.dirname, '..')
const viteBin = resolve(appRoot, 'node_modules/vite/bin/vite.js')
const capacitorBin = resolve(appRoot, 'node_modules/@capacitor/cli/bin/capacitor')

const port = Number(process.env.MOBILE_APP_DEV_PORT ?? 5173)
const devHost = process.env.MOBILE_APP_DEV_HOST ?? '10.0.2.2'
const localUrl = `http://127.0.0.1:${port}/`
const serverUrl = `http://${devHost}:${port}`
// 模拟器走 10.0.2.2（宿主回环），Vite 只绑回环即可；真机要给 LAN 地址，Vite 必须监听 0.0.0.0。
const bindHost = devHost === '10.0.2.2' ? '127.0.0.1' : '0.0.0.0'

const vite = spawn(
  process.execPath,
  [viteBin, '--host', bindHost, '--port', String(port), '--strictPort'],
  {
    cwd: appRoot,
    stdio: 'inherit',
    // APK 是 admin-mobile 壳；live reload 也必须是同一构建形态，否则 WebView 里
    // x-client-type 会变成 app，调试登录会被服务端按错误 realm 拒绝。显式 env 可覆盖。
    env: {
      ...process.env,
      VITE_MOBILE_APP_TARGET: process.env.VITE_MOBILE_APP_TARGET ?? 'admin-mobile',
    },
  },
)

function shutdown(code: number) {
  if (!vite.killed) {
    vite.kill()
  }
  process.exit(code)
}

vite.on('error', (error) => {
  console.error('[dev:android] Vite 启动失败：', error)
  shutdown(1)
})

async function waitForVite(timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    try {
      const response = await fetch(localUrl)
      if (response.ok) {
        return
      }
    } catch {
      // dev server 还没起来
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  throw new Error(`Vite dev server 在 ${timeoutMs}ms 内没有就绪：${localUrl}`)
}

try {
  await waitForVite()
  console.log(`[dev:android] Vite 就绪，Capacitor server.url = ${serverUrl}`)

  const cap = spawn(process.execPath, [capacitorBin, 'run', 'android'], {
    cwd: appRoot,
    stdio: 'inherit',
    env: { ...process.env, MOBILE_APP_SERVER_URL: serverUrl },
  })

  cap.on('error', (error) => {
    console.error('[dev:android] Capacitor 启动失败：', error)
    shutdown(1)
  })

  cap.on('exit', (code) => shutdown(code ?? 0))
} catch (error) {
  console.error('[dev:android]', error)
  shutdown(1)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
