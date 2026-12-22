import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const viewSource = readFileSync(resolve(import.meta.dirname, '../index.vue'), 'utf8')
const drawerSource = readFileSync(
  resolve(import.meta.dirname, '../UserDetailDrawer/index.vue'),
  'utf8',
)

function actionBlock(startMarker: string, endMarker: string): string {
  const start = viewSource.indexOf(startMarker)
  expect(start, `index.vue 缺少 ${startMarker}`).toBeGreaterThanOrEqual(0)
  const end = viewSource.indexOf(endMarker, start + startMarker.length)
  expect(end, `index.vue 在 ${startMarker} 之后缺少 ${endMarker}`).toBeGreaterThan(start)
  return viewSource.slice(start, end)
}

describe('/system/user「查看」只读抽屉接线（回归 B-15）', () => {
  it('行内「详情」动作调用独立的只读处理器，不进入 CRUD 的 update 表单', () => {
    const detailBlock = actionBlock("_builtInType: 'detail'", "_builtInType: 'read'")
    expect(detailBlock).toContain("testId: 'user-detail-btn'")
    expect(detailBlock).toContain('onOpenUserDetail(')
    expect(detailBlock).not.toContain('onReadAndOpenUpdateForm')
  })

  it('编辑动作保留（testId user-edit-btn）并仍走 CRUD 的编辑/更新表单', () => {
    const editBlock = actionBlock("_builtInType: 'read'", "_builtInType: 'delete'")
    expect(editBlock).toContain("testId: 'user-edit-btn'")
    expect(editBlock).toContain('onReadAndOpenUpdateForm(')
  })

  it('onOpenUserDetail 只调 userAPI.read；整个页面不存在 userAPI.update 调用', () => {
    const start = viewSource.indexOf('async function onOpenUserDetail')
    expect(start).toBeGreaterThanOrEqual(0)
    const end = viewSource.indexOf('\n}\n', start)
    expect(end).toBeGreaterThan(start)
    const fnBody = viewSource.slice(start, end + 3)

    expect(fnBody).toContain('userAPI.read(')
    expect(fnBody).not.toContain('userAPI.update')
    expect(fnBody).not.toContain('.update(')
    expect(viewSource).not.toContain('userAPI.update')
  })

  it('crud 的 create/update 表单仍保持可编辑（不把 descriptionProps 挂到 formProps 上）', () => {
    expect(viewSource).not.toContain('descriptionProps')
    // 创建/编辑仍用 useCRUD 的 formProps + WForm；只读查看走独立抽屉
    expect(viewSource).toContain('<WCRUD @hook="register" />')
    expect(viewSource).toContain('<UserDetailDrawer')
    expect(viewSource).toContain('v-model:show="userDetailVisible"')
    expect(viewSource).toContain(':fields="userDetailFields"')
  })

  it('read / update 权限点仍分别配置（详情按 read、编辑按 update 通用映射）', () => {
    expect(viewSource).toContain('read: SystemPermissions.USER.READ')
    expect(viewSource).toContain('update: SystemPermissions.USER.UPDATE')
  })
})

describe('userDetailDrawer：只读、不可提交', () => {
  it('使用 WDrawer 且 default-button=false（无默认 No/Yes）', () => {
    expect(drawerSource).toContain(':default-button="false"')
    expect(drawerSource).toContain('<WDrawer')
  })

  it('没有输入控件 / 表单 / onYes 提交 / update 调用', () => {
    expect(drawerSource).not.toMatch(/<input\b/i)
    expect(drawerSource).not.toMatch(/<textarea\b/i)
    expect(drawerSource).not.toMatch(/<select\b/i)
    expect(drawerSource).not.toContain('<WForm')
    expect(drawerSource).not.toContain('onYes')
    expect(drawerSource).not.toContain('.update(')
    expect(drawerSource).not.toContain('userAPI')
  })
})
