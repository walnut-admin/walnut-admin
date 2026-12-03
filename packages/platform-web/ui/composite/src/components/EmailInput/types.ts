export interface ICompExtraEmailInputProps {
  disabled?: boolean
  /**
   * 占位文案：包层不写 `$t`，由调用方（schema / 模板）传入翻译结果；不传时为空串。
   */
  placeholderText?: string
}
