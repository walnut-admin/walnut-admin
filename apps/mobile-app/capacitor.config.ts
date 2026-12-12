import type { CapacitorConfig } from '@capacitor/cli'
import process from 'node:process'

/**
 * `server.url` 只由 **命令环境** 注入（dev:android 脚本会设 `MOBILE_APP_SERVER_URL`），
 * 绝不写死进本文件：打包产物必须加载 `webDir` 里的静态资源，不能被 last-mile 调试地址污染。
 *
 * 安卓原生工程按 落 `infra/native/android`（Capacitor 对 app 外目录有摩擦时改下面这一行）。
 * M2 扫码：`@capacitor/camera` 没有 config 项，相机 / 相册权限声明在
 * `infra/native/android/app/src/main/AndroidManifest.xml`（CAMERA / READ_MEDIA_IMAGES /
 * READ_EXTERNAL_STORAGE maxSdk=32）；`cap sync` 只负责把插件注册进原生工程，不改这些权限。
 */
const devServerUrl = process.env.MOBILE_APP_SERVER_URL
/**
 * `androidScheme` 默认 https（Capacitor 9 的默认值）。本机后端是 http 时，https 页面里的
 * http 请求会按 mixed content 被拦；`allowMixedContent` 在本机实测仍被 WebView 拦下，
 * 所以本地调试壳同时把页面 scheme 降到 http（只经 build:android 的命令环境注入）。
 * release 构建不设这个变量，保持 https。
 */
const androidScheme = process.env.MOBILE_APP_ANDROID_SCHEME

const server = {
  ...(devServerUrl ? { url: devServerUrl, cleartext: true } : {}),
  ...(androidScheme ? { androidScheme } : {}),
}

const config: CapacitorConfig = {
  appId: 'com.walnut.mobile',
  appName: 'Walnut Mobile',
  webDir: 'dist',
  android: {
    path: '../../infra/native/android',
    // 仅本地调试壳用：本机后端是 http，WebView 会按 mixed content 拦。配合下面的
    // androidScheme=http 一起由 build:android 的命令环境打开；发布构建不设这个变量。
    allowMixedContent: process.env.MOBILE_APP_ALLOW_MIXED_CONTENT === 'true',
  },
  ...(Object.keys(server).length > 0 ? { server } : {}),
}

export default config
