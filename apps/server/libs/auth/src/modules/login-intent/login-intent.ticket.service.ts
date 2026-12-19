import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type {
  ILoginIntentApproveInput,
  ILoginIntentAttachInput,
  ILoginIntentConsumeInput,
  ILoginIntentConsumeSuccess,
  ILoginIntentCreateInput,
  ILoginIntentCreateSuccess,
  ILoginIntentDenyInput,
  ILoginIntentFailure,
  ILoginIntentFailureReason,
  ILoginIntentHandle,
  ILoginIntentKind,
  ILoginIntentLeaseInput,
  ILoginIntentRecord,
  ILoginIntentView,
  ILoginIntentViewSuccess,
  ILoginIntentWebContext,
  ILoginIntentWebScopedInput,
  LoginIntentResult,
} from './login-intent.types'
import { randomBytes, randomInt } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AppTechCacheService, getWalnutAdminCacheKey } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import {
  CARRIER_REALM_CEILING,
  isChannelAllowedForRealm,
  isChannelAllowedOnCarrier,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  LOGIN_CHANNEL_POLICY,
  LoginChannel,
  Realm,
} from '@walnut/contract'
import {
  getLoginIntentRef,
  hashLoginIntentHandle,
  isLoginIntentState,
  LOGIN_INTENT_ATTACH_WINDOW_MS,
  LOGIN_INTENT_CLAIM_SLACK_MS,
  LOGIN_INTENT_CLAIM_WINDOW_MS,
  LOGIN_INTENT_CONSUMED_TOMBSTONE_MS,
  LOGIN_INTENT_CONSUMING_LEASE_MS,
  LOGIN_INTENT_HARD_WINDOW_MS,
  LOGIN_INTENT_MAX_ATTEMPTS,
  LOGIN_INTENT_TERMINAL_TOMBSTONE_MS,
  LOGIN_INTENT_WEB_INDEX_TTL_MS,
  LoginIntentFailureReason,
  LoginIntentKind,
  LoginIntentState,
} from './login-intent.types'

/**
 * Login intent 状态机（计划 §2.2 / §2.6）。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 * 所有读写都在单键 / 多键 Lua 内完成（Redis 单线程 ⇒ 同一张票串行）；进程内无状态。
 * 键族走 H0 常量 + `getWalnutAdminCacheKey`；键里只有 `sha256(handle)`，值不含原文。
 * verifier 在 Lua 内做等长 hex 比较（不是 timingSafeEqual；256-bit 随机值 + 限流 + 统一码兜底）。
 * `consumingOwner` 由服务端生成、只在一次签发生命周期内有效；`consumingUntil` 判定租约。
 * 业务失败走 `LoginIntentResult`，本文件不抛 HTTP 异常；Redis 故障向上抛（fail-closed）。
 */

/** 脚本首行标记：`__tests__` 的 fake Redis 按它分派并镜像同一语义 */
const SCRIPT_CREATE = '-- LOGIN_INTENT:CREATE'
const SCRIPT_READ = '-- LOGIN_INTENT:READ'
const SCRIPT_ATTACH = '-- LOGIN_INTENT:ATTACH'
const SCRIPT_APPROVE = '-- LOGIN_INTENT:APPROVE'
const SCRIPT_DENY = '-- LOGIN_INTENT:DENY'
const SCRIPT_CANCEL = '-- LOGIN_INTENT:CANCEL'
const SCRIPT_CONSUME = '-- LOGIN_INTENT:CONSUME'
const SCRIPT_COMPLETE = '-- LOGIN_INTENT:COMPLETE'
const SCRIPT_ABORT = '-- LOGIN_INTENT:ABORT'

/**
 * 创建：同设备活跃票幂等 + `replace=true` 先取消旧票 + 新票状态 / 索引 / verifier
 * 三键一次写入。返回：
 * `EXISTING:<idHash>|<recordJson>` | `CREATED`
 */
const LUA_CREATE = `${SCRIPT_CREATE}
local now = tonumber(ARGV[12])
local requestedKind = ARGV[13]
local existing = redis.call('GET', KEYS[2])
if existing then
  local okIndex, index = pcall(cjson.decode, existing)
  if okIndex and type(index) == 'table' and type(index.idHash) == 'string' then
    local oldStateKey = string.gsub(ARGV[7], '{idHash}', index.idHash, 1)
    local oldRaw = redis.call('GET', oldStateKey)
    if oldRaw then
      local okState, old = pcall(cjson.decode, oldRaw)
      if okState and type(old) == 'table' then
        local attachDeadline = tonumber(old.attachDeadline)
        local claimDeadline = tonumber(old.claimDeadline)
        local expiresAt = tonumber(old.expiresAt)
        local active = false
        if old.state == 'PENDING' or old.state == 'ATTACHED' then
          active = attachDeadline ~= nil and now < attachDeadline
        elseif old.state == 'APPROVED' then
          active = claimDeadline ~= nil and now < claimDeadline
        end
        if active and expiresAt ~= nil and now < expiresAt then
          if ARGV[10] ~= '1' and old.kind == requestedKind then
            return 'EXISTING:' .. index.idHash .. '|' .. oldRaw
          end
          old.state = 'CANCELLED'
          old.version = (tonumber(old.version) or 0) + 1
          old.consumingOwner = cjson.null
          old.consumingUntil = cjson.null
          local oldVerifierKey = string.gsub(ARGV[8], '{idHash}', index.idHash, 1)
          local oldAttemptsKey = string.gsub(ARGV[9], '{idHash}', index.idHash, 1)
          redis.call('SET', oldStateKey, cjson.encode(old), 'PX', tonumber(ARGV[11]))
          redis.call('DEL', oldVerifierKey)
          redis.call('DEL', oldAttemptsKey)
        end
      end
    end
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
if ARGV[3] ~= '' then
  redis.call('SET', KEYS[3], ARGV[3], 'PX', tonumber(ARGV[4]))
end
redis.call('SET', KEYS[2], ARGV[5], 'PX', tonumber(ARGV[6]))
return 'CREATED'
`

/**
 * 读取（status）：先 proof（Web device，device 流再加 verifier），再惰性收敛
 * （CONSUMING 租约过期 → CONSUMED；attach / claim / 硬 TTL 到期 → EXPIRED）。
 * 返回 `OK:<json>` | `EXPIRED`（索引判定） | `EXPIRED:<json>` | `MISSING` |
 * `INVALID` | `MISMATCH` | `VERIFIER_MISMATCH`
 */
