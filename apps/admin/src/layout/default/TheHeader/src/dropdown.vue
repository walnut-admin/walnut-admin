<script lang="tsx" setup>
import type { DropdownMixedOption } from '@/types/naive'
// TODO 111
import WIcon from '@walnut/ui/components/Icon/index'
import { computed, useTemplateRef } from 'vue'
import { homepage, urls } from '@/const/package-info'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppI18n } from '@/locales/index'
import { AppRouter, useAppRoute, useAppRouterPush } from '@/router/index'

import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'

import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import { openExternalLink } from '@/utils/window/open'
import WAvatar from '@/views/me/components/avatar.vue'
import SwitchRole from './switchRole.vue'
import SwitchRoleMode from './switchRoleMode.vue'
import { isUserCenterRouteName, resolveUserCenterRouteName } from './user-center-route'

const { t } = useAppI18n()
const { tr } = useAppFallbackI18n()
const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()
const userStoreAuth = useAppStoreUserAuth()
const route = useAppRoute()

const switchRoleRef = useTemplateRef('switchRoleRef')
const switchRoleModeRef = useTemplateRef('switchRoleModeRef')

/** 权限路由在登录后动态注册：读取当前路由名让目标在路由变化后重新解析。 */
const userCenterRouteName = computed(() => {
  void route.name
  return resolveUserCenterRouteName((name) => AppRouter.hasRoute(name))
})

const onUserCenterRoute = computed(() => isUserCenterRouteName(route.name))

const readOnlyVisitor = computed(() =>
  isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
)

const dropdownOptions = computed<DropdownMixedOption[]>(() => [
  {
    key: '1',
    label: t('desc.about.info.doc'),
    icon: () => <WIcon icon="mdi:file-document"></WIcon>,
  },

  {
    key: '2',
    label: t('desc.about.info.code'),
    icon: () => <WIcon icon="ant-design:github-outlined"></WIcon>,
  },

  {
    key: '3',
    // data-testid：角色切换旅程从页头菜单点开切换弹窗（文案来自语言包，testid 落在 label 内）
    label: () => <span data-testid="header-switch-role-item">{t('app.base.switchRole')}</span>,
    icon: () => <WIcon icon="ant-design:user-switch-outlined"></WIcon>,
    show: userStoreProfile.getCurrentRoleModeIsSwitchable,
  },

  {
    key: '4',
    label: () => (
      <span data-testid="header-switch-role-mode-item">
        {tr('app.base.switchRoleMode', '切换角色模式', 'Switch Role Mode')}
      </span>
    ),
    icon: () => <WIcon icon="ant-design:swap-outlined"></WIcon>,
    show: !readOnlyVisitor.value,
  },

  {
    type: 'divider',
  },

  {
    key: '98',
    label: t('app.user.center'),
    icon: () => <WIcon icon="ant-design:profile-outlined"></WIcon>,
    show: userCenterRouteName.value !== null,
  },
  {
    key: '99',
    label: t('app.user.signout'),
    icon: () => <WIcon icon="ant-design:logout-outlined"></WIcon>,
  },
])

// n-dropdown 直接调用 onSelect prop（`call(onSelect, key, node)`）⇒ 用错误边界接住 rejection
const onSelect = withErrorBoundary('onSelect', async (val: string) => {
  if (val === '1') openExternalLink(urls.doc)

  if (val === '2') openExternalLink(homepage)

  if (val === '3') switchRoleRef.value?.onOpen()

  if (val === '4') switchRoleModeRef.value?.onOpen()

  if (val === '98') {
    const target = userCenterRouteName.value
    if (target !== null) await useAppRouterPush({ name: target })
  }

  if (val === '99') {
    const { confirmed } = await useAppConfirm(t('app.user.signout.warning'))

    if (confirmed) await userStoreAuth.Signout()
  }
})
</script>

<template>
  <n-dropdown trigger="hover" size="medium" :options="dropdownOptions" @select="onSelect">
    <div class="hstack items-center justify-center" data-testid="header-user-dropdown">
      <WAvatar v-if="!onUserCenterRoute" :size="2" />

      <div class="my-auto pl-1 text-base font-semibold">
        {{ userStoreProfile.getDisplayName }}
      </div>
    </div>
  </n-dropdown>

  <SwitchRole ref="switchRoleRef" />
  <SwitchRoleMode ref="switchRoleModeRef" />
</template>
