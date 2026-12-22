import type { IActionType } from '@walnut/types/universal'

/**
 * 只有 `create` / `update` 会走接口提交；`detail` 永远只读。
 * `onReadAndOpenUpdateForm` 在表单有 `descriptionProps` 时打开的正是 `detail`；
 * 兜底防止任何路径把 detail 当作 update 调用（`baseAPI.detail` 并不存在）。
 */
export function isCrudSubmittableAction(
  actionType: IActionType,
): actionType is 'create' | 'update' {
  return actionType === 'create' || actionType === 'update'
}

/**
 * CRUD 对话框默认确认/取消按钮的开关：`detail` 强制关闭（历史视图只配
 * `descriptionProps` 却忘 `defaultButton:false`，只读抽屉仍显示可点的 Yes/No）；
 * 其余模式保留调用方配置（`undefined` 沿用 WDrawer/WModal 默认值 true）。
 */
export function resolveCrudDefaultButton(
  actionType: IActionType,
  configured: boolean | undefined,
): boolean | undefined {
  return actionType === 'detail' ? false : configured
}
