import { mainoutConst } from '@/router/routes/mainout'

/**
 * @description open external link safely
 * @link https://developer.mozilla.org/en-US/docs/Web/API/Window/open#noopener
 */
export function openExternalLink(url: string, safe = false, target: '_blank' | '_self' = '_blank') {
  if (safe) {
    window.open(
      `${mainoutConst.openExternal.path}?url=${url}`,
      target,
      'noopener=yes, noreferrer=yes',
    )
  } else {
    window.open(url, target, 'noopener=yes, noreferrer=yes')
  }
}
