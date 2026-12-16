<script lang="ts" setup>
import type { RoleModeType } from '@walnut/contract/role'
import type { RadioProps } from 'naive-ui'
import { useState } from '@walnut/client/hooks/core/useState'
import { RoleMode } from '@walnut/contract/role'
import { computed } from 'vue'
import { useForm } from '@/components/UI/Form'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'

defineOptions({
  name: 'TheHeaderDropdownSwitchRoleMode',
})

const { tr } = useAppFallbackI18n()

const userStoreProfile = useAppStoreUserProfile()
const userStoreAuth = useAppStoreUserAuth()

const { stateRef: formData } = useState<{ roleMode: RoleModeType }>({
  roleMode: userStoreProfile.profile.roleMode ?? RoleMode.SWITCH,
})

// 语言切换后选项文案需同步更新
const roleModeOptions = computed(() => [
  {
    label: tr(
      'app.base.roleMode.switchable',
      '单角色切换（一次只使用当前角色）',
      'Switchable (use current role only)',
    ),
    value: RoleMode.SWITCH,
  },
  {
    label: tr(
      'app.base.roleMode.combinable',
      '多角色合并（合并所有角色的权限）',
      'Combinable (combine permissions of all roles)',
    ),
    value: RoleMode.COMBINE,
  },
])

const [register, { onOpen: openModal }] = useForm<typeof formData.value>({
  showFeedback: false,
  xGap: 0,
  size: 'small',
  dialogPreset: 'modal',
  dialogProps: {
    width: '40%',
    closable: true,
    autoFocus: false,
    fullscreen: false,
    maskClosable: false,
    title: computed(() => tr('app.base.switchRoleMode', '切换角色模式', 'Switch Role Mode')),
    onYes: async (_, done) => {
      if (formData.value.roleMode === userStoreProfile.profile.roleMode) {
        done()
        return
      }

      const targetMode = formData.value.roleMode
      const { confirmed, inst } = await useAppConfirm(
        tr(
          'app.base.switchRoleMode.confirm',
          '确定要切换角色模式吗？切换后将刷新权限并重新连接。',
          'Switch role mode? Permissions will be refreshed and the connection re-established.',
        ),
        { maskClosable: false },
      )
      if (confirmed) {
        try {
          // 顺序由 store 收口：先断本页 socket，再发 PATCH，最后刷新 AT/权限并重连
          await userStoreAuth.SwitchRoleMode(targetMode)
          useAppMsgSuccess()
        } finally {
          done()
        }
      } else {
        inst.destroy()
        done()
      }
    },
    onNo: (close) => {
      close()
    },
  },
  schemas: [
    {
      type: 'Base:Radio',
      formProp: {
        path: 'roleMode',
      },
      componentProp: {
        // Form schema 在模板里 v-bind 时由响应式代理自动解包 computed
        options: roleModeOptions as unknown as RadioProps[],
      },
    },
  ],
})

function onOpen() {
  // 每次打开同步服务端当前值（切换成功后会刷新 profile）
  formData.value.roleMode = userStoreProfile.profile.roleMode ?? RoleMode.SWITCH
  openModal()
}

defineExpose({ onOpen })
</script>

<template>
  <!-- data-testid：角色模式切换弹窗容器 -->
  <div data-testid="role-mode-switch-modal">
    <!-- @vue-generic {typeof formData.value} -->
    <WForm :model="formData" @hook="register" />
  </div>
</template>
