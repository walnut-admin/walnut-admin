import qs from 'qs'

/**
 * Query 参数序列化（签名原文与真实请求必须共用这一份实现）。
 *
 * 默认数组用逗号连接：`['a', 'b'] => 'a,b'`（与 `core/config.ts` 的 axios
 * `paramsSerializer` 同一口径；`store/modules/app/app-security.ts` 构造签名原文时也用它）。
 */
export function AxiosQsParamsSerializer(params: any) {
  return qs.stringify(params, { arrayFormat: 'comma' })
}
