import type { AxiosError } from 'axios'
import { isCancel } from 'axios'
import { useAppNotiError } from '@/hooks/component/useNoti'
import { AppI18n } from '@/locales/index'
import { useAppRouterPush } from '@/router/index'
import { layoutConst } from '@/router/routes/builtin'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'

export async function responseInterceptorsCatch(err: AxiosError) {
  if (err.message === 'Network Error') {
    // `'500'` 不是任何内置路由名（真实 name 是 layoutConst.serverError.name = 'App500'），
    // 旧写法会让网络错误静默停在原地。
    await useAppRouterPush({ name: layoutConst.serverError.name })
    return Promise.reject(err)
  }

  if (isCancel(err)) return Promise.reject(err)

  // TODO need to take a look
  // @ts-expect-error response
  const statusCode: number = err.response?.data.statusCode
  // @ts-expect-error response
  const msg: string = err.response?.data.detail?.message
  await checkReponseErrorStatus(statusCode, msg)

  return Promise.reject(err)
}

function responseError(msg: string) {
  useAppNotiError(AppI18n().global?.t(msg))
}

async function checkReponseErrorStatus(status?: number, msg?: string) {
  switch (status) {
    case 400:
      responseError(`${msg}`)
      break

    // 401: unauthorized
    case 401:
      {
        responseError('app.ajax.401')

        const userStoreAuth = useAppStoreUserAuth()

        await userStoreAuth.Signout()
      }
      break

    case 403:
      responseError('app.ajax.403')
      break

    // 404 not found
    case 404:
      responseError('app.ajax.404')
      break

    case 405:
      responseError('app.ajax.405')
      break

    case 408:
      responseError('app.ajax.408')
      break

    case 500:
      responseError('app.ajax.500')
      break

    case 501:
      responseError('app.ajax.501')
      break

    case 502:
      responseError('app.ajax.502')
      break

    case 503:
      responseError('app.ajax.503')
      break

    case 504:
      responseError('app.ajax.504')
      break

    case 505:
      responseError('app.ajax.505')
      break

    default:
      responseError('app.ajax.502')
      break
  }
}
