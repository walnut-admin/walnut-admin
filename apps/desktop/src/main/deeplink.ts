import process from 'node:process'
import { app } from 'electron'

/**
 * deep link：`walnut-admin://<path>?<query>`。
 *
 * 本批只做「单实例聚焦 + 记录日志」：协议 URL 的解析结果打到主进程日志，业务跳转
 * （如 `walnut-admin://task/42` → 站点路由）留到后续批次，届时由站点与壳协商路由表。
 *
 * Windows 下 protocol 启动的 URL 在 `process.argv` 里（首启）或 `second-instance` 的 argv
 * 里（已有实例）；macOS 走 `open-url`。三种入口都收敛到 {@link findDeepLink}。
 */
export const DEEP_LINK_PROTOCOL = 'walnut-admin'

/** 从 argv 里找出第一个 `walnut-admin://` 开头的参数；没有则返回 null。 */
export function findDeepLink(argv: readonly string[]): string | null {
  return argv.find((arg) => arg.startsWith(`${DEEP_LINK_PROTOCOL}://`)) ?? null
}

/**
 * 注册为协议默认客户端。
 *
 * 开发态（未打包）Windows 需要显式把 electron.exe 与本项目目录一起注册，否则系统会去启动
 * `electron.exe` 而不知道要跑哪个 app；打包态直接注册最终 exe 即可（P3 之后才真正生效）。
 */
export function registerProtocolClient(): void {
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL)
    return
  }
  app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL, process.execPath, [app.getAppPath()])
}

/** 记录并（将来）处理 deep link。本批的唯一行为是 focus 主窗 + 日志。 */
export function handleDeepLink(url: string, focusMainWindow: () => void): void {
  console.info(`[desktop] deep link 收到：${url}（本批仅聚焦主窗，业务跳转留后续批次）`)
  focusMainWindow()
}
