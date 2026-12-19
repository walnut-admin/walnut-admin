import type {
  ILoginIntentAttach,
  ILoginIntentConfirmer,
  ILoginIntentRecord,
} from '../../login-intent.types'

/**
 * Login intent 单测用的内存 Redis 替身：把九个 Lua 脚本语义镜像到 JS，并按 Redis 单线程模型串行 eval。
 * 状态迁移 / 冲突 / TTL / tombstone / 幂等矩阵与并发单赢家可无外部依赖覆盖。
 * 局限：验证的是服务层与脚本契约，不是 Lua 文本本身；真实 Redis 的 EVAL 原子性由集成测试覆盖。
 * fake 按脚本首行标记分派；脚本语义变更时必须同步改这里（它是 Lua 契约的 JS 镜像，不是第二套产品逻辑）。
 */

interface IFakeEntry {
  value: string
  expireAt: number | null
}

interface IFakeEvalOptions {
  keys: string[]
  arguments: string[]
}

interface IFakeWebIndex {
  idHash: string
  kind: string
  expiresAt: number
}

const SCRIPT_CREATE = '-- LOGIN_INTENT:CREATE'
const SCRIPT_READ = '-- LOGIN_INTENT:READ'
const SCRIPT_ATTACH = '-- LOGIN_INTENT:ATTACH'
const SCRIPT_APPROVE = '-- LOGIN_INTENT:APPROVE'
const SCRIPT_DENY = '-- LOGIN_INTENT:DENY'
const SCRIPT_CANCEL = '-- LOGIN_INTENT:CANCEL'
const SCRIPT_CONSUME = '-- LOGIN_INTENT:CONSUME'
const SCRIPT_COMPLETE = '-- LOGIN_INTENT:COMPLETE'
const SCRIPT_ABORT = '-- LOGIN_INTENT:ABORT'

