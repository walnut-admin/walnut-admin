/**
 * `nest-local-rules.ts` 的 `no-cross-lib-relative-import` 用例（RuleTester 正反语料）。
 *
 * 重点在边界：lib 内部的 `./` / `../`（含跨目录但仍在同一 lib 根）必须放行，
 * 只有解析后逃出 `libs/<name>/` 才报；`libs/` 之外的文件（apps/**）完全不管。
 * import 与 re-export（`export ... from` / `export * from`）走同一判定函数。
 *
 * RuleTester 不能指定 `context.cwd`（恒为 process.cwd()，即本包根），因此 filename 都用
 * 相对本包根的 `libs/...` 形态；另有一条 Windows 反斜杠 filename 验证分隔符归一。
 */
import { resolve } from 'node:path'
import { RuleTester } from 'eslint'
import { describe, expect, it } from 'vitest'
import localRules, { isDtoSourceFile, resolveLibRoot } from './nest-local-rules.ts'

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
})

const crossLibRule = localRules.rules['no-cross-lib-relative-import']
if (!crossLibRule) throw new Error('nest-local-rules 应导出 no-cross-lib-relative-import')

const libRootOf = (name: string): string => resolve(process.cwd(), 'libs', name).replace(/\\/g, '/')

/** cwd 相对的 filename（RuleTester 的 context.cwd 就是本包根） */
const LIB_SERVICE = 'libs/system/src/role/role.service.ts'
const LIB_INDEX = 'libs/system/src/index.ts'

