export interface ICompExtraCapsLockTooltipProps {
  /** 是否启用 CapsLock 提示（由调用方按输入框焦点 / 键盘状态传入）。 */
  lock?: boolean
  /**
   * 提示文案：包层不写 `$t`，由调用方传入翻译结果；不传时为空串。
   */
  tooltipText?: string
}
