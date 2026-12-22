import type { WTable } from '../types'

/**
 * 行内内置动作的权限串：`read` 字面量实际是「编辑」（文案/图标均如此），必须由
 * `auths.update` 把关，否则只有 read 权限的角色也能看到可提交表单；`detail` 才是
 * 只读查看（`auths.read`）。旧表未配置 update 时 read 回退到 read。
 */
export function getBuiltInActionAuth(
  type: 'create' | 'read' | 'detail',
  auths: WTable.Auths | undefined,
): string | undefined {
  if (type === 'detail') return auths?.read
  if (type === 'read') return auths?.update ?? auths?.read
  return auths?.create
}
