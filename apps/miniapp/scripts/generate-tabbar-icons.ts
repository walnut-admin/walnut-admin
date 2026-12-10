/**
 * tabBar 图标生成器（81×81 PNG，普通 / 选中各一套）。
 *
 * 任务的来源与口径见 MIGRATION-DECISIONS.md 的 D19/D20：Batch 3 曾选择「纯文字 tab」，
 * 现在需要补图标资源。仓库不引入图形依赖，这里用纯 Node（内置 zlib）画简单几何图形并
 * 手写最小 PNG 编码：超采样 4×4 得到抗锯齿的 alpha，颜色取主题灰与 Wot UI 主色。
 *
 * 生成物提交到 `src/static/tabbar/`，由 weapp-vite 的静态资产复制规则（srcRoot 下
 * png 默认复制）发射到 `dist/static/tabbar/`，app.json 的 iconPath 用相对路径引用。
 *
 * 单独可跑：`pnpm --filter @walnut/miniapp generate:tabbar-icons`。
 * 只在图标形状/颜色变化时需要重跑，产物是二进制，不要手改。
 */
import { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { deflateSync } from 'node:zlib'

const SIZE = 81
/** 4×4 子采样：81px 图标足够平滑，计算量可以忽略。 */
const SUPERSAMPLE = 4
const OUTPUT_DIR = path.resolve(import.meta.dirname, '..', 'src', 'static', 'tabbar')

/** 普通态：与 app.json 的 tabBar.color / Wot UI 辅助文字灰一致。 */
const COLOR_NORMAL = [0x64, 0x74, 0x8b] as const
/** 选中态：Wot UI 主色（--wot-blue-6 #1C64FD）。 */
const COLOR_ACTIVE = [0x1c, 0x64, 0xfd] as const

interface Point {
  x: number
  y: number
}
type Shape = (x: number, y: number) => boolean

function circle(cx: number, cy: number, radius: number): Shape {
  return (x, y) => Math.hypot(x - cx, y - cy) <= radius
}

/** 圆角矩形：`radius` 取 0 就是直角矩形。 */
function roundedRect(cx: number, cy: number, width: number, height: number, radius: number): Shape {
  const halfW = width / 2
  const halfH = height / 2
  const innerW = Math.max(halfW - radius, 0)
  const innerH = Math.max(halfH - radius, 0)
  return (x, y) => {
    const qx = Math.max(Math.abs(x - cx) - innerW, 0)
    const qy = Math.max(Math.abs(y - cy) - innerH, 0)
    return Math.hypot(qx, qy) <= radius
  }
}

/** 凸多边形（三角形也走这里），按半平面同侧判断。 */
function convexPolygon(points: readonly Point[]): Shape {
  return (x, y) => {
    let sign = 0
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index]!
      const next = points[(index + 1) % points.length]!
      const cross = (next.x - current.x) * (y - current.y) - (next.y - current.y) * (x - current.x)
      if (cross === 0) continue
      const currentSign = cross > 0 ? 1 : -1
      if (sign === 0) sign = currentSign
      else if (sign !== currentSign) return false
    }
    return true
  }
}

function union(...shapes: Shape[]): Shape {
  return (x, y) => shapes.some((shape) => shape(x, y))
}

function subtract(base: Shape, cut: Shape): Shape {
  return (x, y) => base(x, y) && !cut(x, y)
}

/** 首页：屋顶三角 + 屋身 + 门洞（门洞透出 tabBar 背景色）。 */
const homeIcon = subtract(
  union(
    convexPolygon([
      { x: 40.5, y: 12 },
      { x: 71, y: 37 },
      { x: 10, y: 37 },
    ]),
    roundedRect(40.5, 52.5, 44, 37, 4),
  ),
  roundedRect(40.5, 58, 14, 24, 3),
)

/** 组件：2×2 圆角方块，留出均匀间距。 */
const componentsIcon = union(
  roundedRect(25, 25, 26, 26, 6),
  roundedRect(56, 25, 26, 26, 6),
  roundedRect(25, 56, 26, 26, 6),
  roundedRect(56, 56, 26, 26, 6),
)

/** 我的：头部圆 + 肩部圆角矩形。 */
const profileIcon = union(circle(40.5, 26.5, 13.5), roundedRect(40.5, 60, 46, 27, 13.5))

const ICONS: readonly { name: string; shape: Shape }[] = [
  { name: 'home', shape: homeIcon },
  { name: 'components', shape: componentsIcon },
  { name: 'profile', shape: profileIcon },
]

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuffer, Buffer.from(data)])
  const out = Buffer.alloc(data.length + 12)
  // 长度字段只算 data（不含 4 字节 type）；CRC 覆盖 type + data。
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

function encodePng(rgba: Uint8Array): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(SIZE, 0)
  ihdr.writeUInt32BE(SIZE, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  // 10..12 = compression / filter / interlace，全部为 0，Buffer.alloc 已初始化。

  // 每行前加一个 filter 类型字节（0 = None）。
  const stride = SIZE * 4
  const raw = Buffer.alloc((stride + 1) * SIZE)
  for (let row = 0; row < SIZE; row += 1) {
    const start = row * (stride + 1)
    raw[start] = 0
    Buffer.from(rgba.buffer, rgba.byteOffset + row * stride, stride).copy(raw, start + 1)
  }

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', new Uint8Array(0)),
  ])
}

function rasterize(shape: Shape, color: readonly [number, number, number]): Uint8Array {
  const rgba = new Uint8Array(SIZE * SIZE * 4)
  const samples = SUPERSAMPLE * SUPERSAMPLE
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      let hits = 0
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          if (shape(x + (sx + 0.5) / SUPERSAMPLE, y + (sy + 0.5) / SUPERSAMPLE)) {
            hits += 1
          }
        }
      }
      const offset = (y * SIZE + x) * 4
      rgba[offset] = color[0]
      rgba[offset + 1] = color[1]
      rgba[offset + 2] = color[2]
      rgba[offset + 3] = Math.round((hits / samples) * 255)
    }
  }
  return rgba
}

mkdirSync(OUTPUT_DIR, { recursive: true })

for (const { name, shape } of ICONS) {
  for (const [suffix, color] of [
    ['', COLOR_NORMAL],
    ['-active', COLOR_ACTIVE],
  ] as const) {
    const file = path.join(OUTPUT_DIR, `${name}${suffix}.png`)
    writeFileSync(file, encodePng(rasterize(shape, color)))
    console.log(`[miniapp:icons] ${path.relative(process.cwd(), file)}`)
  }
}
