import type { QrCaptureResult, QrCaptureSource, QrScanner } from './scanner'
import { Camera, CameraErrorCode, MediaTypeSelection } from '@capacitor/camera'
import { Capacitor } from '@capacitor/core'

/**
 * `@capacitor/camera` 适配（M2）：拍照 / 相册取图 → 图片 URL，QR 解码交给 `decode.ts`。
 *
 * 相机源：原生端先 check / request `camera` 权限，拒绝时返回 `permission-denied`
 * （页面据此提示并提供「从相册选择」兜底）；Web 端由浏览器自己的权限流程处理。
 * 相册源：直接走系统 picker（Android 13+ 的 photo picker 不强制 READ_MEDIA_IMAGES），
 * 插件抛 `GalleryPermissionDenied` 时同样返回 `permission-denied`。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §7.5 M2
 */

interface CameraPermissionSnapshot {
  camera: string
  photos: string
}

interface MediaResultLike {
  /** 裸 base64（480px 缩略图）；优先用 `webPath` 的全尺寸图，识别率更高 */
  thumbnail?: string
  /** Capacitor 本地服务 URL（与 WebView 同源，可安全喂给 canvas） */
  webPath?: string
}

interface MediaResultsLike {
  results?: MediaResultLike[]
}

interface TakePhotoInput {
  quality?: number
  targetWidth?: number
  targetHeight?: number
  correctOrientation?: boolean
  saveToGallery?: boolean
}

interface ChooseFromGalleryInput {
  mediaType?: MediaTypeSelection
  allowMultipleSelection?: boolean
}

/** 只声明用到的能力，便于单测注入假相机（不构造完整 CameraPlugin）。 */
export interface CameraPort {
  checkPermissions: () => Promise<CameraPermissionSnapshot>
  requestPermissions: (permissions?: {
    permissions: ('camera' | 'photos')[]
  }) => Promise<CameraPermissionSnapshot>
  takePhoto: (options: TakePhotoInput) => Promise<MediaResultLike>
  chooseFromGallery: (options: ChooseFromGalleryInput) => Promise<MediaResultsLike>
}

export interface CameraQrScannerOptions {
  camera?: CameraPort
  /** 单测注入；默认按 Capacitor 平台判断（Web 不预检权限）。 */
  isNative?: () => boolean
}

const CAMERA_CAPTURE_OPTIONS: TakePhotoInput = {
  // 1600px 与 decode 的封顶一致：足够识别二维码，又避免把 12MP 原图塞进 canvas。
  quality: 92,
  targetWidth: 1600,
  targetHeight: 1600,
  correctOrientation: true,
  saveToGallery: false,
}

function isPermissionGranted(state: string): boolean {
  return state === 'granted' || state === 'limited'
}

function readErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined

  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isUserCancelled(error: unknown): boolean {
  if (readErrorCode(error) === CameraErrorCode.TakePhotoCancelled) return true
  return /cancel/i.test(readErrorMessage(error))
}

function isPermissionDenied(error: unknown): boolean {
  const code = readErrorCode(error)
  return (
    code === CameraErrorCode.CameraPermissionDenied ||
    code === CameraErrorCode.GalleryPermissionDenied ||
    /permission/i.test(readErrorMessage(error))
  )
}

/**
 * 取可解码的图片 URL：优先 `webPath`（插件按 targetWidth 缩好的全图，与 WebView 同源），
 * 缺失时回落到 480px 的 base64 缩略图（裸 base64 → data URL）。
 */
export function toQrImageUrl(result: MediaResultLike): string | null {
  if (typeof result.webPath === 'string' && result.webPath !== '') {
    return result.webPath
  }

  const { thumbnail } = result
  if (typeof thumbnail !== 'string' || thumbnail.trim() === '') {
    return null
  }

  const value = thumbnail.trim()
  return value.startsWith('data:') ? value : `data:image/jpeg;base64,${value}`
}

export function createCameraQrScanner(options: CameraQrScannerOptions = {}): QrScanner {
  const camera = options.camera ?? (Camera as unknown as CameraPort)
  const isNative = options.isNative ?? (() => Capacitor.isNativePlatform())

  async function captureFromCamera(): Promise<QrCaptureResult> {
    if (isNative()) {
      try {
        const checked = await camera.checkPermissions()
        const status = isPermissionGranted(checked.camera)
          ? checked
          : await camera.requestPermissions({ permissions: ['camera'] })

        if (!isPermissionGranted(status.camera)) {
          return { status: 'permission-denied', source: 'camera' }
        }
      } catch (error) {
        if (isPermissionDenied(error)) {
          return { status: 'permission-denied', source: 'camera' }
        }
        return { status: 'unavailable', reason: readErrorMessage(error) }
      }
    }

    try {
      const result = await camera.takePhoto(CAMERA_CAPTURE_OPTIONS)
      const imageUrl = toQrImageUrl(result)

      return imageUrl === null
        ? { status: 'unavailable', reason: 'camera returned no image data' }
        : { status: 'captured', imageUrl }
    } catch (error) {
      if (isUserCancelled(error)) return { status: 'cancelled' }
      if (isPermissionDenied(error)) return { status: 'permission-denied', source: 'camera' }
      return { status: 'unavailable', reason: readErrorMessage(error) }
    }
  }

  async function captureFromPhotos(): Promise<QrCaptureResult> {
    try {
      const result = await camera.chooseFromGallery({
        mediaType: MediaTypeSelection.Photo,
        allowMultipleSelection: false,
      })
      const first = result.results?.[0]
      const imageUrl = first === undefined ? null : toQrImageUrl(first)

      if (imageUrl === null) {
        // 取消选择时插件可能返回空列表而不是 reject。
        return { status: 'cancelled' }
      }

      return { status: 'captured', imageUrl }
    } catch (error) {
      if (isUserCancelled(error)) return { status: 'cancelled' }
      if (isPermissionDenied(error)) return { status: 'permission-denied', source: 'photos' }
      return { status: 'unavailable', reason: readErrorMessage(error) }
    }
  }

  return {
    capture(source: QrCaptureSource): Promise<QrCaptureResult> {
      return source === 'photos' ? captureFromPhotos() : captureFromCamera()
    },
  }
}