const LUA_READ = `${SCRIPT_READ}
local now = tonumber(ARGV[4])
local raw = redis.call('GET', KEYS[1])
if not raw then
  local indexRaw = redis.call('GET', KEYS[3])
  if indexRaw then
    local okIndex, index = pcall(cjson.decode, indexRaw)
    if okIndex and type(index) == 'table' and index.idHash == ARGV[5]
      and type(index.expiresAt) == 'number' and now >= index.expiresAt then
      return 'EXPIRED'
    end
  end
  return 'MISSING'
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
if type(rec.web) ~= 'table' or rec.web.deviceId ~= ARGV[2] then return 'MISMATCH' end
if ARGV[1] == 'device' then
  local stored = redis.call('GET', KEYS[2])
  local provided = ARGV[3]
  if type(stored) ~= 'string' or string.len(stored) ~= string.len(provided) or stored ~= provided then
    local terminal = rec.state == 'CONSUMED' or rec.state == 'DENIED'
      or rec.state == 'CANCELLED' or rec.state == 'EXPIRED'
    if not terminal then
      local attempts = redis.call('INCR', KEYS[4])
      if attempts == 1 then
        local ttl = 1
        local expiresAt = tonumber(rec.expiresAt)
        if expiresAt ~= nil then ttl = expiresAt - now end
        if ttl < 1 then ttl = 1 end
        redis.call('PEXPIRE', KEYS[4], ttl)
      end
      if attempts >= tonumber(ARGV[7]) then
        redis.call('DEL', KEYS[1])
        redis.call('DEL', KEYS[2])
        redis.call('DEL', KEYS[4])
      end
    end
    return 'VERIFIER_MISMATCH'
  end
end
if rec.state == 'CONSUMED' or rec.state == 'DENIED' or rec.state == 'CANCELLED' or rec.state == 'EXPIRED' then
  return 'OK:' .. raw
end
if rec.state == 'CONSUMING' and type(rec.consumingUntil) == 'number' and now >= rec.consumingUntil then
  rec.state = 'CONSUMED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[8]))
  return 'OK:' .. encoded
end
local deadline = nil
if rec.state == 'PENDING' or rec.state == 'ATTACHED' then
  deadline = tonumber(rec.attachDeadline)
elseif rec.state == 'APPROVED' then
  deadline = tonumber(rec.claimDeadline)
end
local expiresAt = tonumber(rec.expiresAt)
if (deadline ~= nil and now >= deadline) or (expiresAt ~= nil and now >= expiresAt) then
  rec.state = 'EXPIRED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[6]))
  return 'EXPIRED:' .. encoded
end
return 'OK:' .. raw
`

/**
 * 确认端首次绑定（scan / attach）：PENDING → ATTACHED；同绑定幂等；不同绑定计数
 * （达上限删票 → LIMIT）；attachDeadline 到期 → EXPIRED。
 * 返回 `OK:<json>` | `CONFLICT:<state>` | `EXPIRED:<json>` | `MISSING` | `INVALID` |
 * `ALREADY_ATTACHED` | `LIMIT`
 */
const LUA_ATTACH = `${SCRIPT_ATTACH}
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
local now = tonumber(ARGV[2])
local confirmer = cjson.decode(ARGV[1])
local function sameBinding(binding)
  return type(binding) == 'table'
    and binding.userId == confirmer.userId
    and binding.deviceId == confirmer.deviceId
    and binding.sid == confirmer.sid
end
if rec.state == 'CONSUMED' or rec.state == 'DENIED' or rec.state == 'CANCELLED' or rec.state == 'EXPIRED' then
  return 'CONFLICT:' .. rec.state
end
if rec.state == 'CONSUMING' then return 'CONFLICT:CONSUMING' end
if type(rec.attach) == 'table' then
  if sameBinding(rec.attach) then return 'OK:' .. raw end
  local attempts = redis.call('INCR', KEYS[2])
  if attempts == 1 then
    local ttl = 1
    local expiresAt = tonumber(rec.expiresAt)
    if expiresAt ~= nil then ttl = expiresAt - now end
    if ttl < 1 then ttl = 1 end
    redis.call('PEXPIRE', KEYS[2], ttl)
  end
  if attempts >= tonumber(ARGV[4]) then
    redis.call('DEL', KEYS[1])
    redis.call('DEL', KEYS[2])
    return 'LIMIT'
  end
  return 'ALREADY_ATTACHED'
end
if rec.state ~= 'PENDING' then return 'CONFLICT:' .. rec.state end
local attachDeadline = tonumber(rec.attachDeadline)
if attachDeadline ~= nil and now >= attachDeadline then
  rec.state = 'EXPIRED'
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
  return 'EXPIRED:' .. encoded
end
rec.attach = {
  userId = confirmer.userId,
  realm = confirmer.realm,
  deviceId = confirmer.deviceId,
  clientType = confirmer.clientType,
  sid = confirmer.sid,
  at = now,
}
rec.state = 'ATTACHED'
rec.version = (tonumber(rec.version) or 0) + 1
local expiresAt = tonumber(rec.expiresAt)
local ttl = 1
if expiresAt ~= nil then ttl = expiresAt - now end
if ttl < 1 then ttl = 1 end
local encoded = cjson.encode(rec)
redis.call('SET', KEYS[1], encoded, 'PX', ttl)
return 'OK:' .. encoded
`

/**
 * 确认端批准：ATTACHED → APPROVED；写 claimDeadline 与按 `max(created+180s,
 * claimDeadline+10s)` 延长的 expiresAt（同一脚本内延长 VERIFIER TTL）；attachDeadline
 * 到期 → EXPIRED；同绑定已 APPROVED 幂等。返回 `OK:<json>` | `CONFLICT:<state>` |
 * `EXPIRED:<json>` | `ATTACH_MISMATCH` | `MISSING` | `INVALID`
 */
const LUA_APPROVE = `${SCRIPT_APPROVE}
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
local now = tonumber(ARGV[3])
local confirmer = cjson.decode(ARGV[1])
local function sameBinding(binding)
  return type(binding) == 'table'
    and binding.userId == confirmer.userId
    and binding.deviceId == confirmer.deviceId
    and binding.sid == confirmer.sid
end
local function expire()
  rec.state = 'EXPIRED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[7]))
  return 'EXPIRED:' .. encoded
end
if rec.state == 'CONSUMED' or rec.state == 'DENIED' or rec.state == 'CANCELLED' or rec.state == 'EXPIRED' then
  return 'CONFLICT:' .. rec.state
end
if rec.state == 'CONSUMING' then return 'CONFLICT:CONSUMING' end
if rec.state == 'APPROVED' then
  local claimDeadline = tonumber(rec.claimDeadline)
  if claimDeadline ~= nil and now >= claimDeadline then return expire() end
  if sameBinding(rec.attach) then return 'OK:' .. raw end
  return 'ATTACH_MISMATCH'
end
if rec.state == 'ATTACHED' then
  local attachDeadline = tonumber(rec.attachDeadline)
  if attachDeadline ~= nil and now >= attachDeadline then return expire() end
  if not sameBinding(rec.attach) then return 'ATTACH_MISMATCH' end
  local claimDeadline = now + tonumber(ARGV[4])
  local expiresAt = claimDeadline + tonumber(ARGV[6])
  local createdAt = tonumber(rec.createdAt)
  if createdAt ~= nil then
    local hardExpiresAt = createdAt + tonumber(ARGV[5])
    if hardExpiresAt > expiresAt then expiresAt = hardExpiresAt end
  end
  rec.state = 'APPROVED'
  rec.approve = {
    userId = confirmer.userId,
    realm = confirmer.realm,
    method = ARGV[2],
    at = now,
  }
  rec.claimDeadline = claimDeadline
  rec.expiresAt = expiresAt
  rec.version = (tonumber(rec.version) or 0) + 1
  local ttl = expiresAt - now
  if ttl < 1 then ttl = 1 end
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', ttl)
  if redis.call('EXISTS', KEYS[2]) == 1 then
    redis.call('PEXPIRE', KEYS[2], ttl)
  end
  if redis.call('EXISTS', KEYS[3]) == 1 then
    redis.call('PEXPIRE', KEYS[3], ttl)
  end
  return 'OK:' .. encoded
end
return 'CONFLICT:' .. rec.state
`

