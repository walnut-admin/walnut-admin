/**
 * 登录 / 注册日志 `sys_log_auth`（约 150 行）。
 *
 * 真实感来源：
 * - 近 30 个自然日的基线登录（工作日早/午晚、周末值班、app 端早中晚），加 90 天内的历史回填；
 * - 剧本事件：12-18 凌晨撞库（7 连败 → 限流 → 锁定）、12-17 凌晨不可能旅行（新加坡成功）→ 当天自助改密、
 *   停用账号尝试登录、OTP 过期、二维码过期、第三方登录失败、app 历史密码失败等；
 * - 隐私口径：app 域 identifier 一律摘要（`len=N,sha256:…` / `app-otp:email|phone:…`）；admin 域用占位
 *   `demo.*` / `@demo.example.com` / `1380000xxxx`；失败且未解析账号时 `user_id=null`。
 *
 * 口径：`msg='成功'` 表示成功；失败 msg 取自 `apps/server/apps/api/src/i18n/zh_CN/response.json` 的响应文案。
 * 这些是活动快照，不保证「每次登录都有一条」（真实审计亦可能旁路失败）。
 */
import {
  CITY_META,
  PEOPLE,
  PRIMARY_DEVICE,
  demoEmail,
  demoPhone,
  personByKey,
  type CityKey,
  type PersonSeed,
} from '../catalog.ts'
import { createRng, digestLogIdentifier, hex32, sha256Hex, uuidV7At, type Rng } from '../prng.ts'
import { atLocal, beijingParts, iso, parseIso } from '../time.ts'
import { runtimeFor, type DeviceRuntime } from './devices.ts'
import { personEmail, personPhone, userIdFor } from './helpers.ts'

type Row = Record<string, unknown>

export type AuthClientType = 'admin-web' | 'admin-desktop' | 'miniapp' | 'mobile-app'
export type AuthLogType =
  | 'opaque'
  | 'qrcode'
  | 'otp'
  | 'emailAddress'
  | 'phoneNumber'
  | 'github'
  | 'gitee'
  | 'googleFedCM'
  | 'wechat'
  | 'device'
  | 'password'

export interface AuthSpec {
  at: Date
  clientType: AuthClientType
  type: AuthLogType
  success: boolean
  msg?: string
  /** 用于派生标识 / 绑定身份；失败未解析时 user_id 仍为 null */
  userKey?: string | null
  /** 失败时是否已解析到账号（停用/锁定等）：true ⇒ user_id/user_name 落库 */
  resolved?: boolean
  identifier?: string
  deviceKey?: string | null
  ip?: string
  location?: string
  city?: CityKey
  os?: string
  browser?: string
}

interface AuthDraft {
  at: Date
  row: Omit<Row, 'id'> & { id?: string }
  userKey: string | null
  resolved: boolean
}

const COLUMNS = [
  'id',
  'ip',
  'location',
  'os',
  'browser',
  'user_id',
  'user_name',
  'identifier',
  'success',
  'msg',
  'type',
  'device_id',
  'authenticated_at',
  'client_type',
  'realm',
] as const

