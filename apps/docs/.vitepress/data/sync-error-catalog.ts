/**
 * 从 `@walnut/error-presentation` 现算 `.vitepress/data/error-codes.ts`（90 码，不手抄）。
 * 运行（仓库根）：`node_modules/.bin/jiti.cmd apps/docs/.vitepress/data/sync-error-catalog.ts`
 * 来源：ALL_ERROR_CODES / ERROR_PRESENTATION_BASE / resolveErrorPresentation + contract 枚举名 + flows.ts 流程映射。
 * 生成物不依赖跨包 import：docs 运行时只读静态数据，构建不拉 business 包。
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// eslint-disable-next-line no-restricted-imports -- 仅离线同步脚本：docs 包不能声明对 business 包的依赖，运行时读生成物
import {
  ALL_ERROR_CODES,
  ERROR_PRESENTATION_BASE,
  resolveErrorPresentation,
} from '../../../../packages/business/error-presentation/src/index.ts'
// eslint-disable-next-line no-restricted-imports -- 同上：仅取 contract 枚举名做「错误码名」，不进入 docs 运行时
import { WalnutAdminConstAppResponseCode as Code } from '../../../../packages/platform-any/contract/src/response-code.ts'
import { CODE_FLOW, ERROR_FLOWS, ERROR_GROUP_LABELS } from './flows'

type Evidence = 'production' | 'drill-only' | 'reserved' | 'deprecated'

const NAME_BY_CODE = new Map<number, string>(
  Object.entries(Code).map(([name, code]) => [code as number, name]),
)

const PAGE_LABELS: Readonly<Record<string, string>> = {
  login: '登录页',
  home: '首页',
  'not-allowed': '不可访问页（not-allowed）',
  'mfa-required': 'MFA 配置页（/mfa-required）',
  'mfa-verified': 'MFA 验证页（/mfa-verified）',
  'account-locked': '账号锁定页',
  'device-blocked': '设备封禁页',
  'device-locked': '设备锁定页',
  'sign-recovery': '签名恢复页',
  'step-up': '二次验证页（step-up）',
  'server-error': '服务端错误页',
}

/** 少量「默认 resolver 看不出全貌」的变体注记（来自 error-codes.md / flows，不替代 BASE） */
const NOTES: Readonly<Record<string, string>> = {
  '20000': '成功响应不是错误；不进入错误表现分支。',
  '40011': '字段解密失败 / 换钥重签：request 层静默重试一次，成功无 UI。',
  '40012': '加密公钥已更新：客户端重新握手 / 换钥后重签重放，静默自愈。',
  '40099': '也用于响应验签失败（kind=response-signature）与敏感验证失败细分；不要与 40000 混用。',
  '40100': '当前无独立生产抛出点（只用于继承 / 演练）；真实链路多被更具体 401xx 覆盖。',
  '40102': '会话终态：16 个 revokeReason 变体；deviceBanned 落设备页，rotate 不展示。',
  '40103': 'OPAQUE finish 校验失败 / 口令错误 / 锁屏兜底失败；不自动重试。',
  '40104': '账号 status=false / 无任何角色 / 全角色停用等；不自动重试。',
  '40107': '当前生产抛出点只有 Google id_token 校验失败。',
  '40108': '注册关闭的新用户建号分支，或身份 / 绑定数据异常；不产生用户行。',
  '40109': '显式 on_new_login=reject 等策略下拒绝重复登录；默认 replace（同端新设备替换旧会话）。',
  '40110': '当前无生产抛出点，仅保留码与演练映射。',
  '40111': 'CAP 判定为机器人；Web 落 /not-allowed?type=capjsTokenInvalid。',
  '40112': 'X-Sign-Version 缺失 / 非 3 / 未知 → 40112（先判版本，不消费 nonce）。',
  '40113': 'v3 / v3-pre 时间窗越界（past 120s / future 60s）；重签一次。',
  '40114':
    '非登录页 Web 落 /mfa-required；native 默认 require_mfa=false 时对 mfaSetup=false 放行。',
  '40115': 'MFA 未证明（无 ticket / 换绑缺既有因子证明）；不是「验证码输错」。',
  '40116': 'Web 拉起交互 CAP 弹窗；native 静默自动求解，无可见弹层。',
  '40117': 'Web 无感刷新失败回退交互 CAP 弹窗（与 40116 同一单飞）；native 仍静默自动求解。',
  '40118': 'Web 复用 /lock + AccountLockBanner；native 专用锁定页；不自动重试。',
  '40119': '带 challengeId 才弹 VerifyAuth / 进 step-up 页并重放一次；无则走 sign-recovery。',
  '40120': 'AT 仍有效，但 av 落后于授权版本；与 40101 一样先强制刷新。',
  '40121': 'token 的 realm/ct 与会话 / 端声明不一致；换正确的端重新登录，不刷新。',
  '40122': 'capability-denied：保留会话，只拒本次请求；不 refresh / 不重试 / 不跳登录。',
  '40123': '会话达到绝对期限，滑动 TTL 仍有效也不能续。',
  '40124': '宽限期外重放旧 RT jti → 撤销该端该会话并告警。',
  '40125': 'v3 无会话 key / 缺 pre-auth key；ensure 后重签一次，不降级。',
  '40126': 'v3 / v3-pre 信封 / 验签 / nonce / pending 判定无效；同一 key 只重签一次。',
  '40127': 'rotation_in_progress 归 business（非终态）；其余清 key + 清会话重登。',
  '40128': 'challenge / PoP / kid / alg / 旧 proof 无效；换 challenge 重试一次。',
  '40129': 'reserved，不再 emit；X-Sign-Version 非 3 一律 40112，没有 v2 回退。',
  '40131': '微信小程序登录属 legacy（默认关闭）；当前登录方式不含微信。',
  '40132': '微信小程序登录属 legacy（默认关闭）；当前登录方式不含微信。',
  '40133': '微信小程序登录属 legacy（默认关闭）；当前登录方式不含微信。',
  '40134': '微信小程序登录属 legacy（默认关闭）；当前登录方式不含微信。',
  '40135': '微信小程序登录属 legacy（默认关闭）；当前登录方式不含微信。',
  '40136': '微信小程序登录属 legacy（默认关闭）；当前登录方式不含微信。',
  '40137': '身份解析点比较账号 realm × 入口允许域；策略收窄走 40122。',
  '40605': '设备不可用（缺合法 DEVICE_ID / 形态非法）；清设备态重新初始化。',
  '40608': '风控判定 bot；Web 落 /not-allowed。',
  '40609': '检测到可疑请求；toast 提示。',
  '40610': '当前访问路径被拒绝；toast 提示。',
  '40666': '仅 console / drill-only：风控过高只升级 CAP，无生产 throw，不建 UI。',
  '40667': '风控不可用 → 敏感端点 fail-close；与 40666（算出来分数过高）分开。',
  '42900': '配额 / 限流策略命中；Web 落 /not-allowed?type=tooManyRequests。',
  '42901': '接口限流（含 OPAQUE 登录动态限流、OTP 冷却等）；等待后重试。',
}

