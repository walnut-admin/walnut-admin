import type { SystemDeptTree, SystemUser } from '@walnut/api-types'
import { maskEmailAddress, maskPhoneNumber } from '@/utils/privacy/contact-mask'

/**
 * 用户只读查看的字段模型。
 *
 * `GET /system/user/:id`（`SysUserDTOSafe`）当前**不返回**手机号 / 邮箱，也没有管理员
 * 读取指定用户身份的端点（`POST /system/user/identity/list` 只消费当前 token 的 userId）。
 * 因此联系方式字段全部 optional：服务端未来在 read 响应补 `*Masked` 字段（或原值，客户端
 * 会兜底脱敏）后，只读抽屉自动出现对应行；当前 wire 没有数据时**不渲染该行**，不伪造
 * 「未绑定」结论。
 */
export interface UserDetailContactFields {
  phoneNumber?: string | null
  emailAddress?: string | null
  phoneNumberMasked?: string | null
  emailAddressMasked?: string | null
}

export type UserDetailModel = Partial<SystemUser> & UserDetailContactFields

export interface UserDetailField {
  key: string
  label: string
  value: string
}

export interface BuildUserDetailFieldsOptions {
  /** 传入 `useAppI18n().t` 的薄包装即可；本模块不依赖 i18n 单例，便于单测。 */
  t: (key: string) => string
  deptTree?: readonly SystemDeptTree[] | null
}

/** 把 `GET /system/dept/tree` 的树摊平成 id → deptName（防重复 id / 环）。 */
export function buildDeptNameIndex(
  tree: readonly SystemDeptTree[] | null | undefined,
): Map<string, string> {
  const index = new Map<string, string>()
  const seen = new Set<string>()

  const walk = (nodes: readonly SystemDeptTree[] | undefined) => {
    for (const node of nodes ?? []) {
      if (!node?.id || seen.has(node.id)) continue
      seen.add(node.id)
      index.set(node.id, node.deptName)
      walk(node.children)
    }
  }

  walk(tree ?? undefined)
  return index
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * 生成只读抽屉的展示字段（**不含原始手机号 / 邮箱**）。
 * 原有 userName / deptId / status / roles 全保留，另补 nickName / mfaSetup /
 * description / 时间；手机号 / 邮箱有值才出现（优先 `*Masked`，否则客户端脱敏），
 * 都没有时整行省略，避免把「接口未返回」显示成「未绑定」。
 */
export function buildUserDetailFields(
  user: UserDetailModel,
  options: BuildUserDetailFieldsOptions,
): UserDetailField[] {
  const { t, deptTree } = options
  const none = t('app.base.none')
  const deptNames = buildDeptNameIndex(deptTree)
  const fields: UserDetailField[] = []

  const push = (key: string, label: string, value: string | undefined) => {
    fields.push({ key, label, value: nonEmpty(value) ?? none })
  }

  push('userName', t('app.base.userName'), nonEmpty(user.userName))
  push('nickName', t('app.base.nickName'), nonEmpty(user.nickName))

  const roleNames = (user.roles_list ?? [])
    .map((role) => nonEmpty(role?.roleName))
    .filter((name): name is string => !!name)
  push('roles', t('table.user.roles'), roleNames.length ? roleNames.join('、') : undefined)

  const deptId = nonEmpty(user.deptId)
  push('deptId', t('table.user.deptId'), deptId ? (deptNames.get(deptId) ?? deptId) : undefined)

  const enabledText = (value: unknown) =>
    typeof value === 'boolean' ? t(value ? 'app.base.enabled' : 'app.base.disabled') : undefined

  push('status', t('app.base.status'), enabledText(user.status))
  push('mfaSetup', t('app.selfService.mfa.title'), enabledText(user.mfaSetup))

  // 联系方式：仅当 read 响应确实带了可展示值时出现；绝不把原值放进返回值。
  const phone = maskPhoneNumber(nonEmpty(user.phoneNumberMasked) ?? nonEmpty(user.phoneNumber))
  if (phone) fields.push({ key: 'phoneNumber', label: t('app.base.phoneNumber'), value: phone })

  const email = maskEmailAddress(nonEmpty(user.emailAddressMasked) ?? nonEmpty(user.emailAddress))
  if (email) fields.push({ key: 'emailAddress', label: t('app.base.emailAddress'), value: email })

  push('description', t('app.base.description'), nonEmpty(user.description))
  push('createdAt', t('app.base.createdAt'), nonEmpty(user.createdAt))
  push('updatedAt', t('app.base.updatedAt'), nonEmpty(user.updatedAt))

  return fields
}
