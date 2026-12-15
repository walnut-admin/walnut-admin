import { Injectable } from '@nestjs/common'
import { collectDefaultMetrics, Registry } from '@prometheus-io/client'

/**
 * 进程级指标注册表（Prometheus 文本暴露的唯一出口）。
 *
 * 每个 Nest 应用实例一个独立 Registry（不做跨实例聚合）：多副本场景由 Prometheus
 * 按 target 分别抓取，`instance` / `pod` 由抓取侧补标签。这样单测可以创建多个
 * MetricsService 而不撞名，也不会把测试计数串到生产指标里。
 *
 * 默认进程指标（事件循环、内存、GC、CPU）统一 `walnut_` 前缀，与业务指标
 * `walnut_auth_*` 同族；用默认指标覆盖「进程活着但业务不动」的基线。
 */
@Injectable()
export class MetricsService {
  private readonly registry: Registry
  private defaultMetricsRegistered = false

  constructor() {
    this.registry = new Registry()
    this.registerDefaultMetrics()
  }

  /** 注册表（单测 / 诊断读取；业务代码只通过 AuthMetricsService 计数） */
  getRegistry(): Registry {
    return this.registry
  }

  /** Prometheus 文本格式的 Content-Type（`text/plain; version=0.0.4; charset=utf-8`） */
  get contentType(): string {
    return this.registry.contentType
  }

  /** 渲染全部指标（async：@prometheus-io/client 的 metric collectors 可返回 Promise） */
  async render(): Promise<string> {
    return this.registry.metrics()
  }

  /** 幂等：重复调用不会重复注册（@prometheus-io/client 对同名指标会直接抛错） */
  private registerDefaultMetrics(): void {
    if (this.defaultMetricsRegistered) return
    this.defaultMetricsRegistered = true
    collectDefaultMetrics({ register: this.registry, prefix: 'walnut_' })
  }
}
