/**
 * 扫码取图接缝（M2）。
 *
 * 页面只依赖本接口：单测注入假实现即可覆盖「相机权限被拒 / 用户取消 / 取图失败」，
 * 不依赖真实相机。运行期实现在 `camera-scanner.ts`（@capacitor/camera）。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §7.5 M2
 */

export type QrCaptureSource = 'camera' | 'photos'

export type QrCaptureResult =
  | { status: 'captured'; imageUrl: string }
  | { status: 'cancelled' }
  | { status: 'permission-denied'; source: QrCaptureSource }
  | { status: 'unavailable'; reason: string }

export interface QrScanner {
  capture: (source: QrCaptureSource) => Promise<QrCaptureResult>
}