/**
 * 确认端拒绝：ATTACHED → DENIED（tombstone 120s）；同绑定重复拒绝幂等。
 * 返回 `OK:<json>` | `CONFLICT:<state>` | `EXPIRED:<json>` | `ATTACH_MISMATCH` |
 * `MISSING` | `INVALID`
 */
const LUA_DENY = `${SCRIPT_DENY}
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
local now = tonumber(ARGV[2])
local confirmer = cjson.decode(ARGV[1])
local function sameBinding(binding)
  return type(binding) == 'table'
    and binding.userId == confirmer.userId
    and binding.deviceId == confirmer.deviceId
    and binding.sid == confirmer.sid
end
if rec.state == 'DENIED' then
  if sameBinding(rec.attach) then return 'OK:' .. raw end
  return 'ATTACH_MISMATCH'
end
if rec.state == 'CONSUMED' or rec.state == 'CANCELLED' or rec.state == 'EXPIRED' then
  return 'CONFLICT:' .. rec.state
end
if rec.state == 'CONSUMING' then return 'CONFLICT:CONSUMING' end
if rec.state ~= 'ATTACHED' then return 'CONFLICT:' .. rec.state end
local attachDeadline = tonumber(rec.attachDeadline)
if attachDeadline ~= nil and now >= attachDeadline then
  rec.state = 'EXPIRED'
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
  return 'EXPIRED:' .. encoded
end
if not sameBinding(rec.attach) then return 'ATTACH_MISMATCH' end
rec.state = 'DENIED'
rec.consumingOwner = cjson.null
rec.consumingUntil = cjson.null
rec.version = (tonumber(rec.version) or 0) + 1
local encoded = cjson.encode(rec)
redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
return 'OK:' .. encoded
`

/**
 * Web 取消：非终态 → CANCELLED；终态幂等返回当前记录；到期 → EXPIRED；
 * CONSUMING 租约内 → CONFLICT（不能取消在途签发），租约过期 → 收敛 CONSUMED。
 * 返回 `OK:<json>` | `EXPIRED` | `EXPIRED:<json>` | `CONFLICT:<state>` | `MISMATCH` |
 * `MISSING` | `INVALID`
 */
const LUA_CANCEL = `${SCRIPT_CANCEL}
local now = tonumber(ARGV[2])
local raw = redis.call('GET', KEYS[1])
if not raw then
  local indexRaw = redis.call('GET', KEYS[2])
  if indexRaw then
    local okIndex, index = pcall(cjson.decode, indexRaw)
    if okIndex and type(index) == 'table' and index.idHash == ARGV[5]
      and type(index.expiresAt) == 'number' and now >= index.expiresAt then
      return 'EXPIRED'
    end
  end
  return 'MISSING'
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
if type(rec.web) ~= 'table' or rec.web.deviceId ~= ARGV[1] then return 'MISMATCH' end
if rec.state == 'CONSUMED' or rec.state == 'DENIED' or rec.state == 'CANCELLED' or rec.state == 'EXPIRED' then
  return 'OK:' .. raw
end
if rec.state == 'CONSUMING' then
  local untilMs = tonumber(rec.consumingUntil)
  if untilMs ~= nil and now < untilMs then return 'CONFLICT:CONSUMING' end
  rec.state = 'CONSUMED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[4]))
  return 'CONFLICT:CONSUMED'
end
local deadline = nil
if rec.state == 'PENDING' or rec.state == 'ATTACHED' then
  deadline = tonumber(rec.attachDeadline)
elseif rec.state == 'APPROVED' then
  deadline = tonumber(rec.claimDeadline)
end
local expiresAt = tonumber(rec.expiresAt)
if (deadline ~= nil and now >= deadline) or (expiresAt ~= nil and now >= expiresAt) then
  rec.state = 'EXPIRED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
  return 'EXPIRED:' .. encoded
end
rec.state = 'CANCELLED'
rec.consumingOwner = cjson.null
rec.consumingUntil = cjson.null
rec.version = (tonumber(rec.version) or 0) + 1
local encoded = cjson.encode(rec)
redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
return 'OK:' .. encoded
`

/**
 * 兑换抢占（exchange / claim）：APPROVED → CONSUMING（owner + 租约），同一脚本内完成
 * Web device / verifier / realm（I15）校验。返回 `OK:<json>` | `EXPIRED` |
 * `EXPIRED:<json>` | `CONFLICT:<state>` | `REALM_MISMATCH` | `MISMATCH` |
 * `VERIFIER_MISMATCH` | `MISSING` | `INVALID`
 */