function describeSurface(res: ReturnType<typeof resolveErrorPresentation>): string {
  if (res.page === 'login' && res.tags.includes('session-ended')) {
    return '回登录页并展示一次性原因 banner'
  }
  if (res.ui === 'page') {
    const pageLabel = res.page ? (PAGE_LABELS[res.page] ?? res.page) : '专属页'
    return `跳转${pageLabel}`
  }
  if (res.ui === 'modal') {
    return res.page === 'step-up' ? '弹 VerifyAuth / step-up 验证' : '弹层交互'
  }
  if (res.ui === 'toast') return 'toast 提示'
  if (res.ui === 'inline') return '页内 inline 提示'
  if (res.ui === 'console') return '仅 console 日志'
  return '静默（无 UI）'
}

function buildUserFacing(code: number): string {
  if (code === 20000) return '成功响应，不是错误；不进入错误表现流程。'
  const web = resolveErrorPresentation({ code, surface: 'web' })
  const miniapp = resolveErrorPresentation({ code, surface: 'miniapp' })
  const mobile = resolveErrorPresentation({ code, surface: 'mobile' })
  const webText = describeSurface(web)
  const nativeText =
    miniapp.ui === mobile.ui && miniapp.page === mobile.page
      ? describeSurface(miniapp)
      : `miniapp ${describeSurface(miniapp)} · mobile ${describeSurface(mobile)}`
  return `Web+Desktop：${webText}；miniapp / mobile：${nativeText}。`
}

interface Entry {
  code: string
  value: number
  name: string
  label: string
  group: string
  groupLabel: string
  flowId: string
  flowName: string
  flowHref: string
  message: string
  title?: string
  userFacing: string
  evidence: Evidence
  locked: boolean
  note?: string
}

