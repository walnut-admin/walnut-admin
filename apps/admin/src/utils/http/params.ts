import qs from 'qs'

/**
 * Query 参数序列化（签名原文与真实请求必须共用这一份实现）。
 *
 * 默认数组用逗号连接：`['a', 'b'] => 'a,b'`（与 `core/config.ts` 的 axios
 * `paramsSerializer` 同一口径；`store/modules/app/app-security.ts` 构造签名原文时也用它）。
 *
 * 放在叶子模块：`core/config.ts` 会 import `composeAdapters`（整张 adapter 链），而
 * `app-security.ts` 只需要这个纯函数 —— 从 config 导入会让 store 的模块图把 adapter
 * 链一起拉进来。
 */
export function AxiosQsParamsSerializer(params: any) {
  return qs.stringify(params, { arrayFormat: 'comma' })
}
