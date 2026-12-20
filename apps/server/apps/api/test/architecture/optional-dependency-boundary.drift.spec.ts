import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SERVER_ROOT } from './module-graph'

/**
 * F-09（round3 最小结构落地）：策略 / 守卫的 `@Optional()` 依赖边界显式化。
 * 现有边界做成可机械核对的登记表：每条必须说明缺失时行为，安全相关项必须 fail-closed；
 * 新增 `@Optional()` 不登记即红。范围 = F-09 点名的策略 / 守卫文件（非全仓 @Optional）。
 */

interface IOptionalDependencyBoundary {
  dep: string
  /** 缺失 / 未装配时调用方的实际行为（必须与代码一致） */
  missingBehavior: string
  /** 是否参与安全判定：true 时缺失必须 fail-closed（默认拒绝 / 最严） */
  failClosed: boolean
}

const BOUNDARIES: Record<string, IOptionalDependencyBoundary[]> = {
  'libs/auth/src/modules/admission/auth-policy.service.ts': [
    {
      dep: 'configService',
      missingBehavior:
        "auth.admission.mode 读不到 → 'observe'（K2 硬默认；准入观察口径，非放行；其他义务由读策略元数据决定）",
      failClosed: false,
    },
    {
      dep: 'clientPolicyService',
      missingBehavior:
        'readPolicyMeta → null；resolveEntryPolicyStatus → { status:false, readFailed:true } 拒绝入口；义务判定按 fail-closed 处理',
      failClosed: true,
    },
  ],
  'libs/auth/src/modules/client/client-policy.service.ts': [
    {
      dep: 'authMetrics',
      missingBehavior: '不记录策略缓存 / 读取失败指标（观测旁路，不影响放行判定）',
      failClosed: false,
    },
    {
      dep: 'eventBus',
      missingBehavior: '不发布策略变更领域事件（旁路通知，策略已写入 DB / 缓存）',
      failClosed: false,
    },
  ],
  'libs/auth/src/modules/policy-center/policy-center.service.ts': [
    {
      dep: 'configService',
      missingBehavior:
        'OTP provider configured 判定按未配置（false，fail-closed）；auth.admission.mode 等由默认值兜底',
      failClosed: true,
    },
    {
      dep: 'cacheAuthzService',
      missingBehavior:
        '策略写成功后不 invalidate 授权快照（旁路缓存失效；AT/refresh 仍按实时版本校验）',
      failClosed: false,
    },
    {
      dep: 'dataScopeService',
      missingBehavior: '策略写成功后不 bump 数据范围 epoch（旁路缓存失效；下次读回源 DB）',
      failClosed: false,
    },
    {
      dep: 'roleRepoService',
      missingBehavior:
        'defaultRole 仅做 safe-role 检查（admin/root/developer 等仍拒）；角色存在性/启用的完整校验跳过',
      failClosed: true,
    },
    {
      dep: 'runtimeCache',
      missingBehavior: '不读写运行时生效值缓存（每次回源 DB / 策略行）',
      failClosed: false,
    },
    {
      dep: 'eventBus',
      missingBehavior: '不发布 auth.policy.changed / app.setting.changed 事件（旁路通知）',
      failClosed: false,
    },
  ],
  'libs/guards/src/guards/sign.guard.ts': [
    {
      dep: 'authMetrics',
      missingBehavior: '不记录 sign 请求 / 拒绝指标（观测旁路，不影响验签与放行判定）',
      failClosed: false,
    },
    {
      dep: 'authPolicyService',
      missingBehavior:
        '按最严 fallback：requireSign = 非 SignFree 且非 Postman；读失败不跳过（source=policy-failure）',
      failClosed: true,
    },
    {
      dep: 'cacheMfaService',
      missingBehavior:
        'required 下已认证 v2 无法确认本会话 MFA 是否完成 → mfa_state_unknown，fail-closed 拒绝（40125 v3_required）；v3 / 非 required 请求不受影响',
      failClosed: true,
    },
  ],
  // Round8：reauth ticket 等值 proof 的可选注入面。缺失时不启用等价（仍走 X-Sign-Ticket），
  // 只有显式声明 `reauthOperation` 的端点才会尝试 reauth 短路 —— 更严，不是放宽。
  'libs/guards/src/guards/sensitive.guard.ts': [
    {
      dep: 'authPasswordService',
      missingBehavior:
        '不启用 reauth ticket 等值 proof：声明 reauthOperation 的端点仍只认 X-Sign-Ticket step-up（fail-closed，最严兜底；未声明的端点行为不变）',
      failClosed: true,
    },
  ],
}

const OPTIONAL_PATTERN =
  /@Optional\(\)\s*(?:@Inject\([^)]*\)\s*)?(?:private|protected|public)\s+readonly\s+(\w+)\?/g

function readOptionalDeps(relativeFile: string): string[] {
  const source = readFileSync(resolve(SERVER_ROOT, relativeFile), 'utf8')
  return [...source.matchAll(OPTIONAL_PATTERN)].map((match) => match[1] ?? '')
}

describe('f-09 · @Optional 依赖边界登记（策略 / 守卫）', () => {
  it('走查正则本身有牙：能命中多行 @Optional + @Inject + 可选属性形态', () => {
    const sample = [
      'constructor(',
      '  @Optional() private readonly a?: A,',
      '  @Optional()',
      '  @Inject(Token)',
      '  private readonly b?: B,',
      ') {}',
    ].join('\n')

    expect([...sample.matchAll(OPTIONAL_PATTERN)].map((match) => match[1])).toEqual(['a', 'b'])
  })

  it('登记表覆盖全部 @Optional 依赖，且没有过期条目', () => {
    for (const [file, boundaries] of Object.entries(BOUNDARIES)) {
      const actual = readOptionalDeps(file).sort()
      const registered = boundaries.map((entry) => entry.dep).sort()

      expect(actual, `${file} 的 @Optional 依赖与登记表不一致`).toEqual(registered)
    }
  })

  it('每条边界都写明缺失行为；安全相关项必须 fail-closed', () => {
    for (const [file, boundaries] of Object.entries(BOUNDARIES)) {
      for (const entry of boundaries) {
        expect(
          entry.missingBehavior.trim().length,
          `${file} → ${entry.dep} 缺 missingBehavior`,
        ).toBeGreaterThan(10)
        if (entry.failClosed) {
          expect(
            entry.missingBehavior,
            `${file} → ${entry.dep} 标为安全相关但未写明 fail-closed`,
          ).toMatch(/fail-closed|最严|拒绝|未配置|40112|safe-role/)
        }
      }
    }
  })

  it('关键安全项在登记表中明确标为 fail-closed（行为兜底另由既有安全单测锁定）', () => {
    const authPolicy = BOUNDARIES['libs/auth/src/modules/admission/auth-policy.service.ts']
    const clientPolicy = authPolicy?.find((entry) => entry.dep === 'clientPolicyService')
    expect(clientPolicy?.failClosed).toBe(true)

    const signGuard = BOUNDARIES['libs/guards/src/guards/sign.guard.ts']
    expect(signGuard?.find((entry) => entry.dep === 'authPolicyService')?.failClosed).toBe(true)
  })
})
