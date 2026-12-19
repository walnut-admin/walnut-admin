import type { SystemMenu, SystemMenuTree, SystemMenuTreeResponse } from '@walnut/api-types'
import type { TreeNodeItem } from 'easy-fns-ts'
import { formatTree } from 'easy-fns-ts'
import { computed, onMounted, ref } from 'vue'
import { getMenuTreeAPI } from '@/api/system/menu'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import { isMenuTreePermissionError, loadMenuTree } from './menu-tree'

export function useMenuTree() {
  const { t } = useAppI18n()
  const userStoreProfile = useAppStoreUserProfile()
  const userStorePermission = useAppStoreUserPermission()

  // 真源是 @walnut/api-types 生成别名（server SysMenuDTOTree 自带递归 children）
  const menuDataRef = ref<SystemMenuTree[]>([])
  const treeSelectDataRef = ref<SystemMenuTree[]>([])
  const menuActiveNamesOptions = ref<Pick<SystemMenu, 'title' | 'name'>[]>([])
  const loading = ref(false)
  const error = ref<unknown>(null)

  const getLeftMenu = computed((): TreeNodeItem<SystemMenuTree>[] => {
    return formatTree<SystemMenuTree>(menuDataRef.value, (node) => ({
      ...node,
      title: node.title ? t(node.title) : node.title,
    }))
  })

  const getTreeSelect = computed((): TreeNodeItem<SystemMenuTree>[] => {
    return formatTree<SystemMenuTree>(treeSelectDataRef.value, (node) => ({
      ...node,
      title: node.title ? t(node.title) : node.title,
    }))
  })

  function clear() {
    menuDataRef.value = []
    treeSelectDataRef.value = []
    menuActiveNamesOptions.value = []
  }

  function apply(res: SystemMenuTreeResponse) {
    menuDataRef.value = res.fullTree
    treeSelectDataRef.value = res.treeWithoutTypeElement
    menuActiveNamesOptions.value = res.menuActiveNamesOptions
  }

  const onInit = async () => {
    error.value = null
    loading.value = true
    try {
      await loadMenuTree({
        shouldSkip: () =>
          isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
        fetchMenuTree: getMenuTreeAPI,
        clear,
        apply,
        onError: (err) => {
          // 40105 是权限漂移（菜单给了但 tree 端点对 visitor 关闭）的正常拒绝：空树即可，
          // 不记错误；其它失败保留 error 状态供页面/调试可见，也不向 onMounted 抛致命 rejection。
          if (!isMenuTreePermissionError(err)) {
            error.value = err
          }
        },
      })
    } finally {
      loading.value = false
    }
  }

  onMounted(onInit)

  return { getLeftMenu, getTreeSelect, menuActiveNamesOptions, loading, error, onInit }
}