/** Windows 反斜杠 filename：用本机 cwd 拼，规则先 toPosixPath 再 resolve，Linux 上同样可测 */
const LIB_SERVICE_BACKSLASH = resolve(process.cwd(), LIB_SERVICE).replace(/\//g, '\\')

describe('no-cross-lib-relative-import —— lib 内相对路径禁止跨 lib 逃逸', () => {
  it('正反语料（import + re-export）', () => {
    tester.run('no-cross-lib-relative-import', crossLibRule, {
      valid: [
        // 同目录 / 同 lib 内跨目录
        { code: "import { roleConst } from './role.const'", filename: LIB_SERVICE },
        { code: "import { shared } from '../shared/role.shared'", filename: LIB_SERVICE },
        { code: "import { root } from '../../system.module'", filename: LIB_SERVICE },
        // ../../ 从 role/ 只到 libs/system，仍是同一 lib（判定按「是否逃出 lib 根」，不按段数）
        { code: "import { x } from '../../identity/src/index'", filename: LIB_SERVICE },
        // re-export 同一判定：lib 内部的相对 re-export 放行
        { code: "export * from './role.const'", filename: LIB_SERVICE },
        { code: "export { roleConst } from '../shared/role.shared'", filename: LIB_SERVICE },
        { code: "export { IRole } from './role.types'", filename: LIB_SERVICE },
        // 无 source 的 export 不适用（source 缺省 / null）
        { code: 'const value = 1\nexport { value }', filename: LIB_SERVICE },
        // 非相对路径：别名 / 裸包 / 绝对路径形态都不归本规则管
        { code: "import { x } from '@walnut-server/identity'", filename: LIB_SERVICE },
        { code: "export * from '@walnut-server/identity'", filename: LIB_SERVICE },
        { code: "import { x } from '@/app/app.module'", filename: LIB_SERVICE },
        { code: "import { x } from 'lodash'", filename: LIB_SERVICE },
        { code: "export { x } from 'lodash'", filename: LIB_SERVICE },
        // Windows 反斜杠 filename（分隔符归一后仍是 lib 内相对路径）
        { code: "import { roleConst } from './role.const'", filename: LIB_SERVICE_BACKSLASH },
        // libs/ 之外（apps/**）不适用
        {
          code: "import { x } from '../../libs/identity/src/index'",
          filename: 'apps/api/src/app.module.ts',
        },
        // 相对路径里带 libs/ 字样但不在 <cwd>/libs 下（如 apps/server/libs/...）也不适用
        {
          code: "import { x } from '../../libs/identity/src/index'",
          filename: 'apps/server/libs/system/src/index.ts',
        },
      ],
      invalid: [
        {
          code: "import { x } from '../../identity/src/index'",
          filename: LIB_INDEX,
          errors: [{ messageId: 'crossLib' }],
        },
        // re-export：具名 / 全量 / 命名空间三种形态都必须报
        {
          code: "export { x } from '../../identity/src/index'",
          filename: LIB_INDEX,
          errors: [{ messageId: 'crossLib' }],
        },
        {
          code: "export * from '../../identity/src/index'",
          filename: LIB_INDEX,
          errors: [{ messageId: 'crossLib' }],
        },
        {
          code: "export * as identity from '../../identity/src/index'",
          filename: LIB_INDEX,
          errors: [{ messageId: 'crossLib' }],
        },
        {
          code: "export { x } from '../../../apps/api/src/app.module'",
          filename: LIB_INDEX,
          errors: [{ messageId: 'crossLib' }],
        },
        // 已逃出仓库更高层目录也算（规则只关心「是否还在当前 lib 根内」）
        {
          code: "import { x } from '../../../../outside/index'",
          filename: LIB_SERVICE,
          errors: [{ messageId: 'crossLib' }],
        },
        // Windows 反斜杠 filename 同样生效
        {
          code: "export * from '../../../../outside/index'",
          filename: LIB_SERVICE_BACKSLASH,
          errors: [{ messageId: 'crossLib' }],
        },
      ],
    })
  })
})

/**
 * `no-native-swagger-dto-types` —— DTO 文件禁用 `@nestjs/swagger` 原生
 * `PickType` / `PartialType`，改用 `@walnut-server/utils/dto` 的
 * `RealPickType` / `RealPartialType`。范围按 `*.dto.ts` 命名收口：
 * 非 DTO 文件、wrapper 自身（`libs/utils/src/dto.ts`）与 `ApiProperty` /
 * `OmitType` / `IntersectionType` 等其它 swagger 导入都必须放行。
 */
describe('no-native-swagger-dto-types —— DTO 只许用项目 wrapper 的 RealPickType / RealPartialType', () => {
  const nativeDtoTypeRule = localRules.rules['no-native-swagger-dto-types']
  if (!nativeDtoTypeRule) throw new Error('nest-local-rules 应导出 no-native-swagger-dto-types')

  const DTO_FILE = 'libs/system/src/role/dto/role.dto.ts'
  const NON_DTO_FILE = 'libs/system/src/role/role.service.ts'
  const WRAPPER_FILE = 'libs/utils/src/dto.ts'

  it('正反语料（导入来源 / 符号 / 文件范围）', () => {
    tester.run('no-native-swagger-dto-types', nativeDtoTypeRule, {
      valid: [
        // 推荐写法：DTO 从项目 wrapper 入口导入
        {
          code: "import { RealPartialType, RealPickType } from '@walnut-server/utils/dto'",
          filename: DTO_FILE,
        },
        // DTO 内其它 swagger 导入照常允许（ApiProperty / OmitType / IntersectionType）
        {
          code: "import { ApiProperty, IntersectionType, OmitType } from '@nestjs/swagger'",
          filename: DTO_FILE,
        },
        // 同名符号来自其它模块不归本规则
        {
          code: "import { PartialType, PickType } from 'class-transformer'",
          filename: DTO_FILE,
        },
        // 非 DTO 文件不适用
        {
          code: "import { PickType, PartialType } from '@nestjs/swagger'",
          filename: NON_DTO_FILE,
        },
        // wrapper 自身豁免：它正是原生 PickType / PartialType 的封装处
        {
          code: "import { ApiProperty, PartialType, PickType } from '@nestjs/swagger'",
          filename: WRAPPER_FILE,
        },
        // 只在 *.dto.ts 生效；其它 dto.ts 不在范围内
        {
          code: "import { PickType } from '@nestjs/swagger'",
          filename: 'libs/system/src/role/dto.ts',
        },
      ],
      invalid: [
        {
          code: "import { PickType } from '@nestjs/swagger'",
          filename: DTO_FILE,
          errors: [{ messageId: 'nativeDtoType', data: { name: 'PickType' } }],
        },
        {
          code: "import { PartialType } from '@nestjs/swagger'",
          filename: DTO_FILE,
          errors: [{ messageId: 'nativeDtoType', data: { name: 'PartialType' } }],
        },
        {
          code: "import { ApiProperty, PartialType, PickType } from '@nestjs/swagger'",
          filename: DTO_FILE,
          errors: [
            { messageId: 'nativeDtoType', data: { name: 'PartialType' } },
            { messageId: 'nativeDtoType', data: { name: 'PickType' } },
          ],
        },
        // 别名导入按 imported 名判定
        {
          code: "import { PickType as SwaggerPickType } from '@nestjs/swagger'",
          filename: DTO_FILE,
          errors: [{ messageId: 'nativeDtoType', data: { name: 'PickType' } }],
        },
        // Windows 反斜杠 filename 同样命中
        {
          code: "import { PartialType } from '@nestjs/swagger'",
          filename: 'libs\\system\\src\\role\\dto\\role.dto.ts',
          errors: [{ messageId: 'nativeDtoType', data: { name: 'PartialType' } }],
        },
        // 实际使用形态（extends 原生 mixin）同样命中
        {
          code: [
            "import { PickType, PartialType } from '@nestjs/swagger'",
            'class BaseDTO {}',
            'export class PickProbeDTO extends PickType(BaseDTO, ["name"]) {}',
            'export class PartialProbeDTO extends PartialType(BaseDTO) {}',
          ].join('\n'),
          filename: 'apps/api/src/modules/system/user/dto/probe.dto.ts',
          errors: [
            { messageId: 'nativeDtoType', data: { name: 'PickType' } },
            { messageId: 'nativeDtoType', data: { name: 'PartialType' } },
          ],
        },
      ],
    })
  })

  it('isDtoSourceFile：仅 *.dto.ts 在范围内，wrapper dto.ts 豁免', () => {
    expect(isDtoSourceFile(DTO_FILE)).toBe(true)
    expect(isDtoSourceFile('apps\\api\\src\\modules\\system\\user\\dto\\user.dto.ts')).toBe(true)
    expect(isDtoSourceFile(WRAPPER_FILE)).toBe(false)
    expect(isDtoSourceFile(NON_DTO_FILE)).toBe(false)
  })
})

describe('resolveLibRoot —— lib 根推导锚定 <cwd>/libs', () => {
  it('cwd 相对 filename 归一到 <cwd>/libs/<name>', () => {
    expect(resolveLibRoot(process.cwd(), LIB_INDEX)).toBe(libRootOf('system'))
  })

  it('反斜杠 filename（Windows 形态）归一后同样命中', () => {
    expect(resolveLibRoot(process.cwd(), LIB_SERVICE_BACKSLASH)).toBe(libRootOf('system'))
  })

  it('检出目录的祖先含 libs/<name> 时不把祖先当 lib 根（旧实现会 fail-open）', () => {
    // cwd 本身位于 `libs/checkout/` 之下：旧实现在整条路径里找第一个 `libs/<name>/`，
    // 会把 `<pkg>/libs/checkout` 误认成 lib 根，从而放过所有逃逸边
    const cwd = resolve(process.cwd(), 'libs/checkout/apps/server')
    expect(resolveLibRoot(cwd, resolve(cwd, 'libs/identity/src/index.ts'))).toBe(
      resolve(cwd, 'libs/identity').replace(/\\/g, '/'),
    )
  })

  it('libs/ 之外返回 null', () => {
    expect(resolveLibRoot(process.cwd(), 'apps/api/src/app.module.ts')).toBeNull()
    // 路径里带 libs/ 字样但不以 <cwd>/libs/ 开头：不归本规则管
    expect(resolveLibRoot(process.cwd(), 'apps/server/libs/system/src/index.ts')).toBeNull()
  })
})

/**
 * `sort-nestjs-decorators` 的顺序表用例（4A：新收录 ApiOperation / ApiResponse / ApiExcludeEndpoint）。
 *
 * 为什么不用 RuleTester：本规则的判定对象是**装饰器**，而 ESTree 里没有 `decorators`
 * （那是 typescript-eslint 的 AST 扩展）—— RuleTester 要跑就得给它一个能解析装饰器的 parser
 * （`@typescript-eslint/parser`），它不在本包依赖里（只在 pnpm store 里作 @antfu/eslint-config 的
 * 传递依赖），本批不新增依赖。所以这里直接调 `create()`，把「装饰器节点 + 极小 sourceCode 桩」喂给
 * visitor —— 规则对 AST 的依赖面就那么几个字段（decorators / range / loc，且行号 1 时连缩进都不取）。
 */
describe('sort-nestjs-decorators —— 方法装饰器顺序表（含 4A 新收录的三者）', () => {
  const sortRule = localRules.rules['sort-nestjs-decorators']!

  /** 造一个「方法 + 若干装饰器」的假节点（行号恒为 1：getIndent 直接返回空串，不碰 sourceCode） */
  function methodNode(names: readonly string[]) {
    return {
      decorators: names.map((name, idx) => ({
        expression: { type: 'CallExpression', callee: { type: 'Identifier', name } },
        range: [idx * 100, idx * 100 + 90],
        loc: { start: { line: 1 } },
      })),
      range: [0, names.length * 100],
      loc: { start: { line: 1 } },
      value: { params: [] },
    }
  }

  function runSort(names: readonly string[]): string[] {
    const reported: string[] = []
    const context = {
      options: [{}],
      sourceCode: {
        getIndexFromLoc: () => 0,
        getText: () => '',
        text: '',
      },
      report: (descriptor: { message?: string }) => {
        reported.push(descriptor.message ?? '')
      },
    }

    const listeners = sortRule.create(context as never) as unknown as {
      MethodDefinition: (node: unknown) => void
    }
    listeners.MethodDefinition(methodNode(names))

    return reported
  }

  it('合法顺序不报：ApiOkResponse → ApiOperation → ApiResponse → FreeResponse → UseGuards', () => {
    expect(
      runSort([
        'Get',
        'HttpCode',
        'WalnutAdminDecoratorHasPermission',
        'ApiParam',
        'ApiQuery',
        'ApiOkResponse',
        'ApiOperation',
        'ApiResponse',
        'WalnutAdminDecoratorFreeResponse',
        'UseGuards',
      ]),
    ).toEqual([])
  })

  it('cap 形态（FreeResponse 收尾）合法：ApiOkResponse → ApiOperation → FreeResponse', () => {
    expect(
      runSort([
        'Post',
        'HttpCode',
        'WalnutAdminGuardSignFree',
        'ApiOkResponse',
        'ApiOperation',
        'WalnutAdminDecoratorFreeResponse',
      ]),
    ).toEqual([])
  })

  it('apiOperation 排在 @UseGuards 之后要报（这正是漏收进顺序表时的旧行为）', () => {
    const reported = runSort(['ApiOkResponse', 'UseGuards', 'ApiOperation'])
    expect(reported.length).toBe(1)
    expect(reported[0]).toContain('Method decorators')
  })

  it('apiOperation 必须排在 ApiOkResponse 之后（不是之前）', () => {
    const reported = runSort(['ApiOperation', 'ApiOkResponse'])
    expect(reported.length).toBe(1)
  })

  it('apiResponse / ApiExcludeEndpoint 与 ApiOperation 同档但不互相打乱（保持原序）', () => {
    expect(runSort(['ApiOperation', 'ApiResponse', 'ApiExcludeEndpoint'])).toEqual([])
    // 未知档的装饰器（@Sse / @HealthCheck 这类）仍然排在最后 —— 新收录后 @Sse 必须在 @ApiOperation 之后
    expect(runSort(['ApiOperation', 'ApiExcludeEndpoint', 'Sse'])).toEqual([])
    expect(runSort(['Sse', 'ApiOperation']).length).toBe(1)
  })
})

describe('sort-nestjs-decorators —— 参数装饰器顺序表（ParamUuid / ParamUuids）', () => {
  const sortRule = localRules.rules['sort-nestjs-decorators']!

  /** 造一个「方法 + 参数装饰器列表」的假节点（行号恒为 1，不触碰 sourceCode） */
  function paramNode(names: readonly string[]) {
    const params = names.map((name, idx) => ({
      decorators: [
        {
          expression: { type: 'CallExpression', callee: { type: 'Identifier', name } },
          range: [idx * 100, idx * 100 + 60],
          loc: { start: { line: 1 } },
        },
      ],
      range: [idx * 100 + 60, idx * 100 + 90],
      loc: { start: { line: 1 } },
    }))
    return {
      decorators: [],
      range: [0, names.length * 100],
      loc: { start: { line: 1 } },
      value: { params },
    }
  }

  function runParamSort(names: readonly string[]): string[] {
    const reported: string[] = []
    const context = {
      options: [{}],
      sourceCode: {
        getIndexFromLoc: () => 0,
        getText: () => '',
        text: '',
      },
      report: (descriptor: { message?: string }) => {
        reported.push(descriptor.message ?? '')
      },
    }
    const listeners = sortRule.create(context as never) as unknown as {
      MethodDefinition: (node: unknown) => void
    }
    listeners.MethodDefinition(paramNode(names))
    return reported
  }

  it('txSession → paramUuid → body 合法（dto.md 参数表第 3 / 5 / 6 档）', () => {
    expect(runParamSort(['WalnutTxSession', 'WalnutAdminDecoratorParamUuid', 'Body'])).toEqual([])
  })

  it('body 在 paramUuid 前要报（旧 Mongo 顺序表把 paramUuid 当未知项时会放过）', () => {
    const reported = runParamSort(['WalnutTxSession', 'Body', 'WalnutAdminDecoratorParamUuid'])
    expect(reported.length).toBe(1)
    expect(reported[0]).toContain('Parameters should be ordered')
  })

  it('paramUuids 与 paramUuid 同档', () => {
    expect(runParamSort(['WalnutTxSession', 'WalnutAdminDecoratorParamUuids', 'Body'])).toEqual([])
  })
})