const LUA_CONSUME = `${SCRIPT_CONSUME}
local now = tonumber(ARGV[4])
local raw = redis.call('GET', KEYS[1])
if not raw then
  local indexRaw = redis.call('GET', KEYS[3])
  if indexRaw then
    local okIndex, index = pcall(cjson.decode, indexRaw)
    if okIndex and type(index) == 'table' and index.idHash == ARGV[5]
      and type(index.expiresAt) == 'number' and now >= index.expiresAt then
      return 'EXPIRED'
    end
  end
  return 'MISSING'
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
if type(rec.web) ~= 'table' or rec.web.deviceId ~= ARGV[2] then return 'MISMATCH' end
if ARGV[1] == 'device' then
  local stored = redis.call('GET', KEYS[2])
  local provided = ARGV[3]
  if type(stored) ~= 'string' or string.len(stored) ~= string.len(provided) or stored ~= provided then
    local terminal = rec.state == 'CONSUMED' or rec.state == 'DENIED'
      or rec.state == 'CANCELLED' or rec.state == 'EXPIRED'
    if not terminal then
      local attempts = redis.call('INCR', KEYS[4])
      if attempts == 1 then
        local ttl = 1
        local expiresAt = tonumber(rec.expiresAt)
        if expiresAt ~= nil then ttl = expiresAt - now end
        if ttl < 1 then ttl = 1 end
        redis.call('PEXPIRE', KEYS[4], ttl)
      end
      if attempts >= tonumber(ARGV[10]) then
        redis.call('DEL', KEYS[1])
        redis.call('DEL', KEYS[2])
        redis.call('DEL', KEYS[4])
      end
    end
    return 'VERIFIER_MISMATCH'
  end
end
if rec.state == 'CONSUMED' or rec.state == 'DENIED' or rec.state == 'CANCELLED' then
  return 'CONFLICT:' .. rec.state
end
if rec.state == 'EXPIRED' then return 'EXPIRED:' .. raw end
if rec.state == 'CONSUMING' then
  local untilMs = tonumber(rec.consumingUntil)
  if untilMs ~= nil and now < untilMs then return 'CONFLICT:CONSUMING' end
  rec.state = 'CONSUMED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[9]))
  return 'CONFLICT:CONSUMED'
end
if rec.state ~= 'APPROVED' then return 'CONFLICT:' .. rec.state end
local claimDeadline = tonumber(rec.claimDeadline)
local expiresAt = tonumber(rec.expiresAt)
if (claimDeadline ~= nil and now >= claimDeadline) or (expiresAt ~= nil and now >= expiresAt) then
  rec.state = 'EXPIRED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[8]))
  return 'EXPIRED:' .. encoded
end
local attach = rec.attach
local approve = rec.approve
if type(attach) ~= 'table' or type(approve) ~= 'table' then
  return 'REALM_MISMATCH:' .. rec.state
end
local targetRealm = rec.targetRealm
local allowedRealms = rec.allowedRealms
if targetRealm == nil and allowedRealms == nil then
  -- legacy v1：缺字段按 admin-only 解释（不把旧 admin 票放宽给 app 会话）
  targetRealm = 'admin'
  allowedRealms = {'admin'}
end
if type(allowedRealms) ~= 'table' or #allowedRealms == 0 then
  return 'REALM_MISMATCH:' .. rec.state
end
if type(attach.realm) ~= 'string' or attach.realm ~= approve.realm then
  return 'REALM_MISMATCH:' .. rec.state
end
if targetRealm ~= nil and targetRealm ~= cjson.null and attach.realm ~= targetRealm then
  return 'REALM_MISMATCH:' .. rec.state
end
local realmAllowed = false
for _, allowedRealm in ipairs(allowedRealms) do
  if allowedRealm == attach.realm then
    realmAllowed = true
  end
end
if not realmAllowed then
  return 'REALM_MISMATCH:' .. rec.state
end
rec.state = 'CONSUMING'
rec.consumingOwner = ARGV[6]
rec.consumingUntil = now + tonumber(ARGV[7])
rec.version = (tonumber(rec.version) or 0) + 1
local ttl = 1
if expiresAt ~= nil then ttl = expiresAt - now end
if ttl < 1 then ttl = 1 end
local encoded = cjson.encode(rec)
redis.call('SET', KEYS[1], encoded, 'PX', ttl)
return 'OK:' .. encoded
`

/**
 * 签发成功：CONSUMING + 同 owner + 租约内 → CONSUMED（tombstone 600s）。
 * 租约过期 / owner 不符 → 直接收敛 CONSUMED（fail-closed，不回 APPROVED）并返回 LEASE_LOST。
 * 返回 `OK:<json>` | `LEASE_LOST:<json>` | `CONFLICT:<state>` | `MISSING` | `INVALID`
 */
const LUA_COMPLETE = `${SCRIPT_COMPLETE}
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
local now = tonumber(ARGV[2])
if rec.state == 'CONSUMED' then return 'OK:' .. raw end
if rec.state ~= 'CONSUMING' then return 'CONFLICT:' .. rec.state end
local untilMs = tonumber(rec.consumingUntil)
local ownerMatches = rec.consumingOwner == ARGV[1]
rec.state = 'CONSUMED'
rec.consumingOwner = cjson.null
rec.consumingUntil = cjson.null
rec.version = (tonumber(rec.version) or 0) + 1
local encoded = cjson.encode(rec)
redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
if redis.call('EXISTS', KEYS[2]) == 1 then
  redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[3]))
end
if ownerMatches and untilMs ~= nil and now < untilMs then
  return 'OK:' .. encoded
end
return 'LEASE_LOST:' .. encoded
`

/**
 * 签发失败回滚：CONSUMING + 同 owner + 租约内 → APPROVED；否则收敛 CONSUMED（fail-closed）。
 * 返回 `OK:<json>` | `LEASE_LOST:<json>` | `EXPIRED:<json>` | `CONFLICT:<state>` |
 * `MISSING` | `INVALID`
 */
const LUA_ABORT = `${SCRIPT_ABORT}
local raw = redis.call('GET', KEYS[1])
if not raw then return 'MISSING' end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' then return 'INVALID' end
local now = tonumber(ARGV[2])
if rec.state == 'CONSUMED' then return 'CONFLICT:CONSUMED' end
if rec.state ~= 'CONSUMING' then return 'CONFLICT:' .. rec.state end
local untilMs = tonumber(rec.consumingUntil)
local ownerMatches = rec.consumingOwner == ARGV[1]
if ownerMatches and untilMs ~= nil and now < untilMs then
  local expiresAt = tonumber(rec.expiresAt)
  if expiresAt ~= nil and now >= expiresAt then
    rec.state = 'EXPIRED'
    rec.consumingOwner = cjson.null
    rec.consumingUntil = cjson.null
    rec.version = (tonumber(rec.version) or 0) + 1
    local encoded = cjson.encode(rec)
    redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[4]))
    if redis.call('EXISTS', KEYS[2]) == 1 then
      redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[4]))
    end
    return 'EXPIRED:' .. encoded
  end
  rec.state = 'APPROVED'
  rec.consumingOwner = cjson.null
  rec.consumingUntil = cjson.null
  rec.version = (tonumber(rec.version) or 0) + 1
  local ttl = 1
  if expiresAt ~= nil then ttl = expiresAt - now end
  if ttl < 1 then ttl = 1 end
  local encoded = cjson.encode(rec)
  redis.call('SET', KEYS[1], encoded, 'PX', ttl)
  if redis.call('EXISTS', KEYS[2]) == 1 then
    redis.call('PEXPIRE', KEYS[2], ttl)
  end
  return 'OK:' .. encoded
end
rec.state = 'CONSUMED'
rec.consumingOwner = cjson.null
rec.consumingUntil = cjson.null
rec.version = (tonumber(rec.version) or 0) + 1
local encoded = cjson.encode(rec)
redis.call('SET', KEYS[1], encoded, 'PX', tonumber(ARGV[3]))
if redis.call('EXISTS', KEYS[2]) == 1 then
  redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[3]))
end
return 'LEASE_LOST:' .. encoded
`

