/**
 * @description open oauth window
 */
export function openOAuthWindow(url: string) {
  return window.open(
    url,
    '_blank',
    'height=900, width=600, top=0, left=0, toolbar=no, menubar=no, scrollbars=no, resizable=no, location=no, status=no',
  )
}
