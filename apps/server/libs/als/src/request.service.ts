import type {
  IWalnutAdminDataScopeDescriptor,
  IWalnutAdminDataScopeRlsSettings,
} from '@walnut-server/db'
import { AsyncLocalStorage } from 'node:async_hooks'
import { Injectable, Logger } from '@nestjs/common'
import { WalnutAdminConstDataScopeMode } from '@walnut-server/const/app/dataScope'

interface RequestContext {
  snapshotBefore?: Record<string, any>
  snapshotAfter?: Record<string, any>
  authIdtifier?: string
  /** 当前请求用户（数据权限 SELF 的 owner 取值） */
  userId?: string
  /**
   * 数据权限描述符（ALSRequestInterceptor 在请求进入 handler 前种入）。
   * 缺失 = 没有可用的数据权限上下文；基类对已注册实体 fail-closed（抛错）。
   */
  dataScope?: IWalnutAdminDataScopeDescriptor
  /**
   * 事务级 RLS 设置（ALSRequestInterceptor 按同一份描述符 + 账号部门计算）。
   * 基类自动事务直接使用它，保证 `request.dataScopeRls`（@WalnutTx 通道）与
   * 自动事务写出的 GUC 完全一致。
   */
  rlsSettings?: IWalnutAdminDataScopeRlsSettings
  /** 系统通道标记（runAsSystem；仅用于调试/审计，不影响谓词） */
  systemTask?: boolean
  /**
   * 请求级通用记忆化表（如有效角色解析的 load/memo）。只在请求 ALS 生命周期内存在，
   * 请求结束即随 store 回收；写入/清除由调用方负责键空间，不污染 `req.auth`。
   */
  memo?: Map<string, unknown>
}

@Injectable()
export class ALSRequestService {
  /**
   * 请求态 store。与 logger 上下文（`logger-context.als.ts` 的 `loggerContextALS`）是**两个**
   * `AsyncLocalStorage` 实例、同属 `AppALSRequestModule`：两者都用 `run()` 整段替换 store，
   * 合成一个实例会让后跑的 `run()` 顶掉先前那份（判据写在该文件顶部）。
   */
  private readonly als = new AsyncLocalStorage<RequestContext>()
  private readonly logger = new Logger(ALSRequestService.name)

  run<T>(callback: () => T): T {
    const result = this.als.run({}, callback)
    return result
  }

  /**
   * 系统通道：显式以 ALL 范围进入 ALS，供 cron / 脚本 / 测试等非 HTTP 入口使用（apps/docs/src/zh-CN/content/plans/data-scope-design.md §7「显式 bypass + 审计」）。
   * 只用于**确实没有请求用户**的内部任务；请求处理路径不允许调用（那会绕过 fail-closed 语义）。使用点应能说清「为什么这个任务需要跨用户读」。
   */
  runAsSystem<T>(callback: () => T): T {
    return this.als.run(
      {
        dataScope: { mode: WalnutAdminConstDataScopeMode.ALL },
        systemTask: true,
      },
      callback,
    )
  }

  /** 当前异步链路上是否有 ALS store（区分「请求内缺上下文」与「非请求通道」） */
  hasActiveContext(): boolean {
    return this.als.getStore() !== undefined
  }

  /** 读取请求级 memo（无上下文返回 undefined；不产生告警，供可选优化路径使用） */
  getRequestMemo<T>(key: string): T | undefined {
    return this.als.getStore()?.memo?.get(key) as T | undefined
  }

  /** 写入请求级 memo（无上下文时 no-op） */
  setRequestMemo<T>(key: string, value: T): void {
    const store = this.als.getStore()
    if (store === undefined) {
      return
    }
    store.memo ??= new Map<string, unknown>()
    store.memo.set(key, value)
  }

  /** 删除单个请求级 memo（无上下文时 no-op） */
  deleteRequestMemo(key: string): void {
    this.als.getStore()?.memo?.delete(key)
  }

  /** 按 key 前缀删除请求级 memo（写路径失效某一用户/命名空间；无上下文时 no-op） */
  deleteRequestMemoByPrefix(prefix: string): void {
    const memo = this.als.getStore()?.memo
    if (memo === undefined) return
    for (const key of [...memo.keys()]) {
      if (key.startsWith(prefix)) {
        memo.delete(key)
      }
    }
  }

  /** 清空请求级 memo（写路径失效 / 测试隔离用；无上下文时 no-op） */
  clearRequestMemo(): void {
    this.als.getStore()?.memo?.clear()
  }

  /**
   * F-35：set / get 在**每个请求的每个字段**上都会被调用（守卫、拦截器、仓库层都读），原先各打两行 debug（set 还有一行 `JSON.stringify(store[key])`）—— 热路径上的字符串构造与序列化开销恒定付出，而 DEBUG 级别在生产默认关闭，等于白付。
   * 这里直接删掉成功路径的日志，只留「ALS store 不存在」这一条 warn（那是配置错误，必须可见）；排查个别字段的流转请临时加断点或用 logger.debug 打点后删掉。
   */
  set<K extends keyof RequestContext>(key: K, value: RequestContext[K]) {
    const store = this.als.getStore()

    if (store) {
      store[key] = value
    } else {
      this.logger.warn(
        `No ALS store found when setting ${key}. This means ALS scope is not active.`,
      )
    }
  }

  get<K extends keyof RequestContext>(key: K): RequestContext[K] | undefined {
    const store = this.als.getStore()

    if (store) {
      return store[key]
    }

    this.logger.warn(`No ALS store found when getting ${key}.`)
    return undefined
  }
}