interface IParsedScriptResult {
  tag: string
  payload: string | null
}

interface IReadableHandle {
  kind: ILoginIntentKind
  secret: string
  verifier: string | null
}

function parseScriptResult(raw: unknown): IParsedScriptResult {
  const text = typeof raw === 'string' ? raw : String(raw ?? '')
  if (text === '') {
    return { tag: 'INVALID', payload: null }
  }
  const separator = text.indexOf(':')
  if (separator === -1) {
    return { tag: text, payload: null }
  }
  return { tag: text.slice(0, separator), payload: text.slice(separator + 1) }
}

function parseRecord(payload: string | null): ILoginIntentRecord | null {
  if (payload === null || payload === '') return null
  try {
    const parsed = JSON.parse(payload) as unknown
    if (parsed === null || typeof parsed !== 'object') return null
    const record = parsed as ILoginIntentRecord
    if (typeof record.state !== 'string' || typeof record.version !== 'number') return null
    return record
  } catch {
    return null
  }
}

/**
 * 票目标域 / 允许域归一：legacy v1 记录缺字段按 admin-only 解释（fail-safe：
 * 绝不让旧 admin 票被 app 会话确认）。字段存在但非法同样收紧为 admin-only。
 */
export function normalizeLoginIntentRealms(record: {
  targetRealm?: IWalnutAdminRealm | null
  allowedRealms?: readonly IWalnutAdminRealm[]
}): { targetRealm: IWalnutAdminRealm | null; allowedRealms: readonly IWalnutAdminRealm[] } {
  const hasTarget = Object.hasOwn(record, 'targetRealm') && record.targetRealm !== undefined
  const hasAllowed = Object.hasOwn(record, 'allowedRealms') && record.allowedRealms !== undefined

  if (!hasTarget && !hasAllowed) {
    return {
      targetRealm: Realm.ADMIN,
      allowedRealms: Object.freeze([Realm.ADMIN]),
    }
  }

  const rawTarget = record.targetRealm
  const targetRealm =
    rawTarget === null ? null : isWalnutAdminRealm(rawTarget) ? rawTarget : Realm.ADMIN

  const rawAllowed = record.allowedRealms
  const allowedRealms =
    Array.isArray(rawAllowed) &&
    rawAllowed.length > 0 &&
    rawAllowed.every((realm) => isWalnutAdminRealm(realm))
      ? Object.freeze([...new Set(rawAllowed)])
      : Object.freeze([Realm.ADMIN])

  return { targetRealm, allowedRealms }
}

/**
 * 创建时的可确认域快照：载体静态上限 ∩ QR 通道策略矩阵（device 流固定 admin）。
 */
export function resolveCreateAllowedRealms(
  kind: ILoginIntentKind,
  clientType: IWalnutAdminClientType,
): readonly IWalnutAdminRealm[] {
  if (kind === LoginIntentKind.DEVICE) {
    return Object.freeze([Realm.ADMIN])
  }

  if (!isWalnutAdminClientType(clientType)) {
    return Object.freeze([])
  }

  const ceiling = CARRIER_REALM_CEILING[clientType] ?? []
  const qrAllowed = LOGIN_CHANNEL_POLICY[LoginChannel.QR].allowedRealms

  return Object.freeze(
    ceiling.filter(
      (realm) =>
        qrAllowed.includes(realm) &&
        isChannelAllowedForRealm(realm, LoginChannel.QR) &&
        isChannelAllowedOnCarrier(clientType, LoginChannel.QR),
    ),
  )
}

/** 对外投影：租约内部字段不出服务边界 */
function toLoginIntentView(record: ILoginIntentRecord): ILoginIntentView {
  const { targetRealm, allowedRealms } = normalizeLoginIntentRealms(record)
  return {
    v: record.v,
    kind: record.kind,
    state: record.state,
    createdAt: record.createdAt,
    attachDeadline: record.attachDeadline,
    claimDeadline: record.claimDeadline,
    expiresAt: record.expiresAt,
    matchCode: record.matchCode,
    challenge: record.challenge,
    targetRealm,
    allowedRealms,
    web: record.web,
    attach: record.attach,
    approve: record.approve,
    version: record.version,
  }
}

/** 句柄运行期校验：kind / 原文必须非空；device 的 verifier 由调用方按操作决定是否必需 */
function readHandle(handle: ILoginIntentHandle): IReadableHandle | null {
  if (handle === null || typeof handle !== 'object') return null
  const kind = (handle as { kind?: unknown }).kind
  if (kind === LoginIntentKind.QR) {
    const ticket = (handle as { ticket?: unknown }).ticket
    if (typeof ticket !== 'string' || ticket === '') return null
    return { kind: LoginIntentKind.QR, secret: ticket, verifier: null }
  }
  if (kind === LoginIntentKind.DEVICE) {
    const intentId = (handle as { intentId?: unknown }).intentId
    const verifier = (handle as { verifier?: unknown }).verifier
    if (typeof intentId !== 'string' || intentId === '') return null
    return {
      kind: LoginIntentKind.DEVICE,
      secret: intentId,
      verifier: typeof verifier === 'string' && verifier !== '' ? verifier : null,
    }
  }
  return null
}

/** 去控制字符（UA / method 等自由文本统一清洗；控制字符是刻意要剥掉的） */
function stripControlChars(value: string): string {
  // eslint-disable-next-line no-control-regex -- 明确要剥掉控制字符
  return value.replace(/[\u0000-\u001F\u007F]/g, '')
}

/** 服务端清洗 UA 标签：去控制字符，限长 120（不回显原始 UA） */
function sanitizeUaLabel(value: string): string {
  return stripControlChars(value).slice(0, 120)
}

/** 生成 6 位数字短码（服务端生成，仅用于人眼比对） */
function createMatchCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

function createRandomSecret(): string {
  return randomBytes(32).toString('base64url')
}

@Injectable()
export class LoginIntentTicketService {
  constructor(private readonly cacheService: AppTechCacheService) {}

  // ── 键族（H0 常量为唯一真源；完整键统一走 getWalnutAdminCacheKey）───────────────

  private stateKeyTemplate(): string {
    return getWalnutAdminCacheKey(WalnutAdminConstAppCacheKeys.AUTH_INTENT_STATE)
  }

  private verifierKeyTemplate(): string {
    return getWalnutAdminCacheKey(WalnutAdminConstAppCacheKeys.AUTH_INTENT_VERIFIER)
  }

  private attemptsKeyTemplate(): string {
    return getWalnutAdminCacheKey(WalnutAdminConstAppCacheKeys.AUTH_INTENT_ATTEMPTS)
  }

  private stateKey(idHash: string): string {
    return this.stateKeyTemplate().replace('{idHash}', idHash)
  }

