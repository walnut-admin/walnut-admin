<script lang="ts" setup>
import type {
  IWalnutAdminSseClientData,
  IWalnutAdminSseEvents,
  IWalnutAdminSseOAuthPayload,
} from '@walnut/contract/sse'
import type { Recordable } from 'easy-fns-ts'
import { useEventListener } from '@vueuse/core'
import { openOAuthWindow } from '@walnut/client/browser/window/open'
import { AuthRoutes } from '@walnut/contract'
import { WalnutAdminSseEvents } from '@walnut/contract/sse'
import { computed, onUnmounted } from 'vue'
import { getGiteeURIAPI, getGitHubURIAPI } from '@/api/auth/third'
import { useAppEnvProxy } from '@/hooks/app/useAppEnv'
import { useAppMessage, useAppMsgError, useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppI18n } from '@/locales/index'
import { useAppStoreFingerprint } from '@/store/modules/app/app-fingerprint'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useGoogleOneTap } from '../hooks/useGoogleOneTap'
import { useAuthLoginCapabilityView } from '../useAuthLoginCapabilityView'

defineOptions({
  name: 'SharedOtherWayToSignin',
  defaultView: false,
})

const { t } = useAppI18n()
const userStoreAuth = useAppStoreUserAuth()
const { view: loginCapabilities } = useAuthLoginCapabilityView()
const appStoreFingerprint = useAppStoreFingerprint()
const { isReady, login } = useGoogleOneTap()

let childWindow: Window | null

const oauthSseEvents: Record<string, IWalnutAdminSseEvents | undefined> = {
  gitee: WalnutAdminSseEvents.OAUTH_GITEE,
  github: WalnutAdminSseEvents.OAUTH_GITHUB,
}

/** OAuth SSE 通道（contract 常量到静态段，`:fp` 指纹由调用处拼接） */
const oauthSseRoutes: Record<string, string | undefined> = {
  gitee: AuthRoutes.OAUTH_GITEE_SSE,
  github: AuthRoutes.OAUTH_GITHUB_SSE,
}

const iconArr = computed(() =>
  [
    {
      key: 'github',
      icon: 'ant-design:github-outlined',
      title: t('app.auth.other.github'),
      show: loginCapabilities.value.github,
    },
    {
      key: 'gitee',
      icon: 'simple-icons:gitee',
      title: t('app.auth.other.gitee'),
      show: loginCapabilities.value.gitee,
    },
    {
      key: 'google',
      icon: 'simple-icons:google',
      title: t('app.auth.other.google'),
      show: loginCapabilities.value.google,
    },
  ].filter((i) => i.show ?? true),
)

async function onOAuth(type: string) {
  userStoreAuth.setLoading(true)

  const api: Recordable = {
    gitee: getGiteeURIAPI,
    github: getGitHubURIAPI,
  }

  const res = await api[type]()

  childWindow = openOAuthWindow(res)!

  const { httpUrl } = useAppEnvProxy()

  const sseRoute = oauthSseRoutes[type]
  if (sseRoute === undefined) return

  const eventSource = new EventSource(
    `${httpUrl}${sseRoute}/${appStoreFingerprint.getFingerprint}`,
    { withCredentials: true },
  )

  eventSource.onmessage = async ({ data }) => {
    try {
      const res: IWalnutAdminSseClientData<IWalnutAdminSseOAuthPayload> = JSON.parse(data)

      if (res.success) {
        if (res.data.event === oauthSseEvents[type]) {
          useAppMsgSuccess(t('app.oauth.success'))
          await userStoreAuth.ExecuteCoreFnAfterAuth(
            res.data.accessToken,
            res.data.sessionKey,
            res.data.sessionExportKey,
          )
        }

        eventSource.close()
      } else {
        eventSource.close()
        childWindow?.close()
        useAppMsgError(res.message)
      }
    } catch (error) {
      console.log(error)
    } finally {
      userStoreAuth.setLoading(false)
    }
  }

  const id = setInterval(() => {
    if (childWindow && childWindow.closed) {
      userStoreAuth.setLoading(false)
      eventSource.close()
      clearInterval(id)
    }
  }, 200)
}

async function onClick(key: string) {
  if (['wechat', 'alipay', 'qq'].includes(key)) {
    useAppMessage().warning(t('app.base.wip'))
    return
  }

  if (key === 'google' && isReady.value) {
    userStoreAuth.setLoading(true)
    login()
    return
  }

  onOAuth(key)
}

useEventListener('beforeunload', () => {
  childWindow?.close()
})
onUnmounted(() => {
  childWindow?.close()
})
</script>

<template>
  <div v-if="iconArr.length > 0">
    <WTransition appear group>
      <n-divider class="text-xs">
        {{ t('app.auth.other') }}
      </n-divider>

      <div class="w-full hstack justify-evenly children:cursor-pointer hover:children:text-primary">
        <span v-for="item in iconArr" :key="item.key" :title="item.title">
          <WIconButton
            :button-props="{
              text: true,
              disabled: userStoreAuth.getLoading,
              onClick: () => onClick(item.key),
            }"
            :icon-props="{ icon: item.icon, width: '20' }"
          />
        </span>
      </div>
    </WTransition>
  </div>
</template>

<style scoped>
.w-divider {
  margin: 12px 0 !important;
}
</style>
