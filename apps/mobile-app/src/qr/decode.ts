import jsQR from 'jsqr'

/**
 * 纯 JS QR 解码（M2）：相机 / 相册返回的图片先缩到可控尺寸，再交给 jsQR。
 *
 * 拆成三层，便于在没有真实相机的单测里覆盖边界：
 * 1. `fitQrFrame` —— 纯比例计算（最长边封顶）；
 * 2. `decodeQrPixels` —— 纯像素输入，返回二维码文本或 null；
 * 3. `loadQrImagePixels` / `decodeQrImageUrl` —— 浏览器 Image + canvas（仅运行期使用，可注入 loader）。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §7.5 M2
 */

/** 12MP 原图直接解码在低端 WebView 会卡住主线程；先等比缩到最长边 1600px。 */
export const QR_DECODE_MAX_SIDE = 1600

export interface QrPixelFrame {
  data: Uint8ClampedArray
  width: number
  height: number
}

export interface QrFrameSize {
  width: number
  height: number
}

/** 等比缩放到最长边不超过 `maxSide`；非法尺寸返回 0×0（调用方按解码失败处理）。 */
export function fitQrFrame(
  width: number,
  height: number,
  maxSide = QR_DECODE_MAX_SIDE,
): QrFrameSize {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 }
  }

  const limit = Number.isFinite(maxSide) && maxSide > 0 ? maxSide : QR_DECODE_MAX_SIDE
  const scale = Math.min(1, limit / Math.max(width, height))

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** 纯像素解码：`attemptBoth` 兼容深色底 / 反色二维码；空帧返回 null。 */
export function decodeQrPixels(frame: QrPixelFrame): string | null {
  if (frame.width <= 0 || frame.height <= 0 || frame.data.length < frame.width * frame.height * 4) {
    return null
  }

  const result = jsQR(frame.data, frame.width, frame.height, {
    inversionAttempts: 'attemptBoth',
  })

  return result === null ? null : result.data
}

/** 图片 URL → 像素的接缝；单测注入假 loader，运行期默认走浏览器 Image + canvas。 */
export type QrImageLoader = (imageUrl: string) => Promise<QrPixelFrame | null>

export async function loadQrImagePixels(
  imageUrl: string,
  maxSide = QR_DECODE_MAX_SIDE,
): Promise<QrPixelFrame | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null
  }

  const image = new Image()
  const loaded = new Promise<boolean>((resolve) => {
    image.onload = () => resolve(true)
    image.onerror = () => resolve(false)
  })

  image.src = imageUrl
  const ok = await loaded
  if (!ok) return null

  const naturalWidth = image.naturalWidth || image.width
  const naturalHeight = image.naturalHeight || image.height
  const size = fitQrFrame(naturalWidth, naturalHeight, maxSide)
  if (size.width === 0 || size.height === 0) return null

  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height

  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (context === null) return null

  context.drawImage(image, 0, 0, size.width, size.height)
  const imageData = context.getImageData(0, 0, size.width, size.height)

  return {
    data: imageData.data,
    width: imageData.width,
    height: imageData.height,
  }
}

/** 解码图片 URL（data: / blob: / Capacitor 本地服务）；loader 可注入（单测不依赖 DOM）。 */
export async function decodeQrImageUrl(
  imageUrl: string,
  options: { loadImage?: QrImageLoader; maxSide?: number } = {},
): Promise<string | null> {
  const loadImage = options.loadImage ?? loadQrImagePixels

  try {
    const frame = await loadImage(imageUrl)
    return frame === null ? null : decodeQrPixels(frame)
  } catch {
    // 图片损坏 / canvas 被系统回收：按识别失败处理，由页面提示重试。
    return null
  }
}
