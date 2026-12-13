/**
 * 扫码取图接缝（微信原生扫码）。
 *
 * `wx.scanCode({ onlyFromCamera: false })` 打开微信自带的扫码界面：相机优先，
 * 界面里同时提供「从相册选择」入口，因此相册兜底由微信原生 UI 提供，不需要自己
 * 申请相机 / 相册权限，也不上传图片。这里只把 `success / fail` 归一成可注入的
 * 状态，页面与控制器不直接碰 `wx`。
 */

export type QrScanCaptureResult =
  | { status: 'success'; text: string }
  | { status: 'cancelled' }
  | { status: 'permission-denied'; message: string }
  | { status: 'unavailable'; message: string }

export interface QrScanner {
  scan: () => Promise<QrScanCaptureResult>
}

export const QR_PERMISSION_DENIED_MESSAGE =
  '相机权限未开启。可在系统设置中允许微信使用相机，或使用微信扫码界面的相册入口选择二维码截图。'

/** 把 `wx.scanCode` 的 `fail.errMsg` 归类；纯函数，单测直接覆盖。 */
export function classifyScanCodeFailure(errMsg: string): QrScanCaptureResult {
  const message = typeof errMsg === 'string' ? errMsg : ''
  const normalized = message.toLowerCase()

  if (normalized.includes('cancel')) {
    return { status: 'cancelled' }
  }

  if (
    normalized.includes('auth') ||
    normalized.includes('permission') ||
    normalized.includes('deny')
  ) {
    return { status: 'permission-denied', message: QR_PERMISSION_DENIED_MESSAGE }
  }

  return {
    status: 'unavailable',
    message: message ? `无法打开扫码界面（${message}）。` : '无法打开扫码界面，请稍后重试。',
  }
}

/** 运行期实现：只走微信原生扫码（相机 + 相册入口都在原生界面里）。 */
export function createWxQrScanner(): QrScanner {
  return {
    scan() {
      return new Promise<QrScanCaptureResult>((resolve) => {
        try {
          wx.scanCode({
            onlyFromCamera: false,
            scanType: ['qrCode'],
            success: (result) => {
              resolve({ status: 'success', text: result.result ?? '' })
            },
            fail: (error) => {
              resolve(classifyScanCodeFailure(error.errMsg))
            },
          })
        } catch (error) {
          resolve({
            status: 'unavailable',
            message: error instanceof Error ? error.message : '无法打开扫码界面，请稍后重试。',
          })
        }
      })
    },
  }
}
