import type { AppMonitorUser } from '@walnut/api-types'
import { useEventListener } from '@vueuse/core'
import { useSharedDocumentVisibility } from '@walnut/client/hooks/vueuse/useDocumentVisibility'
import { AppRoutes, RequestHeaders } from '@walnut/contract'
import { watch } from 'vue'
import { useAppEnvProxy } from '@/hooks/app/useAppEnv'
import { AppRouter } from '@/router/index'
import { layoutConst } from '@/router/routes/builtin'

import { useAppStoreFingerprint } from '@/store/modules/app/app-fingerprint'
import { getAccessTokenValue } from '@/store/modules/user/access-token'
import { isDev } from '@/utils/constant/vue'

/**
 * @description 用户在线状态心跳（`POST /app/monitor/user/state`）
 *
 * payload 侧：未登录访客时 userId 为 null（生成 DTO 把 userId 标成必填 string，见 DESIGN-ISSUES），
 * 按 wire 事实放宽；该字段服务端现在只作兼容接收，身份一律以 AT 的验签结果为准。
 */
export function sendUserMonitorBeacon(
  data: Omit<Partial<AppMonitorUser>, 'userId'> & { userId?: string | null },
) {
  const { httpUrl } = useAppEnvProxy()

  // store 在用到时才解析：顶层取会把 store 拖进本模块的求值图（user-auth ↔ useMonitor 成环）
  const appStoreFingerprint = useAppStoreFingerprint()

  if (data.currentRouter === layoutConst.root.path) return

  // 只读：AT 就在持久化 ref 里（启动时 hydrate 过一次），卸载期同步读取不触发 I/O，
  // 因此 beforeunload 里也一定读得到（未登录 / 已登出时为 null ⇒ 匿名心跳，服务端照常更新 focus/left）
  const token = getAccessTokenValue()

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }

  if (token) headers[RequestHeaders.AUTHORIZATION] = `Bearer ${token}`

  void fetch(`${httpUrl}${AppRoutes.MONITOR_USER_STATE}`, {
    method: 'POST',
    // 与 sendBeacon 语义对齐：请求在页面卸载 / 销毁后仍会被发出
    keepalive: true,
    // sendBeacon 恒带 cookie（credentials mode = include），fetch 默认只同源带 —— 显式对齐
    credentials: 'include',
    headers,
    body: JSON.stringify({
      ...data,
      visitorId: appStoreFingerprint.getFingerprint,
    }),
  }).catch((error: unknown) => {
    if (isDev()) console.debug('[monitor] user state beacon failed', error)
  })
}

export function useAppUserMonitor() {
  const isVisible = useSharedDocumentVisibility()

  // route
  watch(
    () => AppRouter.currentRoute.value,
    (v) => {
      sendUserMonitorBeacon({
        currentRouter: v.fullPath,
        focus: true,
        left: false,
      })
    },
    {
      immediate: true,
    },
  )

  // hidden
  watch(
    () => isVisible.value,
    (v) => {
      sendUserMonitorBeacon({
        focus: v,
      })
    },
  )

  // close page
  useEventListener('beforeunload', () => {
    sendUserMonitorBeacon({
      left: true,
      focus: false,
    })
  })
}
