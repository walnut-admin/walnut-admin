import type { CameraPort } from './camera-scanner'
import { CameraErrorCode } from '@capacitor/camera'
import { describe, expect, it, vi } from 'vitest'
import { createCameraQrScanner, toQrImageUrl } from './camera-scanner'

const GRANTED = { camera: 'granted', photos: 'granted' }

function cameraError(code: CameraErrorCode): Error {
  return Object.assign(new Error(code), { code })
}

function createCamera(overrides: Partial<CameraPort> = {}): CameraPort {
  return {
    checkPermissions: vi.fn(async () => GRANTED),
    requestPermissions: vi.fn(async () => GRANTED),
    takePhoto: vi.fn(async () => ({ thumbnail: 'ZmFrZQ==' })),
    chooseFromGallery: vi.fn(async () => ({ results: [{ thumbnail: 'ZmFrZQ==' }] })),
    ...overrides,
  }
}

describe('createCameraQrScanner · 相机', () => {
  it('原生端权限被拒 → permission-denied，且不再打开相机', async () => {
    const takePhoto = vi.fn(async () => ({ thumbnail: 'x' }))
    const camera = createCamera({
      checkPermissions: vi.fn(async () => ({ camera: 'prompt', photos: 'prompt' })),
      requestPermissions: vi.fn(async () => ({ camera: 'denied', photos: 'prompt' })),
      takePhoto,
    })
    const scanner = createCameraQrScanner({ camera, isNative: () => true })

    await expect(scanner.capture('camera')).resolves.toEqual({
      status: 'permission-denied',
      source: 'camera',
    })
    expect(camera.requestPermissions).toHaveBeenCalledWith({ permissions: ['camera'] })
    expect(takePhoto).not.toHaveBeenCalled()
  })

  it('已授权 → 拍照并把裸 base64 补成 data URL', async () => {
    const camera = createCamera()
    const scanner = createCameraQrScanner({ camera, isNative: () => true })

    await expect(scanner.capture('camera')).resolves.toEqual({
      status: 'captured',
      imageUrl: 'data:image/jpeg;base64,ZmFrZQ==',
    })
    expect(camera.checkPermissions).toHaveBeenCalledTimes(1)
    expect(camera.requestPermissions).not.toHaveBeenCalled()
    expect(camera.takePhoto).toHaveBeenCalledWith(
      expect.objectContaining({ targetWidth: 1600, targetHeight: 1600, saveToGallery: false }),
    )
  })

  it('web 端不预检权限（交给浏览器 / file input）', async () => {
    const camera = createCamera()
    const scanner = createCameraQrScanner({ camera, isNative: () => false })

    await expect(scanner.capture('camera')).resolves.toMatchObject({ status: 'captured' })
    expect(camera.checkPermissions).not.toHaveBeenCalled()
    expect(camera.requestPermissions).not.toHaveBeenCalled()
  })

  it('用户取消 / 权限异常 / 没有图片数据分别收敛', async () => {
    await expect(
      createCameraQrScanner({
        camera: createCamera({
          takePhoto: vi.fn(async () => {
            throw cameraError(CameraErrorCode.TakePhotoCancelled)
          }),
        }),
        isNative: () => true,
      }).capture('camera'),
    ).resolves.toEqual({ status: 'cancelled' })

    await expect(
      createCameraQrScanner({
        camera: createCamera({
          takePhoto: vi.fn(async () => {
            throw cameraError(CameraErrorCode.CameraPermissionDenied)
          }),
        }),
        isNative: () => true,
      }).capture('camera'),
    ).resolves.toEqual({ status: 'permission-denied', source: 'camera' })

    await expect(
      createCameraQrScanner({
        camera: createCamera({ takePhoto: vi.fn(async () => ({})) }),
        isNative: () => true,
      }).capture('camera'),
    ).resolves.toMatchObject({ status: 'unavailable' })
  })
})

describe('createCameraQrScanner · 相册兜底', () => {
  it('选择图片 → captured；空列表按取消处理', async () => {
    await expect(
      createCameraQrScanner({ camera: createCamera(), isNative: () => true }).capture('photos'),
    ).resolves.toEqual({
      status: 'captured',
      imageUrl: 'data:image/jpeg;base64,ZmFrZQ==',
    })

    await expect(
      createCameraQrScanner({
        camera: createCamera({ chooseFromGallery: vi.fn(async () => ({ results: [] })) }),
        isNative: () => true,
      }).capture('photos'),
    ).resolves.toEqual({ status: 'cancelled' })
  })

  it('相册权限被拒 → permission-denied（source=photos）', async () => {
    await expect(
      createCameraQrScanner({
        camera: createCamera({
          chooseFromGallery: vi.fn(async () => {
            throw cameraError(CameraErrorCode.GalleryPermissionDenied)
          }),
        }),
        isNative: () => true,
      }).capture('photos'),
    ).resolves.toEqual({ status: 'permission-denied', source: 'photos' })
  })

  it('优先 webPath 全图；没有时回落到 data URL 缩略图', () => {
    expect(
      toQrImageUrl({
        webPath: 'https://localhost/_capacitor_file_/tmp/photo.jpg',
        thumbnail: 'thumb',
      }),
    ).toBe('https://localhost/_capacitor_file_/tmp/photo.jpg')

    expect(toQrImageUrl({ thumbnail: 'data:image/png;base64,AAAA' })).toBe(
      'data:image/png;base64,AAAA',
    )
    expect(toQrImageUrl({ thumbnail: 'ZmFrZQ==' })).toBe('data:image/jpeg;base64,ZmFrZQ==')
    expect(toQrImageUrl({ thumbnail: '' })).toBeNull()
    expect(toQrImageUrl({})).toBeNull()
  })
})
