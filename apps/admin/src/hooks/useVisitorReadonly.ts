import { computed } from 'vue'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'

/**
 * 页面级 visitor-only 只读门禁：隐私面端点挂 `@VisitorDeny`，但 visitor 权限串仍带
 * `:list` / `:read` —— 只看 `hasPermission` 会继续请求并收到 40105。页面在挂载表格 /
 * 调 API 前判定，visitorOnly 时跳过请求并展示受控只读提示。
 */
export function useVisitorReadonly() {
  const userStoreProfile = useAppStoreUserProfile()
  const userStorePermission = useAppStoreUserPermission()

  const visitorOnly = computed(() =>
    isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
  )

  return {
    visitorOnly,
    canAccess: computed(() => !visitorOnly.value),
  }
}