const CLIENT_REALM: Record<AuthClientType, 'admin' | 'app'> = {
  'admin-web': 'admin',
  'admin-desktop': 'admin',
  miniapp: 'app',
  'mobile-app': 'app',
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function authAtClock(anchor: Date, daysAgo: number, minuteOfDay: number, seconds = 0): Date {
  const h = Math.floor(minuteOfDay / 60)
  const m = minuteOfDay % 60
  return atLocal(anchor, daysAgo, `${pad2(h)}:${pad2(m)}`, seconds)
}

/** 根据 person + type 派生匿名/占位 identifier（调用方显式给 identifier 时优先用显式值） */
function deriveIdentifier(spec: AuthSpec, person: PersonSeed | null): string {
  if (spec.identifier !== undefined) return spec.identifier
  if (person === null) {
    throw new Error(`auth ${iso(spec.at)} ${spec.type}: 无 person 且未给 identifier`)
  }
  const realm = CLIENT_REALM[spec.clientType]
  if (realm === 'app') {
    switch (spec.type) {
      case 'emailAddress':
        return `app-otp:email:${sha256Hex(personEmail(person.key)).slice(0, 12)}`
      case 'phoneNumber':
        return `app-otp:phone:${sha256Hex(personPhone(person.key)).slice(0, 12)}`
      case 'opaque':
        return digestLogIdentifier(personPhone(person.key))
      case 'password':
        return digestLogIdentifier(`password:${person.userName}`)
      case 'wechat':
        return digestLogIdentifier(`wechat:${person.userName}`)
      default:
        return digestLogIdentifier(`${person.userName}:${spec.type}`)
    }
  }
  switch (spec.type) {
    case 'opaque':
    case 'password':
    case 'device':
      return person.userName
    case 'emailAddress':
    case 'otp':
      return personEmail(person.key)
    case 'phoneNumber':
      return personPhone(person.key)
    case 'qrcode':
      return `qr:${hex32(`qr:${person.key}:${spec.at.toISOString()}`).slice(0, 16)}`
    case 'github':
    case 'gitee':
    case 'googleFedCM':
      return `${person.key}-demo`
    default:
      return person.userName
  }
}

export interface AuthBuildResult {
  tables: { sys_log_auth: Row[] }
  columns: Record<string, readonly string[]>
}

export function buildAuthLogs(
  anchor: Date,
  seed: string,
  runtime: ReadonlyMap<string, DeviceRuntime>,
): AuthBuildResult {
  const drafts: AuthDraft[] = []

  const add = (spec: AuthSpec): void => {
    const person =
      spec.userKey === undefined || spec.userKey === null ? null : personByKey(spec.userKey)
    const realm = CLIENT_REALM[spec.clientType]
    const resolved = spec.success ? true : (spec.resolved ?? false)
    if (spec.success && person === null) {
      throw new Error(`auth ${iso(spec.at)}: 成功日志必须有 userKey`)
    }
    if (resolved && person === null) {
      throw new Error(`auth ${iso(spec.at)}: resolved=true 必须有 userKey`)
    }
    if (resolved && person !== null && person.realm !== realm) {
      throw new Error(
        `auth ${iso(spec.at)}: 用户 ${person.key} realm=${person.realm} 与 client=${spec.clientType}(${realm}) 不匹配`,
      )
    }
    if (spec.success && spec.msg !== undefined && spec.msg !== '成功') {
      throw new Error(`auth ${iso(spec.at)}: 成功日志的 msg 固定为「成功」`)
    }
    if (!spec.success && (spec.msg === undefined || spec.msg === '成功')) {
      throw new Error(`auth ${iso(spec.at)}: 失败日志必须给非「成功」msg`)
    }

    let device: DeviceRuntime | null = null
    if (spec.deviceKey !== undefined && spec.deviceKey !== null) {
      device = runtimeFor(runtime, spec.deviceKey)
    }
    const ip = spec.ip ?? device?.ip ?? null
    const location =
      spec.location ??
      (spec.city !== undefined
        ? CITY_META[spec.city].label
        : device !== null
          ? device.location
          : null)
    const os = spec.os ?? device?.os ?? null
    const browser = spec.browser ?? device?.browser ?? null

    const identifier = deriveIdentifier(spec, person)
    const msg = spec.success ? '成功' : (spec.msg as string)
    const row: Omit<Row, 'id'> = {
      ip,
      location,
      os,
      browser,
      user_id: resolved && person !== null ? userIdFor(person.key) : null,
      user_name: resolved && person !== null ? person.userName : null,
      identifier,
      success: spec.success,
      msg,
      type: spec.type,
      device_id: device?.deviceId ?? null,
      authenticated_at: iso(spec.at),
      client_type: spec.clientType,
      realm,
    }
    drafts.push({ at: spec.at, row, userKey: person?.key ?? null, resolved })
  }

  const adminPoolBase = [
    'gu.chengan',
    'lin.yue',
    'lin.yue',
    'shen.zhiyuan',
    'su.wanqing',
    'zhou.zimo',
    'gu.nian',
    'xu.jianing',
    'tang.kexin',
    'he.siyuan',
    'he.siyuan',
    'lu.mingxuan',
    'lu.mingxuan',
    'song.qinghe',
    'jiang.ruoxi',
    'duan.chengze',
    'bai.lu',
    'jiang.wanqing',
    'xie.yunzhou',
    'fang.yian',
  ] as const

  const addAppLogin = (daysAgo: number, rng: Rng): void => {
    const key = rng.chance(0.55) ? 'zhou.xin' : 'he.yi'
    const deviceKey = PRIMARY_DEVICE[key] as string
    const slot = rng.pick([8 * 60 + 0, 12 * 60 + 10, 18 * 60 + 15, 21 * 60 + 0])
    const mins = slot + rng.int(0, 32)
    const isMiniapp = key === 'zhou.xin' ? rng.chance(0.8) : rng.chance(0.35)
    const clientType: AuthClientType = isMiniapp ? 'miniapp' : 'mobile-app'
    let type: AuthLogType
    if (isMiniapp) {
      type = rng.chance(0.8) ? 'wechat' : 'phoneNumber'
    } else {
      const roll = rng.next()
      type = roll < 0.5 ? 'phoneNumber' : roll < 0.8 ? 'otp' : 'opaque'
    }
    add({
      at: authAtClock(anchor, daysAgo, mins, rng.int(0, 55)),
      clientType,
      type,
      success: true,
      userKey: key,
      deviceKey,
    })
  }

  // -------------------------------------------------------------------------
  // A. 基线：近 29 天（不含锚点日，锚点日由剧本/近期值覆盖）
  // -------------------------------------------------------------------------
  for (let d = 29; d >= 1; d--) {
    const noon = atLocal(anchor, d, '12:00')
    const weekday = beijingParts(noon).weekday
    const weekend = weekday === 0 || weekday === 6
    const rng = createRng(`auth:baseline:day:${d}`, seed)
    // 方以安 11-24 才入职（锚点前 24 天），更早的日期不出现
    const pool = d > 23 ? adminPoolBase.filter((key) => key !== 'fang.yian') : adminPoolBase

    if (weekend) {
      const count = rng.chance(0.35) ? 2 : 1
      const used = new Set<string>()
      const onCall = ['he.siyuan', 'lu.mingxuan', 'tang.kexin', 'gu.chengan'] as const
      for (let k = 0; k < count; k++) {
        let key = rng.pick(onCall)
        for (let t = 0; t < 4 && used.has(key); t++) key = rng.pick(onCall)
        used.add(key)
        const mins = [10 * 60 + 10, 15 * 60 + 30, 20 * 60 + 45][(d + k) % 3] as number
        add({
          at: authAtClock(anchor, d, mins + rng.int(0, 35), rng.int(0, 55)),
          clientType: 'admin-web',
          type: 'opaque',
          success: true,
          userKey: key,
          deviceKey: PRIMARY_DEVICE[key] as string,
        })
      }
      if (rng.chance(0.55)) addAppLogin(d, rng)
      continue
    }

    const count = 3 + (d % 2)
    const used = new Set<string>()
    for (let k = 0; k < count; k++) {
      let key = rng.pick(pool)
      for (let t = 0; t < 6 && used.has(key); t++) key = rng.pick(pool)
      used.add(key)
      const slot = [9 * 60 + 0, 9 * 60 + 50, 13 * 60 + 20, 15 * 60 + 30][k] as number
      const mins = slot + rng.int(0, 42)
      const desktop = k === 1 || k === 3 ? rng.chance(0.35) : rng.chance(0.08)
      add({
        at: authAtClock(anchor, d, mins, rng.int(0, 55)),
        clientType: desktop ? 'admin-desktop' : 'admin-web',
        type: 'opaque',
        success: true,
        userKey: key,
        deviceKey: PRIMARY_DEVICE[key] as string,
      })
    }
    if (rng.chance(0.72)) addAppLogin(d, rng)
  }

  // -------------------------------------------------------------------------
  // B. 历史回填：34–88 天前（让「近 90 天」筛选有内容；不参与近 30 天密度）
  // -------------------------------------------------------------------------
  for (const [index, d] of [34, 38, 44, 50, 57, 63, 69, 75, 82, 88].entries()) {
    const rng = createRng(`auth:history:day:${d}`, seed)
    let key: string = rng.pick(adminPoolBase.filter((item) => item !== 'fang.yian'))
    if (index % 4 === 3) key = 'chen.hao' // 陈昊锁定设备前的历史登录
    add({
      at: authAtClock(anchor, d, 9 * 60 + 5 + rng.int(0, 40), rng.int(0, 55)),
      clientType: index % 3 === 0 ? 'admin-desktop' : 'admin-web',
      type: 'opaque',
      success: true,
      userKey: key,
      deviceKey: PRIMARY_DEVICE[key] as string,
    })
    if (index % 2 === 0) addAppLogin(d, rng)
  }

  // -------------------------------------------------------------------------
  // C. 剧本事件（时间相对锚点，突出最近 48 小时）
  // -------------------------------------------------------------------------

  // C1. 近期正常登录（锚点当天）
  add({
    at: atLocal(anchor, 0, '19:42'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'he.siyuan',
    deviceKey: 'he-xps',
  })
  add({
    at: atLocal(anchor, 0, '20:05'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'fang.yian',
    deviceKey: 'fang-xiaoxin',
  })
  add({
    at: atLocal(anchor, 0, '21:15'),
    clientType: 'admin-desktop',
    type: 'opaque',
    success: true,
    userKey: 'lu.mingxuan',
    deviceKey: 'lu-thinkpad',
  })
  add({
    at: atLocal(anchor, 0, '21:40'),
    clientType: 'admin-web',
    type: 'qrcode',
    success: true,
    userKey: 'lin.yue',
    deviceKey: 'lin-mac',
    identifier: 'qr:di_6c1f0a9b2d4e',
  })
  add({
    at: atLocal(anchor, 0, '22:05'),
    clientType: 'miniapp',
    type: 'wechat',
    success: true,
    userKey: 'zhou.xin',
    deviceKey: 'zhou-xin-iphone',
  })
  add({
    at: atLocal(anchor, 0, '18:35'),
    clientType: 'mobile-app',
    type: 'phoneNumber',
    success: true,
    userKey: 'he.yi',
    deviceKey: 'he-yi-xiaomi',
  })
  add({
    at: atLocal(anchor, 0, '21:28'),
    clientType: 'miniapp',
    type: 'wechat',
    success: true,
    userKey: 'he.yi',
    deviceKey: 'he-yi-xiaomi',
  })

  // C2. 12-18 凌晨撞库：新加坡 198.51.100.77 连续 7 次失败（前 5 次密码错误 → 限流 → 锁定）
  const attacker = {
    ip: '198.51.100.77',
    city: 'singapore' as CityKey,
    os: 'Windows 10',
    browser: 'Chrome 120.0.0.0',
  }
  const breakInAttempts: Array<{
    time: string
    identifier: string
    msg: string
    resolvedKey?: string
  }> = [
    { time: '02:10:11', identifier: 'demo.lu.mingxuan', msg: '用户名或密码错误' },
    { time: '02:10:39', identifier: 'demo.song.qinghe', msg: '用户名或密码错误' },
    { time: '02:11:08', identifier: 'demo.lu.mingxuan', msg: '用户名或密码错误' },
    { time: '02:11:47', identifier: 'demo.song.qinghe', msg: '用户名或密码错误' },
    { time: '02:12:25', identifier: 'demo.lu.mingxuan', msg: '用户名或密码错误' },
    {
      time: '02:13:02',
      identifier: 'demo.lu.mingxuan',
      msg: '登录请求过于频繁或尝试次数过多，请稍后重试',
    },
    {
      time: '02:13:50',
      identifier: 'demo.lu.mingxuan',
      msg: '账号已被锁定',
      resolvedKey: 'lu.mingxuan',
    },
  ]
  for (const attempt of breakInAttempts) {
    add({
      at: atLocal(anchor, 0, attempt.time),
      clientType: 'admin-web',
      type: 'opaque',
      success: false,
      msg: attempt.msg,
      identifier: attempt.identifier,
      ...(attempt.resolvedKey === undefined
        ? {}
        : { userKey: attempt.resolvedKey, resolved: true }),
      ...attacker,
      deviceKey: null,
    })
  }

  // C3. 12-17 凌晨「不可能旅行」：苏婉清在新加坡成功登录（无设备指纹）→ 当天在上海正常登录并自助改密
  add({
    at: atLocal(anchor, 1, '02:14:26'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'su.wanqing',
    deviceKey: null,
    ...attacker,
  })
  add({
    at: atLocal(anchor, 1, '02:16:10'),
    clientType: 'admin-web',
    type: 'qrcode',
    success: true,
    userKey: 'su.wanqing',
    deviceKey: null,
    ...attacker,
    identifier: 'qr:di_1a9e4c70b3d2',
  })
  add({
    at: atLocal(anchor, 1, '09:05:12'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'su.wanqing',
    deviceKey: 'su-mac',
  })

  // C4. 停用账号尝试登录（温书言 12-16 被停用+清密）
  add({
    at: atLocal(anchor, 1, '08:12'),
    clientType: 'admin-web',
    type: 'opaque',
    success: false,
    msg: '账号被禁止登录',
    userKey: 'wen.shuyan',
    resolved: true,
    deviceKey: 'wen-matebook',
  })

  // C5. OTP 过期 → 重发成功（邮箱 / 手机号）
  add({
    at: atLocal(anchor, 2, '08:31'),
    clientType: 'admin-web',
    type: 'emailAddress',
    success: false,
    msg: '验证码已过期，需刷新',
    userKey: 'gu.nian',
    deviceKey: 'gu-yoga',
  })
  add({
    at: atLocal(anchor, 2, '08:33'),
    clientType: 'admin-web',
    type: 'emailAddress',
    success: true,
    userKey: 'gu.nian',
    deviceKey: 'gu-yoga',
  })
  add({
    at: atLocal(anchor, 3, '09:02'),
    clientType: 'admin-web',
    type: 'phoneNumber',
    success: false,
    msg: '验证码已过期，需刷新',
    userKey: 'tang.kexin',
    deviceKey: 'tang-magicbook',
  })
  add({
    at: atLocal(anchor, 3, '09:04'),
    clientType: 'admin-web',
    type: 'phoneNumber',
    success: true,
    userKey: 'tang.kexin',
    deviceKey: 'tang-magicbook',
  })

  // C6. 扫码过期 → 刷新成功（白露）
  const qrIntent = 'qr:di_4b7e2c91f0a8'
  add({
    at: atLocal(anchor, 4, '10:22'),
    clientType: 'admin-web',
    type: 'qrcode',
    success: false,
    msg: '登录二维码已过期，请刷新后重试',
    identifier: qrIntent,
    deviceKey: 'bai-ipad',
  })
  add({
    at: atLocal(anchor, 4, '10:23'),
    clientType: 'admin-web',
    type: 'qrcode',
    success: true,
    userKey: 'bai.lu',
    deviceKey: 'bai-ipad',
    identifier: qrIntent,
  })

  // C7. 第三方登录失败（未绑定 / 授权失败）
  add({
    at: atLocal(anchor, 5, '09:40'),
    clientType: 'admin-web',
    type: 'github',
    success: false,
    msg: '第三方认证失败',
    userKey: 'bai.lu',
    identifier: 'bailu-demo',
    deviceKey: 'bai-ipad',
  })
  add({
    at: atLocal(anchor, 6, '14:05'),
    clientType: 'admin-web',
    type: 'gitee',
    success: false,
    msg: '第三方认证失败',
    userKey: 'gu.nian',
    identifier: 'gunian-demo',
    deviceKey: 'gu-yoga',
  })

  // C8. 陈昊锁定设备前的正常登录（之后设备 12-16 18:40 被锁）
  add({
    at: atLocal(anchor, 6, '09:12'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'chen.hao',
    deviceKey: 'chen-thinkpad',
  })
  add({
    at: atLocal(anchor, 14, '09:25'),
    clientType: 'admin-desktop',
    type: 'opaque',
    success: true,
    userKey: 'chen.hao',
    deviceKey: 'chen-thinkpad',
  })
  add({
    at: atLocal(anchor, 22, '13:35'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'chen.hao',
    deviceKey: 'chen-thinkpad',
  })

  // C9. 管理员/桌面端/访客的近期登录（让近 48h 各角色都出现）
  add({
    at: atLocal(anchor, 1, '08:50'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'gu.chengan',
    deviceKey: 'gu-macbook',
  })
  add({
    at: atLocal(anchor, 1, '09:10'),
    clientType: 'admin-desktop',
    type: 'opaque',
    success: true,
    userKey: 'gu.chengan',
    deviceKey: 'gu-macbook',
  })
  add({
    at: atLocal(anchor, 1, '09:05'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'bai.lu',
    deviceKey: 'bai-ipad',
  })
  add({
    at: atLocal(anchor, 1, '10:10'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'jiang.wanqing',
    deviceKey: 'jiang-ipad',
  })
  add({
    at: atLocal(anchor, 1, '08:55'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'xie.yunzhou',
    deviceKey: 'xie-matebook',
  })
  add({
    at: atLocal(anchor, 1, '08:45'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'song.qinghe',
    deviceKey: 'song-mac',
  })
  add({
    at: atLocal(anchor, 1, '08:11'),
    clientType: 'miniapp',
    type: 'wechat',
    success: true,
    userKey: 'zhou.xin',
    deviceKey: 'zhou-xin-iphone',
  })
  add({
    at: atLocal(anchor, 1, '09:20'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'shen.zhiyuan',
    deviceKey: 'shen-thinkpad',
  })
  add({
    at: atLocal(anchor, 1, '09:40'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'xu.jianing',
    deviceKey: 'xu-mac',
  })
  add({
    at: atLocal(anchor, 1, '09:50'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'tang.kexin',
    deviceKey: 'tang-magicbook',
  })
  add({
    at: atLocal(anchor, 1, '10:20'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'jiang.ruoxi',
    deviceKey: 'jiang-mac',
  })
  add({
    at: atLocal(anchor, 1, '11:05'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'duan.chengze',
    deviceKey: 'duan-magicbook',
  })
  add({
    at: atLocal(anchor, 1, '15:40'),
    clientType: 'admin-web',
    type: 'opaque',
    success: true,
    userKey: 'song.qinghe',
    deviceKey: 'song-mac',
  })
  add({
    at: atLocal(anchor, 1, '19:30'),
    clientType: 'mobile-app',
    type: 'phoneNumber',
    success: true,
    userKey: 'he.yi',
    deviceKey: 'he-yi-xiaomi',
  })

  // C10. app 端异常：微信凭证失效、历史密码登录失败、OTP 过期、opaque 摘要失败
  add({
    at: atLocal(anchor, 6, '21:05'),
    clientType: 'miniapp',
    type: 'wechat',
    success: false,
    msg: '微信登录凭证无效或已过期，请重新登录',
    userKey: 'zhou.xin',
    identifier: digestLogIdentifier('wechat:demo.app.zhou.xin'),
    deviceKey: 'zhou-xin-iphone',
  })
  add({
    at: atLocal(anchor, 2, '12:40'),
    clientType: 'miniapp',
    type: 'phoneNumber',
    success: false,
    msg: '验证码已过期，需刷新',
    userKey: 'zhou.xin',
    identifier: `app-otp:phone:${sha256Hex(personPhone('zhou.xin')).slice(0, 12)}`,
    deviceKey: 'zhou-xin-iphone',
  })
  add({
    at: atLocal(anchor, 4, '20:15'),
    clientType: 'mobile-app',
    type: 'opaque',
    success: false,
    msg: '用户名或密码错误',
    userKey: 'he.yi',
    identifier: digestLogIdentifier(personPhone('he.yi')),
    deviceKey: 'he-yi-xiaomi',
  })
  add({
    at: atLocal(anchor, 52, '19:05'),
    clientType: 'mobile-app',
    type: 'password',
    success: false,
    msg: '用户名或密码错误',
    userKey: 'he.yi',
    identifier: digestLogIdentifier(`password:demo.app.he.yi`),
    deviceKey: 'he-yi-xiaomi',
  })

  // C11. 管理员桌面端失败一次 → 重试成功；以及未知账号探测
  add({
    at: atLocal(anchor, 2, '14:20'),
    clientType: 'admin-desktop',
    type: 'opaque',
    success: false,
    msg: '用户名或密码错误',
    userKey: 'lin.yue',
    deviceKey: 'lin-mac',
  })
  add({
    at: atLocal(anchor, 2, '14:21'),
    clientType: 'admin-desktop',
    type: 'opaque',
    success: true,
    userKey: 'lin.yue',
    deviceKey: 'lin-mac',
  })
  add({
    at: atLocal(anchor, 0, '03:05'),
    clientType: 'admin-web',
    type: 'opaque',
    success: false,
    msg: '用户名或密码错误',
    identifier: 'demo.ghost',
    deviceKey: null,
    ip: '192.0.2.45',
    city: 'hangzhou',
    os: 'Windows 10',
    browser: 'Chrome 120.0.0.0',
  })

  // C12. 基线里的零星失败（让失败散落在不同日期而不是只集中在一夜）
  add({
    at: authAtClock(anchor, 5, 10 * 60 + 18, 12),
    clientType: 'admin-web',
    type: 'emailAddress',
    success: false,
    msg: '验证码已过期，需刷新',
    userKey: 'xie.yunzhou',
    deviceKey: 'xie-matebook',
  })
  add({
    at: authAtClock(anchor, 9, 16 * 60 + 40, 30),
    clientType: 'admin-web',
    type: 'opaque',
    success: false,
    msg: '用户名或密码错误',
    userKey: 'zhou.zimo',
    deviceKey: 'zhou-rog',
  })
  add({
    at: authAtClock(anchor, 14, 9 * 60 + 28, 20),
    clientType: 'admin-web',
    type: 'qrcode',
    success: false,
    msg: '登录二维码已过期，请刷新后重试',
    identifier: 'qr:di_9d2f6a0e7c15',
    deviceKey: 'jiang-mac',
  })
  add({
    at: authAtClock(anchor, 20, 18 * 60 + 20, 15),
    clientType: 'admin-web',
    type: 'opaque',
    success: false,
    msg: '用户名或密码错误',
    userKey: 'duan.chengze',
    deviceKey: 'duan-magicbook',
  })
  add({
    at: authAtClock(anchor, 26, 13 * 60 + 5, 40),
    clientType: 'admin-web',
    type: 'phoneNumber',
    success: false,
    msg: '验证码已过期，需刷新',
    userKey: 'xu.jianing',
    deviceKey: 'xu-mac',
  })

  // C13. 覆盖率兜底：任何演示用户若还没有「已解析」的登录记录，补一条历史登录（锚点前 30+ 天）
  const covered = new Set(
    drafts
      .filter((draft) => draft.userKey !== null && draft.resolved)
      .map((draft) => draft.userKey as string),
  )
  for (const [index, person] of PEOPLE.entries()) {
    if (covered.has(person.key)) continue
    let daysAgo = 32 + index
    if (person.realm === 'admin' && person.entryDate !== null) {
      const entryDaysAgo = Math.floor(
        (anchor.getTime() - parseIso(`${person.entryDate}T00:00:00+08:00`).getTime()) / 86_400_000,
      )
      daysAgo = Math.min(daysAgo, Math.max(1, entryDaysAgo - 2))
    }
    const clientType: AuthClientType = person.realm === 'app' ? 'miniapp' : 'admin-web'
    add({
      at: authAtClock(anchor, daysAgo, 9 * 60 + 30 + (index % 7) * 6, 10 + (index % 40)),
      clientType,
      type: person.realm === 'app' ? 'wechat' : 'opaque',
      success: true,
      userKey: person.key,
      deviceKey: PRIMARY_DEVICE[person.key] as string,
    })
  }

  // 排序（时间 → identifier → type → success），再派生时间有序的确定性 UUIDv7
  drafts.sort((a, b) => {
    const dt = a.at.getTime() - b.at.getTime()
    if (dt !== 0) return dt
    const ai = String(a.row.identifier)
    const bi = String(b.row.identifier)
    if (ai !== bi) return ai < bi ? -1 : 1
    const at = String(a.row.type)
    const bt = String(b.row.type)
    if (at !== bt) return at < bt ? -1 : 1
    return Number(a.row.success) - Number(b.row.success)
  })

  const rows: Row[] = drafts.map((draft, index) => ({
    id: uuidV7At(draft.at.getTime(), index, 'sys_log_auth', seed),
    ...draft.row,
  }))

  // 防御：至少覆盖全部 21 个用户、至少 1 条失败（若未来改剧本破坏场景，这里直接炸而不是静默退化）
  const resolvedUsers = new Set(
    rows.filter((row) => row.user_id !== null).map((row) => row.user_id),
  )
  if (resolvedUsers.size !== PEOPLE.length) {
    throw new Error(`sys_log_auth 未覆盖全部演示用户：${resolvedUsers.size}/${PEOPLE.length}`)
  }
  if (!rows.some((row) => row.success === false)) {
    throw new Error('sys_log_auth 缺少失败记录')
  }

  return { tables: { sys_log_auth: rows }, columns: { sys_log_auth: COLUMNS } }
}

/** 供测试/文档引用：占位联系方式（不参与生成） */
export const AUTH_CONTACT_EXAMPLES = {
  email: (key: string) => demoEmail(key),
  phone: (key: string) => demoPhone(1 + PEOPLE.findIndex((p) => p.key === key)),
}
