export interface ICompExtraQRCodeProps {
  size?: number
  padding?: number
  url: string
  expireSeconds?: number
  success?: boolean
  /** 过期提示文案（由调用方传入，包层禁止 `$t`） */
  expiredText?: string
  /** 刷新按钮文案（由调用方传入） */
  refreshText?: string
  /** 成功态说明文案（由调用方传入） */
  successText?: string
}