function decode<T>(raw: string | null): T | null {
  if (raw === null) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function encode(record: ILoginIntentRecord): string {
  return JSON.stringify(record)
}

function bump(rec: ILoginIntentRecord): void {
  rec.version = (typeof rec.version === 'number' ? rec.version : 0) + 1
}

function sameBinding(
  binding: ILoginIntentAttach | null,
  confirmer: ILoginIntentConfirmer,
): boolean {
  return (
    binding !== null &&
    binding !== undefined &&
    binding.userId === confirmer.userId &&
    binding.deviceId === confirmer.deviceId &&
    binding.sid === confirmer.sid
  )
}

function isTerminal(rec: ILoginIntentRecord): boolean {
  return (
    rec.state === 'CONSUMED' ||
    rec.state === 'DENIED' ||
    rec.state === 'CANCELLED' ||
    rec.state === 'EXPIRED'
  )
}

export class FakeLoginIntentRedis {
  private readonly entries = new Map<string, IFakeEntry>()
  private tail: Promise<unknown> = Promise.resolve()

  /** 每次 eval 的调用参数（测试用来断言键族 / ARGV 不含原文） */
  readonly calls: Array<{ tag: string; keys: string[]; args: string[] }> = []

  async eval(script: string, options: IFakeEvalOptions): Promise<string> {
    const tag = script.split('\n', 1)[0] ?? ''
    this.calls.push({ tag, keys: [...options.keys], args: [...options.arguments] })

    // Redis 单线程：所有 EVAL 串行。这里用 promise 链模拟（同步 execute，无可重入 await）。
    const run = () => this.execute(tag, options.keys, options.arguments)
    const result = this.tail.then(run, run)
    this.tail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  // ── 测试断言辅助 ──────────────────────────────────────────────────────────────

  keys(): string[] {
    return [...this.entries.keys()]
  }

  getRaw(key: string): string | null {
    return this.get(key)
  }

  /** 测试夹具：直接写入一条原始记录（模拟 legacy / 损坏值） */
  setRaw(key: string, value: string, expireAt: number | null = null): void {
    this.entries.set(key, { value, expireAt })
  }

  expireAt(key: string): number | null {
    return this.getEntry(key)?.expireAt ?? null
  }

  clear(): void {
    this.entries.clear()
    this.calls.length = 0
  }

  // ── Redis 子集 ────────────────────────────────────────────────────────────────

  private getEntry(key: string): IFakeEntry | null {
    const entry = this.entries.get(key)
    if (entry === undefined) return null
    if (entry.expireAt !== null && Date.now() >= entry.expireAt) {
      this.entries.delete(key)
      return null
    }
    return entry
  }

  private get(key: string): string | null {
    return this.getEntry(key)?.value ?? null
  }

  private set(key: string, value: string, pxMs: number): void {
    this.entries.set(key, { value, expireAt: Date.now() + Math.max(1, pxMs) })
  }

  private del(key: string): number {
    return this.entries.delete(key) ? 1 : 0
  }

  private exists(key: string): number {
    return this.getEntry(key) === null ? 0 : 1
  }

  private pexpire(key: string, pxMs: number): number {
    const entry = this.getEntry(key)
    if (entry === null) return 0
    entry.expireAt = Date.now() + Math.max(1, pxMs)
    return 1
  }

  private incr(key: string): number {
    const entry = this.getEntry(key)
    const current = entry === null ? 0 : Number(entry.value)
    const next = (Number.isFinite(current) ? current : 0) + 1
    this.entries.set(key, {
      value: String(next),
      expireAt: entry?.expireAt ?? null,
    })
    return next
  }

  // ── 脚本镜像 ──────────────────────────────────────────────────────────────────

  private execute(tag: string, keys: string[], args: string[]): string {
    switch (tag) {
      case SCRIPT_CREATE:
        return this.create(keys, args)
      case SCRIPT_READ:
        return this.read(keys, args)
      case SCRIPT_ATTACH:
        return this.attach(keys, args)
      case SCRIPT_APPROVE:
        return this.approve(keys, args)
      case SCRIPT_DENY:
        return this.deny(keys, args)
      case SCRIPT_CANCEL:
        return this.cancel(keys, args)
      case SCRIPT_CONSUME:
        return this.consume(keys, args)
      case SCRIPT_COMPLETE:
        return this.complete(keys, args)
      case SCRIPT_ABORT:
        return this.abort(keys, args)
      default:
        throw new Error(`FakeLoginIntentRedis: unknown script "${tag}"`)
    }
  }

  private create(keys: string[], args: string[]): string {
    const now = Number(args[11])
    const existing = this.get(keys[1] ?? '')
    if (existing !== null) {
      const index = decode<IFakeWebIndex>(existing)
      if (index !== null && typeof index.idHash === 'string') {
        const oldStateKey = (args[6] ?? '').replace('{idHash}', index.idHash)
        const oldRaw = this.get(oldStateKey)
        if (oldRaw !== null) {
          const old = decode<ILoginIntentRecord>(oldRaw)
          if (old !== null) {
            let active = false
            if (old.state === 'PENDING' || old.state === 'ATTACHED') {
              active = typeof old.attachDeadline === 'number' && now < old.attachDeadline
            } else if (old.state === 'APPROVED') {
              active = typeof old.claimDeadline === 'number' && now < old.claimDeadline
            }
            if (active && typeof old.expiresAt === 'number' && now < old.expiresAt) {
              if (args[9] !== '1' && old.kind === args[12]) {
                return `EXISTING:${index.idHash}|${oldRaw}`
              }
              old.state = 'CANCELLED'
              bump(old)
              old.consumingOwner = null
              old.consumingUntil = null
              this.set(oldStateKey, encode(old), Number(args[10]))
              this.del((args[7] ?? '').replace('{idHash}', index.idHash))
              this.del((args[8] ?? '').replace('{idHash}', index.idHash))
            }
          }
        }
      }
    }
    this.set(keys[0] ?? '', args[0] ?? '', Number(args[1]))
    if (args[2] !== '') {
      this.set(keys[2] ?? '', args[2] ?? '', Number(args[3]))
    }
    this.set(keys[1] ?? '', args[4] ?? '', Number(args[5]))
    return 'CREATED'
  }

  private read(keys: string[], args: string[]): string {
    const now = Number(args[3])
    const raw = this.get(keys[0] ?? '')
    if (raw === null) {
      const indexRaw = this.get(keys[2] ?? '')
      if (indexRaw !== null) {
        const index = decode<IFakeWebIndex>(indexRaw)
        if (
          index !== null &&
          index.idHash === args[4] &&
          typeof index.expiresAt === 'number' &&
          now >= index.expiresAt
        ) {
          return 'EXPIRED'
        }
      }
      return 'MISSING'
    }
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    if (rec.web === null || rec.web === undefined || rec.web.deviceId !== args[1]) {
      return 'MISMATCH'
    }
    if (args[0] === 'device') {
      const stored = this.get(keys[1] ?? '')
      const provided = args[2] ?? ''
      if (stored === null || stored.length !== provided.length || stored !== provided) {
        if (!isTerminal(rec)) {
          const attempts = this.incr(keys[3] ?? '')
          if (attempts === 1) {
            const ttl = typeof rec.expiresAt === 'number' ? Math.max(1, rec.expiresAt - now) : 1
            this.pexpire(keys[3] ?? '', ttl)
          }
          if (attempts >= Number(args[6])) {
            this.del(keys[0] ?? '')
            this.del(keys[1] ?? '')
            this.del(keys[3] ?? '')
          }
        }
        return 'VERIFIER_MISMATCH'
      }
    }
    if (isTerminal(rec)) return `OK:${raw}`
    if (
      rec.state === 'CONSUMING' &&
      typeof rec.consumingUntil === 'number' &&
      now >= rec.consumingUntil
    ) {
      rec.state = 'CONSUMED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[7]))
      return `OK:${encoded}`
    }
    let deadline: number | null = null
    if (rec.state === 'PENDING' || rec.state === 'ATTACHED') {
      deadline = typeof rec.attachDeadline === 'number' ? rec.attachDeadline : null
    } else if (rec.state === 'APPROVED') {
      deadline = typeof rec.claimDeadline === 'number' ? rec.claimDeadline : null
    }
    const expiresAt = typeof rec.expiresAt === 'number' ? rec.expiresAt : null
    if ((deadline !== null && now >= deadline) || (expiresAt !== null && now >= expiresAt)) {
      rec.state = 'EXPIRED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[5]))
      return `EXPIRED:${encoded}`
    }
    return `OK:${raw}`
  }

  private attach(keys: string[], args: string[]): string {
    const raw = this.get(keys[0] ?? '')
    if (raw === null) return 'MISSING'
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    const now = Number(args[1])
    const confirmer = decode<ILoginIntentConfirmer>(args[0] ?? '')
    if (confirmer === null) return 'INVALID'
    if (isTerminal(rec)) return `CONFLICT:${rec.state}`
    if (rec.state === 'CONSUMING') return 'CONFLICT:CONSUMING'
    if (rec.attach !== null && rec.attach !== undefined) {
      if (sameBinding(rec.attach, confirmer)) return `OK:${raw}`
      const attempts = this.incr(keys[1] ?? '')
      if (attempts === 1) {
        const ttl = typeof rec.expiresAt === 'number' ? Math.max(1, rec.expiresAt - now) : 1
        this.pexpire(keys[1] ?? '', ttl)
      }
      if (attempts >= Number(args[3])) {
        this.del(keys[0] ?? '')
        this.del(keys[1] ?? '')
        return 'LIMIT'
      }
      return 'ALREADY_ATTACHED'
    }
    if (rec.state !== 'PENDING') return `CONFLICT:${rec.state}`
    if (typeof rec.attachDeadline === 'number' && now >= rec.attachDeadline) {
      rec.state = 'EXPIRED'
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[2]))
      return `EXPIRED:${encoded}`
    }
    rec.attach = {
      userId: confirmer.userId,
      realm: confirmer.realm,
      deviceId: confirmer.deviceId,
      clientType: confirmer.clientType,
      sid: confirmer.sid,
      at: now,
    }
    rec.state = 'ATTACHED'
    bump(rec)
    const ttl = typeof rec.expiresAt === 'number' ? Math.max(1, rec.expiresAt - now) : 1
    const encoded = encode(rec)
    this.set(keys[0] ?? '', encoded, ttl)
    return `OK:${encoded}`
  }

  private approve(keys: string[], args: string[]): string {
    const raw = this.get(keys[0] ?? '')
    if (raw === null) return 'MISSING'
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    const now = Number(args[2])
    const confirmer = decode<ILoginIntentConfirmer>(args[0] ?? '')
    if (confirmer === null) return 'INVALID'
    const expire = (): string => {
      rec.state = 'EXPIRED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[6]))
      return `EXPIRED:${encoded}`
    }
    if (isTerminal(rec)) return `CONFLICT:${rec.state}`
    if (rec.state === 'CONSUMING') return 'CONFLICT:CONSUMING'
    if (rec.state === 'APPROVED') {
      if (typeof rec.claimDeadline === 'number' && now >= rec.claimDeadline) return expire()
      if (sameBinding(rec.attach, confirmer)) return `OK:${raw}`
      return 'ATTACH_MISMATCH'
    }
    if (rec.state === 'ATTACHED') {
      if (typeof rec.attachDeadline === 'number' && now >= rec.attachDeadline) return expire()
      if (!sameBinding(rec.attach, confirmer)) return 'ATTACH_MISMATCH'
      const claimDeadline = now + Number(args[3])
      let expiresAt = claimDeadline + Number(args[5])
      if (typeof rec.createdAt === 'number') {
        const hardExpiresAt = rec.createdAt + Number(args[4])
        if (hardExpiresAt > expiresAt) expiresAt = hardExpiresAt
      }
      rec.state = 'APPROVED'
      rec.approve = {
        userId: confirmer.userId,
        realm: confirmer.realm,
        method: args[1] ?? 'confirm',
        at: now,
      }
      rec.claimDeadline = claimDeadline
      rec.expiresAt = expiresAt
      bump(rec)
      const ttl = Math.max(1, expiresAt - now)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, ttl)
      if (this.exists(keys[1] ?? '') === 1) this.pexpire(keys[1] ?? '', ttl)
      if (this.exists(keys[2] ?? '') === 1) this.pexpire(keys[2] ?? '', ttl)
      return `OK:${encoded}`
    }
    return `CONFLICT:${rec.state}`
  }

  private deny(keys: string[], args: string[]): string {
    const raw = this.get(keys[0] ?? '')
    if (raw === null) return 'MISSING'
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    const now = Number(args[1])
    const confirmer = decode<ILoginIntentConfirmer>(args[0] ?? '')
    if (confirmer === null) return 'INVALID'
    if (rec.state === 'DENIED') {
      return sameBinding(rec.attach, confirmer) ? `OK:${raw}` : 'ATTACH_MISMATCH'
    }
    if (rec.state === 'CONSUMED' || rec.state === 'CANCELLED' || rec.state === 'EXPIRED') {
      return `CONFLICT:${rec.state}`
    }
    if (rec.state === 'CONSUMING') return 'CONFLICT:CONSUMING'
    if (rec.state !== 'ATTACHED') return `CONFLICT:${rec.state}`
    if (typeof rec.attachDeadline === 'number' && now >= rec.attachDeadline) {
      rec.state = 'EXPIRED'
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[2]))
      return `EXPIRED:${encoded}`
    }
    if (!sameBinding(rec.attach, confirmer)) return 'ATTACH_MISMATCH'
    rec.state = 'DENIED'
    rec.consumingOwner = null
    rec.consumingUntil = null
    bump(rec)
    const encoded = encode(rec)
    this.set(keys[0] ?? '', encoded, Number(args[2]))
    return `OK:${encoded}`
  }

  private cancel(keys: string[], args: string[]): string {
    const now = Number(args[1])
    const raw = this.get(keys[0] ?? '')
    if (raw === null) {
      const indexRaw = this.get(keys[1] ?? '')
      if (indexRaw !== null) {
        const index = decode<IFakeWebIndex>(indexRaw)
        if (
          index !== null &&
          index.idHash === args[4] &&
          typeof index.expiresAt === 'number' &&
          now >= index.expiresAt
        ) {
          return 'EXPIRED'
        }
      }
      return 'MISSING'
    }
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    if (rec.web === null || rec.web === undefined || rec.web.deviceId !== args[0]) {
      return 'MISMATCH'
    }
    if (isTerminal(rec)) return `OK:${raw}`
    if (rec.state === 'CONSUMING') {
      if (typeof rec.consumingUntil === 'number' && now < rec.consumingUntil) {
        return 'CONFLICT:CONSUMING'
      }
      rec.state = 'CONSUMED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[3]))
      return 'CONFLICT:CONSUMED'
    }
    let deadline: number | null = null
    if (rec.state === 'PENDING' || rec.state === 'ATTACHED') {
      deadline = typeof rec.attachDeadline === 'number' ? rec.attachDeadline : null
    } else if (rec.state === 'APPROVED') {
      deadline = typeof rec.claimDeadline === 'number' ? rec.claimDeadline : null
    }
    const expiresAt = typeof rec.expiresAt === 'number' ? rec.expiresAt : null
    if ((deadline !== null && now >= deadline) || (expiresAt !== null && now >= expiresAt)) {
      rec.state = 'EXPIRED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[2]))
      return `EXPIRED:${encoded}`
    }
    rec.state = 'CANCELLED'
    rec.consumingOwner = null
    rec.consumingUntil = null
    bump(rec)
    const encoded = encode(rec)
    this.set(keys[0] ?? '', encoded, Number(args[2]))
    return `OK:${encoded}`
  }

  private consume(keys: string[], args: string[]): string {
    const now = Number(args[3])
    const raw = this.get(keys[0] ?? '')
    if (raw === null) {
      const indexRaw = this.get(keys[2] ?? '')
      if (indexRaw !== null) {
        const index = decode<IFakeWebIndex>(indexRaw)
        if (
          index !== null &&
          index.idHash === args[4] &&
          typeof index.expiresAt === 'number' &&
          now >= index.expiresAt
        ) {
          return 'EXPIRED'
        }
      }
      return 'MISSING'
    }
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    if (rec.web === null || rec.web === undefined || rec.web.deviceId !== args[1]) {
      return 'MISMATCH'
    }
    if (args[0] === 'device') {
      const stored = this.get(keys[1] ?? '')
      const provided = args[2] ?? ''
      if (stored === null || stored.length !== provided.length || stored !== provided) {
        if (!isTerminal(rec)) {
          const attempts = this.incr(keys[3] ?? '')
          if (attempts === 1) {
            const ttl = typeof rec.expiresAt === 'number' ? Math.max(1, rec.expiresAt - now) : 1
            this.pexpire(keys[3] ?? '', ttl)
          }
          if (attempts >= Number(args[9])) {
            this.del(keys[0] ?? '')
            this.del(keys[1] ?? '')
            this.del(keys[3] ?? '')
          }
        }
        return 'VERIFIER_MISMATCH'
      }
    }
    if (rec.state === 'CONSUMED' || rec.state === 'DENIED' || rec.state === 'CANCELLED') {
      return `CONFLICT:${rec.state}`
    }
    if (rec.state === 'EXPIRED') return `EXPIRED:${raw}`
    if (rec.state === 'CONSUMING') {
      if (typeof rec.consumingUntil === 'number' && now < rec.consumingUntil) {
        return 'CONFLICT:CONSUMING'
      }
      rec.state = 'CONSUMED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[8]))
      return 'CONFLICT:CONSUMED'
    }
    if (rec.state !== 'APPROVED') return `CONFLICT:${rec.state}`
    if (
      (typeof rec.claimDeadline === 'number' && now >= rec.claimDeadline) ||
      (typeof rec.expiresAt === 'number' && now >= rec.expiresAt)
    ) {
      rec.state = 'EXPIRED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, Number(args[7]))
      return `EXPIRED:${encoded}`
    }
    if (
      rec.attach === null ||
      rec.attach === undefined ||
      rec.approve === null ||
      rec.approve === undefined
    ) {
      return `REALM_MISMATCH:${rec.state}`
    }
    // 镜像 Lua CONSUME：legacy 缺字段按 admin-only；目标 / 允许域与 attach / approve 严格校验
    const legacy =
      rec.targetRealm === undefined &&
      (rec.allowedRealms === undefined || rec.allowedRealms === null)
    const targetRealm = legacy ? 'admin' : rec.targetRealm
    const allowedRealms = legacy ? ['admin'] : rec.allowedRealms
    if (!Array.isArray(allowedRealms) || allowedRealms.length === 0) {
      return `REALM_MISMATCH:${rec.state}`
    }
    if (
      typeof rec.attach.realm !== 'string' ||
      rec.attach.realm !== rec.approve.realm ||
      (targetRealm !== null && rec.attach.realm !== targetRealm) ||
      !allowedRealms.includes(rec.attach.realm)
    ) {
      return `REALM_MISMATCH:${rec.state}`
    }
    rec.state = 'CONSUMING'
    rec.consumingOwner = args[5] ?? null
    rec.consumingUntil = now + Number(args[6])
    bump(rec)
    const ttl = typeof rec.expiresAt === 'number' ? Math.max(1, rec.expiresAt - now) : 1
    const encoded = encode(rec)
    this.set(keys[0] ?? '', encoded, ttl)
    return `OK:${encoded}`
  }

  private complete(keys: string[], args: string[]): string {
    const raw = this.get(keys[0] ?? '')
    if (raw === null) return 'MISSING'
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    const now = Number(args[1])
    if (rec.state === 'CONSUMED') return `OK:${raw}`
    if (rec.state !== 'CONSUMING') return `CONFLICT:${rec.state}`
    const untilMs = typeof rec.consumingUntil === 'number' ? rec.consumingUntil : null
    const ownerMatches = rec.consumingOwner === args[0]
    rec.state = 'CONSUMED'
    rec.consumingOwner = null
    rec.consumingUntil = null
    bump(rec)
    const encoded = encode(rec)
    this.set(keys[0] ?? '', encoded, Number(args[2]))
    if (this.exists(keys[1] ?? '') === 1) this.pexpire(keys[1] ?? '', Number(args[2]))
    if (ownerMatches && untilMs !== null && now < untilMs) {
      return `OK:${encoded}`
    }
    return `LEASE_LOST:${encoded}`
  }

  private abort(keys: string[], args: string[]): string {
    const raw = this.get(keys[0] ?? '')
    if (raw === null) return 'MISSING'
    const rec = decode<ILoginIntentRecord>(raw)
    if (rec === null) return 'INVALID'
    const now = Number(args[1])
    if (rec.state === 'CONSUMED') return 'CONFLICT:CONSUMED'
    if (rec.state !== 'CONSUMING') return `CONFLICT:${rec.state}`
    const untilMs = typeof rec.consumingUntil === 'number' ? rec.consumingUntil : null
    const ownerMatches = rec.consumingOwner === args[0]
    if (ownerMatches && untilMs !== null && now < untilMs) {
      if (typeof rec.expiresAt === 'number' && now >= rec.expiresAt) {
        rec.state = 'EXPIRED'
        rec.consumingOwner = null
        rec.consumingUntil = null
        bump(rec)
        const encoded = encode(rec)
        this.set(keys[0] ?? '', encoded, Number(args[3]))
        if (this.exists(keys[1] ?? '') === 1) this.pexpire(keys[1] ?? '', Number(args[3]))
        return `EXPIRED:${encoded}`
      }
      rec.state = 'APPROVED'
      rec.consumingOwner = null
      rec.consumingUntil = null
      bump(rec)
      const ttl = typeof rec.expiresAt === 'number' ? Math.max(1, rec.expiresAt - now) : 1
      const encoded = encode(rec)
      this.set(keys[0] ?? '', encoded, ttl)
      if (this.exists(keys[1] ?? '') === 1) this.pexpire(keys[1] ?? '', ttl)
      return `OK:${encoded}`
    }
    rec.state = 'CONSUMED'
    rec.consumingOwner = null
    rec.consumingUntil = null
    bump(rec)
    const encoded = encode(rec)
    this.set(keys[0] ?? '', encoded, Number(args[2]))
    if (this.exists(keys[1] ?? '') === 1) this.pexpire(keys[1] ?? '', Number(args[2]))
    return `LEASE_LOST:${encoded}`
  }
}
