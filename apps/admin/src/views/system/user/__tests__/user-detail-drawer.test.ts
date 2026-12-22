import type { UserDetailModel } from '../user-detail'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { buildUserDetailFields } from '../user-detail'
import UserDetailDrawer from '../UserDetailDrawer/index.vue'

/**
 * 只读查看抽屉的组件测试：挂载真实 SFC，仅用最小替身替换包装层 WDrawer
 * （不引入完整 Naive UI / 应用依赖图）；断言 DOM 里只有只读字段，没有输入控件/按钮，
 * 手机号/邮箱只以脱敏值出现。
 */

vi.mock('@walnut/ui-composite/components/Drawer/index', async () => {
  const { defineComponent: defineStub, h: createVNode } = await import('vue')
  return {
    default: defineStub({
      name: 'WDrawerStub',
      props: {
        show: Boolean,
        title: String,
        loading: Boolean,
        defaultButton: { type: Boolean, default: true },
        closable: Boolean,
      },
      setup(props, { slots }) {
        return () =>
          props.show
            ? createVNode(
                'section',
                {
                  'data-testid': 'drawer-stub',
                  'data-title': props.title,
                  'data-default-button': String(props.defaultButton),
                  'data-loading': String(props.loading),
                  'data-closable': String(props.closable),
                },
                slots.default?.(),
              )
            : null
      },
    }),
  }
})

const LABELS: Record<string, string> = {
  'app.base.userName': '用户名',
  'app.base.nickName': '昵称',
  'table.user.roles': '用户角色',
  'table.user.deptId': '所属部门',
  'app.base.status': '状态',
  'app.base.enabled': '已启用',
  'app.base.disabled': '已禁用',
  'app.selfService.mfa.title': '二次验证（MFA）',
  'app.base.phoneNumber': '手机号码',
  'app.base.emailAddress': '邮箱地址',
  'app.base.description': '描述',
  'app.base.createdAt': '创建时间',
  'app.base.updatedAt': '更新时间',
  'app.base.none': '暂无',
}

function currentUser(): UserDetailModel {
  return {
    userName: 'alice',
    nickName: '爱丽丝',
    deptId: 'dept-1',
    status: true,
    mfaSetup: true,
    roles_list: [
      { roleName: 'admin' } as unknown as NonNullable<UserDetailModel['roles_list']>[number],
    ],
    phoneNumber: '13812345678',
    emailAddress: 'zhangsan@example.com',
    description: '值班管理员',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
  }
}

describe('userDetailDrawer（只读查看抽屉）', () => {
  let container: HTMLElement
  let app: ReturnType<typeof createApp> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    app?.unmount()
    app = null
    container.remove()
  })

  function mount(show = true, loading = false) {
    const state = reactive({
      show,
      loading,
      fields: buildUserDetailFields(currentUser(), {
        t: (key) => LABELS[key] ?? key,
        deptTree: [
          {
            id: 'dept-1',
            deptCode: 'dept-1',
            deptName: '研发部',
            leader: null,
            phone: null,
            email: null,
            sortOrder: 0,
            status: 'enabled' as const,
          },
        ],
      }),
      title: '详情 · 用户',
    })

    const Root = defineComponent({
      setup() {
        return () =>
          h(UserDetailDrawer, {
            show: state.show,
            title: state.title,
            fields: state.fields,
            loading: state.loading,
            'onUpdate:show': (value: boolean) => {
              state.show = value
            },
          })
      },
    })

    app = createApp(Root)
    app.mount(container)
    return state
  }

  it('展示只读字段（含脱敏手机号 / 邮箱），且没有输入控件或提交按钮', async () => {
    mount()
    await nextTick()

    const stub = container.querySelector<HTMLElement>('[data-testid="drawer-stub"]')
    expect(stub).not.toBeNull()
    expect(stub?.dataset.title).toBe('详情 · 用户')
    // WDrawer 默认 No/Yes 被关闭，且没有自定义 footerButtons
    expect(stub?.dataset.defaultButton).toBe('false')
    expect(stub?.dataset.closable).toBe('true')

    const fields = container.querySelector<HTMLElement>('[data-testid="user-detail-fields"]')
    expect(fields).not.toBeNull()
    expect(fields?.textContent).toContain('alice')
    expect(fields?.textContent).toContain('研发部')
    expect(fields?.textContent).toContain('admin')
    expect(fields?.textContent).toContain('已启用')
    expect(
      container.querySelector('[data-testid="user-detail-phoneNumber"]')?.textContent,
    ).toContain('138****5678')
    expect(
      container.querySelector('[data-testid="user-detail-emailAddress"]')?.textContent,
    ).toContain('z******n@example.com')

    const html = container.innerHTML
    expect(html).not.toContain('13812345678')
    expect(html).not.toContain('zhangsan@example.com')
    expect(html).not.toContain('zhangsan')

    // 只读：没有 form / input / textarea / select / button
    expect(container.querySelectorAll('form, input, textarea, select, button')).toHaveLength(0)
    // 也没有把 WForm 挂进来
    expect(html).not.toContain('n-form')
  })

  it('loading 透传给 WDrawer（读取中仍不可编辑/提交）', async () => {
    mount(true, true)
    await nextTick()
    expect(
      container.querySelector('[data-testid="drawer-stub"]')?.getAttribute('data-loading'),
    ).toBe('true')
    expect(container.querySelectorAll('input, textarea, select, button')).toHaveLength(0)
  })

  it('show=false 时不渲染内容（由父级 v-model:show 控制）', async () => {
    const state = mount(false)
    await nextTick()
    expect(container.querySelector('[data-testid="drawer-stub"]')).toBeNull()

    state.show = true
    await nextTick()
    expect(container.querySelector('[data-testid="drawer-stub"]')).not.toBeNull()
  })
})
