/**
 * 纯展示版：倒计时状态由外部传入（`countdownText`），自己不读持久化 / i18n。
 *
 * admin 的 `UI/ButtonRetry/index.vue` 保留倒计时包装（`useCountdownStorage` 是宿主能力）；
 * 本组件只负责「有倒计时文案时禁用按钮」这一展示契约。
 */
export interface ICompUIButtonRetryPresentationalProps {
  countdownText?: string
}
