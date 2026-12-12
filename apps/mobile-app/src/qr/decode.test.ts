import { describe, expect, it } from 'vitest'
import { decodeQrImageUrl, decodeQrPixels, fitQrFrame, QR_DECODE_MAX_SIDE } from './decode'

function blankFrame(width: number, height: number) {
  return {
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
  }
}

describe('fitQrFrame', () => {
  it('最长边超过上限时等比缩放', () => {
    expect(fitQrFrame(3200, 1600)).toEqual({ width: 1600, height: 800 })
    expect(fitQrFrame(1200, 2400)).toEqual({ width: 800, height: 1600 })
  })

  it('未超过上限时保持原尺寸', () => {
    expect(fitQrFrame(800, 600)).toEqual({ width: 800, height: 600 })
    expect(fitQrFrame(1, 1)).toEqual({ width: 1, height: 1 })
  })

  it('非法尺寸返回 0×0；自定义上限生效', () => {
    expect(fitQrFrame(0, 100)).toEqual({ width: 0, height: 0 })
    expect(fitQrFrame(Number.NaN, 100)).toEqual({ width: 0, height: 0 })
    expect(fitQrFrame(400, 200, 100)).toEqual({ width: 100, height: 50 })
    expect(fitQrFrame(400, 200, Number.NaN)).toEqual({ width: 400, height: 200 })
    expect(QR_DECODE_MAX_SIDE).toBe(1600)
  })
})

describe('decodeQrPixels / decodeQrImageUrl（不依赖真实相机）', () => {
  it('空帧 / 像素长度不足返回 null', () => {
    expect(decodeQrPixels({ data: new Uint8ClampedArray(0), width: 0, height: 0 })).toBeNull()
    expect(decodeQrPixels(blankFrame(2, 2))).toBeNull()
    expect(decodeQrPixels({ data: new Uint8ClampedArray(4), width: 2, height: 2 })).toBeNull()
  })

  it('loader 返回 null / 抛错都收敛为解码失败', async () => {
    await expect(
      decodeQrImageUrl('data:image/jpeg;base64,AA', { loadImage: async () => null }),
    ).resolves.toBeNull()
    await expect(
      decodeQrImageUrl('data:image/jpeg;base64,AA', {
        loadImage: async () => {
          throw new Error('broken image')
        },
      }),
    ).resolves.toBeNull()
  })

  it('loader 返回空白像素时无二维码', async () => {
    await expect(
      decodeQrImageUrl('data:image/jpeg;base64,AA', { loadImage: async () => blankFrame(8, 8) }),
    ).resolves.toBeNull()
  })
})