const entries: Entry[] = []
const seen = new Set<string>()
for (const code of [...ALL_ERROR_CODES].sort((a, b) => a - b)) {
  const base = ERROR_PRESENTATION_BASE[code]
  if (!base) throw new Error(`ERROR_PRESENTATION_BASE missing ${code}`)
  const key = String(code)
  if (seen.has(key)) throw new Error(`duplicate code ${key}`)
  seen.add(key)
  const flowId = CODE_FLOW[key]
  if (!flowId) throw new Error(`CODE_FLOW missing ${key}`)
  const flow = ERROR_FLOWS[flowId]
  if (!flow) throw new Error(`ERROR_FLOWS missing ${flowId}`)
  const name = NAME_BY_CODE.get(code)
  if (!name) throw new Error(`contract enum missing ${key}`)
  const groupLabel = ERROR_GROUP_LABELS[base.group]
  if (!groupLabel) throw new Error(`ERROR_GROUP_LABELS missing ${base.group}`)
  const title = base.copy?.fallbackTitle
  const message = base.copy?.fallbackMessage ?? ''
  if (!message) throw new Error(`fallbackMessage missing ${key}`)
  const label = (title ?? message).replace(/[。.!！]+$/u, '')
  const note = NOTES[key]
  entries.push({
    code: key,
    value: code,
    name,
    label,
    group: base.group,
    groupLabel,
    flowId,
    flowName: flow.name,
    flowHref: flow.href,
    message,
    ...(title ? { title } : {}),
    userFacing: buildUserFacing(code),
    evidence: base.evidence as Evidence,
    locked: base.locked === true,
    ...(note ? { note } : {}),
  })
}

for (const key of Object.keys(CODE_FLOW)) {
  if (!seen.has(key)) throw new Error(`CODE_FLOW refers to unknown code ${key}`)
}
const expected = new Set(ALL_ERROR_CODES.map(String))
if (seen.size !== expected.size)
  throw new Error(`expected ${expected.size} codes, got ${seen.size}`)

const header = [
  '/**',
  ' * AUTO-GENERATED by `sync-error-catalog.ts` — 手改会在重跑时被覆盖。',
  ' * 数据来源：@walnut/error-presentation（ALL_ERROR_CODES / ERROR_PRESENTATION_BASE / resolveErrorPresentation）',
  ' * + @walnut/contract 枚举名 + `flows.ts` 流程映射；生成时已逐码断言 90 码 / 流程 / 枚举 / 分组齐全。',
  ' * 重跑（仓库根）：`node_modules/.bin/jiti.cmd apps/docs/.vitepress/data/sync-error-catalog.ts`',
  ' * 运行时零跨包依赖：组件只 import 本文件。',
  ' */',
  '',
  "export type ErrorEvidence = 'production' | 'drill-only' | 'reserved' | 'deprecated'",
  '',
  'export interface ErrorCodeEntry {',
  '  code: string',
  '  value: number',
  '  name: string',
  '  label: string',
  '  group: string',
  '  groupLabel: string',
  '  flowId: string',
  '  flowName: string',
  '  flowHref: string',
  '  message: string',
  '  title?: string',
  '  userFacing: string',
  '  evidence: ErrorEvidence',
  '  locked: boolean',
  '  note?: string',
  '}',
  '',
  'const ENTRIES: readonly ErrorCodeEntry[] = [',
  ...entries.map((entry) => `  ${JSON.stringify(entry)},`),
  ']',
  '',
  'export const ERROR_CODES: readonly ErrorCodeEntry[] = ENTRIES',
  '',
  'export const ERROR_BY_CODE: ReadonlyMap<string, ErrorCodeEntry> = new Map(',
  '  ENTRIES.map((entry) => [entry.code, entry]),',
  ')',
  '',
  '/** 仅接受五位数业务码；字符串会 trim。未知码返回 undefined，由组件降级为普通 code。 */',
  'export function getErrorCode(input: string | number | null | undefined): ErrorCodeEntry | undefined {',
  '  if (input === null || input === undefined) return undefined',
  '  const key = String(input).trim()',
  '  if (!/^\\d{5}$/.test(key)) return undefined',
  '  return ERROR_BY_CODE.get(key)',
  '}',
  '',
  'export function isKnownErrorCode(input: string | number | null | undefined): boolean {',
  '  return getErrorCode(input) !== undefined',
  '}',
  '',
]

const target = fileURLToPath(new URL('./error-codes.ts', import.meta.url))
writeFileSync(target, header.join('\n'))
console.log(`[sync-error-catalog] wrote ${entries.length} codes -> ${target}`)