  private verifierKey(idHash: string): string {
    return this.verifierKeyTemplate().replace('{idHash}', idHash)
  }

  private attemptsKey(idHash: string): string {
    return this.attemptsKeyTemplate().replace('{idHash}', idHash)
  }

  /** `AUTH:INTENT:WEB:<webDeviceId>`（单 Web 设备活跃票索引；与 §9.5 的键族一致） */
  private webIndexKey(webDeviceId: string): string {
    return getWalnutAdminCacheKey(`${WalnutAdminConstAppCacheKeys.AUTH_INTENT_WEB}:${webDeviceId}`)
  }

  // ── 公开操作（端点批只消费这些签名；不抛 HTTP 异常）────────────────────────────

  /**
   * 创建 intent。同设备窗口内已有**同 kind** 活跃票时 `reused=true` 且不回原文（服务端只存摘要）；
   * 调用方沿用内存凭据，丢失时用 `replace=true` 取消旧票重建。切换 kind 视为换票：旧活跃票自动 CANCELLED。
   * device 流额外返回一次 `intentId` / `verifier`；`challenge` 在票内（公开）。
   */
  async create(
    input: ILoginIntentCreateInput,
  ): Promise<LoginIntentResult<ILoginIntentCreateSuccess>> {
    if (input.kind !== LoginIntentKind.QR && input.kind !== LoginIntentKind.DEVICE) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }
    const web = this.normalizeWebContext(input.web)
    if (web === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const allowedRealms = resolveCreateAllowedRealms(input.kind, web.clientType)
    if (allowedRealms.length === 0) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    let targetRealm: IWalnutAdminRealm | null
    if (input.kind === LoginIntentKind.DEVICE) {
      // 本机桌面端一键登录沿用 admin 目标语义（只有 modify QR 路径）。
      targetRealm = Realm.ADMIN
    } else if (input.targetRealm === undefined || input.targetRealm === null) {
      targetRealm = null
    } else if (isWalnutAdminRealm(input.targetRealm) && allowedRealms.includes(input.targetRealm)) {
      targetRealm = input.targetRealm
    } else {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const secret = createRandomSecret()
    const idHash = hashLoginIntentHandle(secret)
    const verifier = input.kind === LoginIntentKind.DEVICE ? createRandomSecret() : null
    const record: ILoginIntentRecord = {
      v: 1,
      kind: input.kind,
      state: LoginIntentState.PENDING,
      createdAt: now,
      attachDeadline: now + LOGIN_INTENT_ATTACH_WINDOW_MS,
      claimDeadline: null,
      expiresAt: now + LOGIN_INTENT_HARD_WINDOW_MS,
      matchCode: createMatchCode(),
      challenge: input.kind === LoginIntentKind.DEVICE ? createRandomSecret() : null,
      targetRealm,
      allowedRealms,
      consumingOwner: null,
      consumingUntil: null,
      web,
      attach: null,
      approve: null,
      version: 0,
    }

    const recordJson = JSON.stringify(record)
    const verifierHash = verifier === null ? '' : hashLoginIntentHandle(verifier)
    const indexJson = JSON.stringify({
      idHash,
      kind: record.kind,
      expiresAt: record.expiresAt,
    })

    const result = parseScriptResult(
      await this.evalScript(
        LUA_CREATE,
        [this.stateKey(idHash), this.webIndexKey(web.deviceId), this.verifierKey(idHash)],
        [
          recordJson,
          String(LOGIN_INTENT_HARD_WINDOW_MS),
          verifierHash,
          String(LOGIN_INTENT_HARD_WINDOW_MS),
          indexJson,
          String(LOGIN_INTENT_WEB_INDEX_TTL_MS),
          this.stateKeyTemplate(),
          this.verifierKeyTemplate(),
          this.attemptsKeyTemplate(),
          input.replace === true ? '1' : '0',
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
          String(now),
          input.kind,
        ],
      ),
    )

    if (result.tag === 'CREATED') {
      return {
        ok: true,
        value: {
          view: toLoginIntentView(record),
          intentRef: getLoginIntentRef(idHash),
          reused: false,
          ticket: input.kind === LoginIntentKind.QR ? secret : null,
          intentId: input.kind === LoginIntentKind.DEVICE ? secret : null,
          verifier,
        },
      }
    }

    if (result.tag === 'EXISTING') {
      const body = result.payload ?? ''
      const separator = body.indexOf('|')
      if (separator === -1) {
        return this.failure(LoginIntentFailureReason.INVALID)
      }
      const existingIdHash = body.slice(0, separator)
      const existing = parseRecord(body.slice(separator + 1))
      if (existing === null || existingIdHash === '') {
        return this.failure(LoginIntentFailureReason.INVALID)
      }
      return {
        ok: true,
        value: {
          view: toLoginIntentView(existing),
          intentRef: getLoginIntentRef(existingIdHash),
          reused: true,
          ticket: null,
          intentId: null,
          verifier: null,
        },
      }
    }

    return this.failure(LoginIntentFailureReason.INVALID)
  }

  /**
   * 发起端轮询：必须同时持有句柄与匹配的 Web `DEVICE_ID`；device 流还要 verifier。
   * 终态（含 EXPIRED）按 ok 返回当前记录；未知 / 不匹配 / 过期一律按 §2.10 收敛。
   */
  async getStatus(
    input: ILoginIntentWebScopedInput,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    const handle = readHandle(input.handle)
    if (handle === null || !this.hasWebDevice(input.webDeviceId)) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }
    if (handle.kind === LoginIntentKind.DEVICE && handle.verifier === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const result = parseScriptResult(
      await this.evalScript(
        LUA_READ,
        [
          this.stateKey(idHash),
          this.verifierKey(idHash),
          this.webIndexKey(input.webDeviceId),
          this.attemptsKey(idHash),
        ],
        [
          handle.kind,
          input.webDeviceId,
          handle.verifier === null ? '' : hashLoginIntentHandle(handle.verifier),
          String(now),
          idHash,
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
          String(LOGIN_INTENT_MAX_ATTEMPTS),
          String(LOGIN_INTENT_CONSUMED_TOMBSTONE_MS),
        ],
      ),
    )

    return this.mapStatusRecord(handle.kind, result, idHash)
  }

  /**
   * 确认端只读：按 intentId / ticket 读当前记录（不要求 verifier / Web DEVICE_ID）。
   * 只 GET + 解析，不惰性收敛 / 不写回 / 不延长 TTL；未知 / 损坏统一 null（调用方收敛 40060）。
   */
  async readRecord(handle: ILoginIntentHandle): Promise<ILoginIntentView | null> {
    const readable = readHandle(handle)

    if (readable === null) {
      return null
    }

    const raw = await this.cacheService.redis.get(
      this.stateKey(hashLoginIntentHandle(readable.secret)),
    )
    const record = parseRecord(typeof raw === 'string' ? raw : null)

    return record === null ? null : toLoginIntentView(record)
  }

  /**
   * 确认端首次绑定（QR scan / device attach）：PENDING → ATTACHED。
   * 同 `userId + deviceId + sid` 幂等；不同绑定 40053 / 40063；第三次删票（LIMIT）。
   */
  async attach(
    input: ILoginIntentAttachInput,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    const handle = readHandle(input.handle)
    const confirmer = this.normalizeConfirmer(input.confirmer)
    if (handle === null || confirmer === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const result = parseScriptResult(
      await this.evalScript(
        LUA_ATTACH,
        [this.stateKey(idHash), this.attemptsKey(idHash)],
        [
          confirmer,
          String(now),
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
          String(LOGIN_INTENT_MAX_ATTEMPTS),
        ],
      ),
    )

    return this.mapTransitionRecord(handle.kind, result, idHash)
  }

  /**
   * 确认端批准：ATTACHED → APPROVED；claimDeadline = now + 60s；
   * expiresAt = max(createdAt + 180s, claimDeadline + 10s)；attachDeadline 到期拒绝。
   */
  async approve(
    input: ILoginIntentApproveInput,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    const handle = readHandle(input.handle)
    const confirmer = this.normalizeConfirmer(input.confirmer)
    if (handle === null || confirmer === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const method = this.normalizeMethod(input.method)
    const result = parseScriptResult(
      await this.evalScript(
        LUA_APPROVE,
        [this.stateKey(idHash), this.verifierKey(idHash), this.attemptsKey(idHash)],
        [
          confirmer,
          method,
          String(now),
          String(LOGIN_INTENT_CLAIM_WINDOW_MS),
          String(LOGIN_INTENT_HARD_WINDOW_MS),
          String(LOGIN_INTENT_CLAIM_SLACK_MS),
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
        ],
      ),
    )

    return this.mapTransitionRecord(handle.kind, result, idHash)
  }

  /** 确认端拒绝：ATTACHED → DENIED；同绑定重复拒绝幂等 */
  async deny(input: ILoginIntentDenyInput): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    const handle = readHandle(input.handle)
    const confirmer = this.normalizeConfirmer(input.confirmer)
    if (handle === null || confirmer === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const result = parseScriptResult(
      await this.evalScript(
        LUA_DENY,
        [this.stateKey(idHash)],
        [confirmer, String(now), String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS)],
      ),
    )

    return this.mapTransitionRecord(handle.kind, result, idHash)
  }

  /** 发起端取消：非终态 → CANCELLED；终态幂等返回当前记录；到期 → EXPIRED */
  async cancel(
    input: ILoginIntentWebScopedInput,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    const handle = readHandle(input.handle)
    if (handle === null || !this.hasWebDevice(input.webDeviceId)) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }
    if (handle.kind === LoginIntentKind.DEVICE && handle.verifier === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const result = parseScriptResult(
      await this.evalScript(
        LUA_CANCEL,
        [this.stateKey(idHash), this.webIndexKey(input.webDeviceId)],
        [
          input.webDeviceId,
          String(now),
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
          String(LOGIN_INTENT_CONSUMED_TOMBSTONE_MS),
          idHash,
        ],
      ),
    )

    return this.mapCancelRecord(handle.kind, result, idHash)
  }

  /**
   * 兑换抢占（QR exchange / device claim）：APPROVED → CONSUMING。
   * 成功后返回服务端生成的 `owner` 与 `leaseUntil`；端点批在签发结束（成功 / 失败）时
   * 必须调用 `completeConsume` / `abortConsume`。
   */
  async consume(
    input: ILoginIntentConsumeInput,
  ): Promise<LoginIntentResult<ILoginIntentConsumeSuccess>> {
    const handle = readHandle(input.handle)
    if (handle === null || !this.hasWebDevice(input.webDeviceId)) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }
    if (handle.kind === LoginIntentKind.DEVICE && handle.verifier === null) {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const owner = randomBytes(16).toString('hex')
    const leaseMs = this.normalizeLease(input.leaseMs)
    const result = parseScriptResult(
      await this.evalScript(
        LUA_CONSUME,
        [
          this.stateKey(idHash),
          this.verifierKey(idHash),
          this.webIndexKey(input.webDeviceId),
          this.attemptsKey(idHash),
        ],
        [
          handle.kind,
          input.webDeviceId,
          handle.verifier === null ? '' : hashLoginIntentHandle(handle.verifier),
          String(now),
          idHash,
          owner,
          String(leaseMs),
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
          String(LOGIN_INTENT_CONSUMED_TOMBSTONE_MS),
          String(LOGIN_INTENT_MAX_ATTEMPTS),
        ],
      ),
    )

    if (result.tag === 'OK') {
      const record = parseRecord(result.payload)
      if (record === null) {
        return this.failure(LoginIntentFailureReason.INVALID)
      }
      return {
        ok: true,
        value: {
          view: toLoginIntentView(record),
          intentRef: getLoginIntentRef(idHash),
          owner,
          leaseUntil: record.consumingUntil ?? now + leaseMs,
        },
      }
    }

    return this.mapFailure(handle.kind, result, idHash)
  }

  /** 签发成功：CONSUMING → CONSUMED（同 owner + 租约内）；租约过期收敛 CONSUMED */
  async completeConsume(
    input: ILoginIntentLeaseInput,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    return this.finishLease(input, LUA_COMPLETE)
  }

  /** 签发失败回滚：CONSUMING → APPROVED（仅同 owner + 租约内）；否则收敛 CONSUMED */
  async abortConsume(
    input: ILoginIntentLeaseInput,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    return this.finishLease(input, LUA_ABORT)
  }

  // ── 内部 ───────────────────────────────────────────────────────────────────────

  private async evalScript(script: string, keys: string[], args: string[]): Promise<unknown> {
    return this.cacheService.redis.eval(script, { keys, arguments: args })
  }

  private async finishLease(
    input: ILoginIntentLeaseInput,
    script: string,
  ): Promise<LoginIntentResult<ILoginIntentViewSuccess>> {
    const handle = readHandle(input.handle)
    if (handle === null || typeof input.owner !== 'string' || input.owner === '') {
      return this.failure(LoginIntentFailureReason.INVALID)
    }

    const now = Date.now()
    const idHash = hashLoginIntentHandle(handle.secret)
    const result = parseScriptResult(
      await this.evalScript(
        script,
        [this.stateKey(idHash), this.verifierKey(idHash)],
        [
          input.owner,
          String(now),
          String(LOGIN_INTENT_CONSUMED_TOMBSTONE_MS),
          String(LOGIN_INTENT_TERMINAL_TOMBSTONE_MS),
        ],
      ),
    )

    return this.mapTransitionRecord(handle.kind, result, idHash)
  }

  /**
   * status：`OK` / `EXPIRED:<json>` 都是「读到了当前记录」→ ok（终态 EXPIRED 由客户端展示）；
   * 只有索引判定过期且记录已消失（无 payload）才是 40051 / 40061。
   */
  private mapStatusRecord(
    kind: ILoginIntentKind,
    result: IParsedScriptResult,
    idHash: string,
  ): LoginIntentResult<ILoginIntentViewSuccess> {
    const record = parseRecord(result.payload)
    if ((result.tag === 'OK' || result.tag === 'EXPIRED') && record !== null) {
      return {
        ok: true,
        value: { view: toLoginIntentView(record), intentRef: getLoginIntentRef(idHash) },
      }
    }
    return this.mapFailure(kind, result, idHash)
  }

  /** cancel：非终态取消后 ok；惰性过期也返回当前终态（矩阵「终态返回当前终态」） */
  private mapCancelRecord(
    kind: ILoginIntentKind,
    result: IParsedScriptResult,
    idHash: string,
  ): LoginIntentResult<ILoginIntentViewSuccess> {
    const record = parseRecord(result.payload)
    if ((result.tag === 'OK' || result.tag === 'EXPIRED') && record !== null) {
      return {
        ok: true,
        value: { view: toLoginIntentView(record), intentRef: getLoginIntentRef(idHash) },
      }
    }
    return this.mapFailure(kind, result, idHash)
  }

  /** 迁移类操作：`EXPIRED:<json>` 是失败（40051 / 40061），只有 `OK` 是成功 */
  private mapTransitionRecord(
    kind: ILoginIntentKind,
    result: IParsedScriptResult,
    idHash: string,
  ): LoginIntentResult<ILoginIntentViewSuccess> {
    if (result.tag === 'OK') {
      const record = parseRecord(result.payload)
      if (record === null) {
        return this.failure(LoginIntentFailureReason.INVALID, undefined, idHash)
      }
      return {
        ok: true,
        value: { view: toLoginIntentView(record), intentRef: getLoginIntentRef(idHash) },
      }
    }
    return this.mapFailure(kind, result, idHash)
  }

  private mapFailure(
    kind: ILoginIntentKind,
    result: IParsedScriptResult,
    idHash: string,
  ): LoginIntentResult<never> {
    return this.failure(this.failureReasonOf(kind, result), this.failureStateOf(result), idHash)
  }

  private failureReasonOf(
    kind: ILoginIntentKind,
    result: IParsedScriptResult,
  ): ILoginIntentFailureReason {
    switch (result.tag) {
      case 'MISSING':
      case 'INVALID':
      case 'VERIFIER_MISMATCH':
        return LoginIntentFailureReason.INVALID
      case 'MISMATCH':
        return kind === LoginIntentKind.QR
          ? LoginIntentFailureReason.DEVICE_MISMATCH
          : LoginIntentFailureReason.INVALID
      case 'ALREADY_ATTACHED':
        return LoginIntentFailureReason.ALREADY_ATTACHED
      case 'ATTACH_MISMATCH':
        return LoginIntentFailureReason.ATTACH_MISMATCH
      case 'LIMIT':
        return LoginIntentFailureReason.LIMIT
      case 'REALM_MISMATCH':
        return LoginIntentFailureReason.REALM_MISMATCH
      case 'LEASE_LOST':
        return LoginIntentFailureReason.LEASE_LOST
      case 'EXPIRED':
        return LoginIntentFailureReason.EXPIRED
      case 'CONFLICT': {
        if (result.payload === LoginIntentState.EXPIRED) {
          return LoginIntentFailureReason.EXPIRED
        }
        return LoginIntentFailureReason.STATE_CONFLICT
      }
      default:
        return LoginIntentFailureReason.INVALID
    }
  }

  private failureStateOf(result: IParsedScriptResult): ILoginIntentView['state'] | undefined {
    if (result.tag === 'CONFLICT' && result.payload !== null) {
      return isLoginIntentState(result.payload) ? result.payload : undefined
    }
    if (result.tag === 'EXPIRED') return LoginIntentState.EXPIRED
    if (result.tag === 'LEASE_LOST') return LoginIntentState.CONSUMED
    if (result.tag === 'REALM_MISMATCH' && isLoginIntentState(result.payload)) {
      return result.payload
    }
    return undefined
  }

  private failure(
    reason: ILoginIntentFailureReason,
    state?: ILoginIntentView['state'],
    idHash?: string,
  ): LoginIntentResult<never> {
    const error: ILoginIntentFailure = { reason }
    if (state !== undefined) error.state = state
    if (idHash !== undefined) error.intentRef = getLoginIntentRef(idHash)
    return { ok: false, error }
  }

  private hasWebDevice(webDeviceId: string): boolean {
    return typeof webDeviceId === 'string' && webDeviceId !== '' && webDeviceId.length <= 128
  }

  private normalizeWebContext(input: ILoginIntentWebContext): ILoginIntentRecord['web'] | null {
    if (input === null || typeof input !== 'object') return null
    if (!this.hasWebDevice(input.deviceId)) return null
    if (!isWalnutAdminClientType(input.clientType)) return null
    if (typeof input.origin !== 'string' || input.origin === '' || input.origin.length > 255) {
      return null
    }
    if (typeof input.uaLabel !== 'string') return null
    const region = input.region ?? null
    if (region !== null && (typeof region !== 'string' || region.length > 64)) return null
    if (typeof input.ipHash !== 'string' || input.ipHash === '' || input.ipHash.length > 128) {
      return null
    }
    return {
      deviceId: input.deviceId,
      clientType: input.clientType,
      origin: input.origin,
      uaLabel: sanitizeUaLabel(input.uaLabel),
      region,
      ipHash: input.ipHash,
    }
  }
  private normalizeConfirmer(input: ILoginIntentAttachInput['confirmer']): string | null {
    if (input === null || typeof input !== 'object') return null
    const fields = ['userId', 'realm', 'deviceId', 'clientType', 'sid'] as const
    for (const field of fields) {
      const value = input[field]
      if (typeof value !== 'string' || value === '' || value.length > 255) return null
    }
    if (!isWalnutAdminRealm(input.realm)) return null
    return JSON.stringify({
      userId: input.userId,
      realm: input.realm,
      deviceId: input.deviceId,
      clientType: input.clientType,
      sid: input.sid,
    })
  }

  private normalizeMethod(method: string | undefined): string {
    if (typeof method !== 'string' || method === '') return 'confirm'
    return stripControlChars(method).slice(0, 32) || 'confirm'
  }

  private normalizeLease(leaseMs: number | undefined): number {
    if (typeof leaseMs !== 'number' || !Number.isFinite(leaseMs) || leaseMs <= 0) {
      return LOGIN_INTENT_CONSUMING_LEASE_MS
    }
    return Math.min(Math.floor(leaseMs), LOGIN_INTENT_CONSUMING_LEASE_MS * 6)
  }
}
