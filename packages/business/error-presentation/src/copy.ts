import type { ErrorPresentationCopy } from './types'

/** `messageKey` + 中文 fallback（toast / inline 用，无独立标题）。 */
export function messageCopy(messageKey: string, fallbackMessage: string): ErrorPresentationCopy {
  return { messageKey, fallbackMessage }
}

/** 页面 / 弹层文案：`<prefix>.title` + `<prefix>.message` 与对应中文 fallback。 */
export function pageCopy(
  prefix: string,
  fallbackTitle: string,
  fallbackMessage: string,
): ErrorPresentationCopy {
  return {
    titleKey: `${prefix}.title`,
    fallbackTitle,
    messageKey: `${prefix}.message`,
    fallbackMessage,
  }
}
