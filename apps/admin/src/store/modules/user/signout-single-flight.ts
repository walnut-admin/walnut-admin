/**
 * 登出单飞闸：进行中的同一次登出共享一个 Promise，task 只执行一次；结束后（含失败）复位。
 * 并发来源：用户点退出时 `Signout()` 正在 `POST /auth/signout`，服务端撤销会话后通过 socket
 * 发 `FORCE_QUIT`、多标签广播、40102/40109/4012x 清理同时到达；旧实现会在这里再调一次
 * `Signout()`，对已撤销 RT 再发 signout 必然 40102。之后新的登出照常执行。
 */
export function createSignoutSingleFlight() {
  let active: Promise<void> | null = null

  return (task: () => Promise<void>): Promise<void> => {
    if (active !== null) return active

    active = (async () => {
      try {
        await task()
      } finally {
        active = null
      }
    })()

    return active
  }
}
