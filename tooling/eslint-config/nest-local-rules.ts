import type { Rule } from 'eslint'
import { dirname, relative, resolve } from 'node:path'

/**
 * 本地 ESLint 规则集（nest 预设专用）：
 * - `sort-nestjs-decorators`：强制 NestJS 装饰器与参数的书写顺序；
 * - `no-cross-lib-relative-import`：禁止 libs 内相对路径跨 lib 逃逸（分层 no-restricted-imports 只认 `@walnut-server/*`，相对路径是盲区）；
 * - `no-native-swagger-dto-types`：DTO 文件禁用 `@nestjs/swagger` 原生 `PickType` / `PartialType`，
 *   改用 `@walnut-server/utils/dto` 的 `RealPickType` / `RealPartialType`。
 *
 * 装饰器是 @typescript-eslint 的 AST 扩展，为一条规则引入其 utils 不值；边界处用窄接口 +
 * `as` 收口，形状不对时运行期读不到属性，而不是静默误判。
 */

/** 装饰器节点（只声明本规则真正读到的字段） */
interface DecoratorLike {
  expression: {
    type: string
    name?: string
    callee?: { type?: string; name?: string }
  }
  range: [number, number]
  loc: { start: { line: number } }
}

/** 可挂装饰器的节点（类声明 / 方法定义 / 参数） */
interface DecoratedLike {
  decorators?: DecoratorLike[]
  range: [number, number]
  loc: { start: { line: number } }
}

/** 参数节点（可能是解构/默认值形态） */
interface ParameterLike extends DecoratedLike {
  type: string
  left?: ParameterLike
}

/** 方法定义节点 */
interface MethodLike extends DecoratedLike {
  value?: { params?: ParameterLike[] } | null
}

/** 本规则接受的可选配置 */
interface RuleOptionsLike {
  methodOrder?: string[]
  paramOrder?: string[]
  classOrder?: string[]
}

/** 带 `source` 的语句节点（`import ... from` / `export ... from`；无 source 的 export 为 null / 缺省） */
interface SourceLike {
  source?: { value?: unknown } | null
}

/** 路径统一成 posix 形态（Windows 反斜杠与 POSIX 斜杠在规则里只在比较时才一致） */
function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/')
}

/**
 * `no-native-swagger-dto-types` 的文件范围：DTO 文件统一以 `.dto.ts` 结尾。
 * wrapper 自身 `libs/utils/src/dto.ts`（原生 PickType / PartialType 的唯一合法封装处）
 * 不以 `.dto.ts` 结尾，天然落在范围外；nest 预设的规则段也只对 `*.dto.ts` 启用。
 */
export function isDtoSourceFile(filename: string): boolean {
  return toPosixPath(filename).endsWith('.dto.ts')
}

/**
 * 文件所属内部 lib 根的绝对 posix 路径；不在 `<cwd>/libs/<name>/` 下时返回 null。
 * 必须锚定 `resolve(cwd, 'libs')` 前缀（而非路径里第一个 `libs/<name>/`），否则祖先目录
 * 含同名段时会把假 lib 根当成真的，跨 lib 检查全部 fail-open。
 * 导出仅供单测覆盖祖先目录场景。
 */
export function resolveLibRoot(cwd: string, filename: string): string | null {
  const libsRoot = toPosixPath(resolve(cwd, 'libs'))
  const absolute = toPosixPath(resolve(cwd, toPosixPath(filename)))

  const rest = absolute.startsWith(`${libsRoot}/`) ? absolute.slice(libsRoot.length + 1) : ''
  const libName = rest.split('/')[0]
  if (!libName) return null

  return `${libsRoot}/${libName}`
}

/** 方法装饰器顺序 */
const DEFAULT_METHOD_ORDER = [
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
  'HttpCode',
  'WalnutAdminDecoratorHasPermission',
  'WalnutAdminDecoratorHasRole',
  'WalnutAdminDecoratorFunctionalGuard',
  'WalnutAdminDecoratorList',
  'WalnutAdminDecoratorCreate',
  'WalnutAdminDecoratorRead',
  'WalnutAdminDecoratorUpdate',
  'WalnutAdminDecoratorDelete',
  'WalnutAdminDecoratorDeleteMany',
  'WalnutAdminGuardJwtOptional',
  'WalnutAdminGuardLockFree',
  'WalnutAdminGuardSignFree',
  'WalnutAdminGuardMFAFree',
  'WalnutAdminGuardJwtFree',
  'WalnutAdminGuardCapFree',
  'WalnutAdminGuardDeviceFree',
  'WalnutAdminGuardIpFree',
  'WalnutTx',
  'ApiExtraModels',
  'ApiParam',
  'ApiQuery',
  'ApiBody',
  'ApiWalnutOkResponse',
  'ApiOkResponse',
  // `@ApiOperation` / `@ApiResponse` / `@ApiExcludeEndpoint` 原先不在顺序表里，落进
  // 「未知」档会被 lint:fix 顶到最末，看起来像「文档装饰器该排最后」。现在按 OpenAPI
  // 书写习惯落在 ApiOkResponse 之后；仍不在表里的装饰器继续落最末一档。
  'ApiOperation',
  'ApiResponse',
  'ApiExcludeEndpoint',
  'WalnutAdminDecoratorFreeResponse',
  'WalnutAdminDecoratorCache',
  'WalnutAdminDecoratorAuthLog',
  'WalnutAdminDecoratorOperateLog',
  'WalnutAdminDecoratorThrottle',
  'WalnutAdminDecoratorDevOnly',
  'Render',
  'UseGuards',
]

/** 参数装饰器顺序（用于参数排序） */
const DEFAULT_PARAM_ORDER = [
  'WalnutAdminDecoratorJti',
  'WalnutAdminDecoratorUser',
  'WalnutAdminDecoratorDeviceId',
  'WalnutTxSession',
  'WalnutAdminDecoratorCookie',
  'WalnutAdminDecoratorParamUuid',
  'WalnutAdminDecoratorParamUuids',
  'Req',
  'Request',
  'Res',
  'Response',
  'Param',
  'Query',
  'Body',
  'Headers',
  'Ip',
  'I18n',
]

/** 类装饰器顺序 */
const DEFAULT_CLASS_ORDER = ['Controller', 'ApiTags', 'UseGuards']

/** `@nestjs/swagger` 的原生 DTO 派生 mixin（项目包装在 `@walnut-server/utils/dto`） */
const NATIVE_SWAGGER_DTO_TYPES = new Set(['PickType', 'PartialType'])

const plugin: { rules: Record<string, Rule.RuleModule> } = {
  rules: {
    'sort-nestjs-decorators': {
      meta: {
        type: 'layout',
        fixable: 'code',
        docs: {
          description: 'Enforce consistent ordering of NestJS decorators',
        },
        schema: [
          {
            type: 'object',
            properties: {
              methodOrder: { type: 'array', items: { type: 'string' } },
              paramOrder: { type: 'array', items: { type: 'string' } },
              classOrder: { type: 'array', items: { type: 'string' } },
            },
          },
        ],
      },

      create(context) {
        const options = (context.options[0] ?? {}) as RuleOptionsLike
        const methodOrder = options.methodOrder ?? DEFAULT_METHOD_ORDER
        const paramOrder = options.paramOrder ?? DEFAULT_PARAM_ORDER
        const classOrder = options.classOrder ?? DEFAULT_CLASS_ORDER

        function getPriority(name: string, orderArray: string[]): number {
          const index = orderArray.findIndex((prefix) => name.startsWith(prefix))
          return index === -1 ? orderArray.length : index
        }

        function extractName(decorator: DecoratorLike): string {
          if (decorator.expression.type === 'CallExpression')
            return decorator.expression.callee?.name ?? ''
          if (decorator.expression.type === 'Identifier') return decorator.expression.name ?? ''
          return ''
        }

        /** 该节点所在行的缩进（`fix` 里拼多行文本时要用） */
        function getIndent(node: DecoratedLike): string {
          const startLine = node.loc.start.line
          if (startLine === 1) return ''

          const sourceCode = context.sourceCode
          const lineStart = sourceCode.getIndexFromLoc({ line: startLine, column: 0 })
          const nodeStart = node.range[0]
          const line = sourceCode.getText().substring(lineStart, nodeStart)
          return /^\s*/.exec(line)?.[0] ?? ''
        }

        function sortByPriority<T extends { name: string; idx: number }>(
          items: T[],
          orderArray: string[],
        ): T[] {
          return [...items].sort((a, b) => {
            const priorityA = getPriority(a.name, orderArray)
            const priorityB = getPriority(b.name, orderArray)
            return priorityA !== priorityB ? priorityA - priorityB : a.idx - b.idx
          })
        }

        function handleClassOrMethodDecorators(
          node: DecoratedLike,
          orderArray: string[],
          nodeType: string,
        ): void {
          const decorators = node.decorators
          if (!decorators || decorators.length <= 1) return

          const entries = decorators.map((decorator, idx) => ({
            node: decorator,
            name: extractName(decorator),
            idx,
          }))

          const sorted = sortByPriority(entries, orderArray)
          const needsFix = entries.some((entry, index) => entry.name !== sorted[index]!.name)
          if (!needsFix) return

          context.report({
            // ESTree 的节点类型里没有 decorators / value 这些 TS-ESLint 扩展字段，
            // 而这里只是把真实节点交给报告器定位用 ⇒ 收口成 never（不引入 @typescript-eslint/utils）
            node: node as never,
            message: `${nodeType} decorators should be ordered according to the style guide`,
            fix(fixer) {
              const sourceCode = context.sourceCode
              const first = decorators[0]!
              const last = decorators[decorators.length - 1]!
              const indent = getIndent(first)

              const texts = sorted.map((entry) => sourceCode.getText(entry.node as never))
              const newText = texts.join(`\n${indent}`)

              return fixer.replaceTextRange([first.range[0], last.range[1]], newText)
            },
          })
        }

        return {
          ClassDeclaration(node) {
            handleClassOrMethodDecorators(node as unknown as DecoratedLike, classOrder, 'Class')
          },

          MethodDefinition(node) {
            const method = node as unknown as MethodLike

            // 1. 处理方法装饰器
            handleClassOrMethodDecorators(method, methodOrder, 'Method')

            // 2. 处理参数排序
            const params = method.value?.params
            if (!params || params.length <= 1) return

            const entries = params.map((param, idx) => {
              // 处理解构参数
              const actualParam: ParameterLike =
                param.type === 'AssignmentPattern' && param.left ? param.left : param
              const decorators = actualParam.decorators ?? []

              // 获取参数的主要装饰器名称（第一个装饰器）
              const mainDecoratorName = decorators.length > 0 ? extractName(decorators[0]!) : ''

              // 计算完整范围（包括装饰器）
              const startPos = decorators.length > 0 ? decorators[0]!.range[0] : param.range[0]
              const endPos = param.range[1]

              return {
                node: actualParam,
                mainDecoratorName,
                priority: getPriority(mainDecoratorName, paramOrder),
                fullRange: [startPos, endPos] as [number, number],
                idx,
              }
            })

            // 按装饰器优先级排序
            const sorted = [...entries].sort((a, b) => {
              if (a.priority !== b.priority) return a.priority - b.priority
              return a.idx - b.idx
            })

            // 检查是否需要重排
            const needsFix = entries.some(
              (entry, index) => entry.mainDecoratorName !== sorted[index]!.mainDecoratorName,
            )
            if (!needsFix) return

            context.report({
              node: method.value as never,
              message: 'Parameters should be ordered by their decorator types',
              fix(fixer) {
                const sourceCode = context.sourceCode
                const firstParam = entries[0]!
                const lastParam = entries[entries.length - 1]!

                // 获取第一个参数的缩进
                const paramIndent = getIndent(firstParam.node)

                // 获取每个参数的完整文本（包括装饰器）
                const paramTexts = sorted.map((entry) =>
                  sourceCode.text.substring(entry.fullRange[0], entry.fullRange[1]).trim(),
                )

                // 用换行和缩进连接参数
                const newParamsText = paramTexts.join(`,\n${paramIndent}`)

                return fixer.replaceTextRange(
                  [firstParam.fullRange[0], lastParam.fullRange[1]],
                  newParamsText,
                )
              },
            })
          },
        }
      },
    },

    /**
     * lib 内相对路径禁止跨 lib 逃逸（import 与 re-export 两类依赖边）。
     * 分层门禁的 no-restricted-imports 只认识 `@walnut-server/*` 别名，相对路径能绕过整张
     * 方向表；这里要求解析后的绝对路径仍在 `<cwd>/libs/<name>/` 内，libs 之外不适用。
     * ESLint 10 已移除 `context.getFilename()`，用 `context.filename`。
     */
    'no-cross-lib-relative-import': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Disallow relative imports / re-exports that escape the current internal lib (libs/<name>)',
        },
        schema: [],
        messages: {
          crossLib:
            '相对路径已逃出当前 lib：{{source}} 解析到 {{target}}。跨 lib 依赖请用 @walnut-server/* 别名，让分层门禁可见。',
        },
      },

      create(context) {
        const libRoot = resolveLibRoot(context.cwd, context.filename)
        if (libRoot === null) return {}

        const fileDir = dirname(resolve(context.cwd, toPosixPath(context.filename)))

        /** source 是相对路径且解析后逃出 lib 根时返回该边（否则 null） */
        function findEscapedSource(node: SourceLike): { source: string; target: string } | null {
          const source = node.source?.value
          if (typeof source !== 'string') return null
          if (!source.startsWith('./') && !source.startsWith('../')) return null

          const target = toPosixPath(resolve(fileDir, source))
          if (target === libRoot || target.startsWith(`${libRoot}/`)) return null

          return { source, target: `./${relative(context.cwd, target).replace(/\\/g, '/')}` }
        }

        /** ImportDeclaration / ExportNamedDeclaration / ExportAllDeclaration 共用（无 source 的 export 跳过） */
        function checkSource(node: SourceLike): void {
          const escaped = findEscapedSource(node)
          if (escaped === null) return

          context.report({
            // ESTree 的节点类型没有本规则需要的 TS-ESLint 扩展，且这里只是把真实节点交给报告器定位
            node: node as never,
            messageId: 'crossLib',
            data: escaped,
          })
        }

        return {
          ImportDeclaration: checkSource,
          ExportNamedDeclaration: checkSource,
          ExportAllDeclaration: checkSource,
        }
      },
    },

    /**
     * DTO 文件禁止从 `@nestjs/swagger` 导入原生 `PickType` / `PartialType`。
     * 原生版本不补 `@Expose()`，全局 ClassSerializerInterceptor 开了
     * `excludeExtraneousValues: true` 会把字段静默过滤掉（200 但字段消失）；
     * 请改用 `@walnut-server/utils/dto` 的 `RealPickType` / `RealPartialType`。
     * 只在 `*.dto.ts` 生效（wrapper 自身 `libs/utils/src/dto.ts` 不在范围内）；
     * `ApiProperty` / `OmitType` / `IntersectionType` 等其它 swagger 导入照常允许。
     */
    'no-native-swagger-dto-types': {
      meta: {
        type: 'problem',
        docs: {
          description:
            'Disallow native PickType / PartialType from @nestjs/swagger in DTO files; use @walnut-server/utils/dto RealPickType / RealPartialType',
        },
        messages: {
          nativeDtoType:
            'DTO 禁止从 @nestjs/swagger 导入原生 {{name}}：请改用 @walnut-server/utils/dto 的 RealPickType / RealPartialType（原生版本不补 @Expose()，全局 ClassSerializerInterceptor 会静默过滤字段）。',
        },
        schema: [],
      },

      create(context) {
        if (!isDtoSourceFile(context.filename)) return {}

        return {
          ImportDeclaration(node) {
            if (node.source.value !== '@nestjs/swagger') return

            for (const specifier of node.specifiers) {
              if (specifier.type !== 'ImportSpecifier') continue

              const imported = specifier.imported
              const name = imported.type === 'Identifier' ? imported.name : imported.value
              if (typeof name !== 'string' || !NATIVE_SWAGGER_DTO_TYPES.has(name)) continue

              context.report({
                // ESTree 的 ImportSpecifier 由 TS-ESLint 解析器产出，节点类型与 eslint 的
                // 内置 ESTree 类型存在细微差异；这里只用于定位，收口成 never。
                node: specifier as never,
                messageId: 'nativeDtoType',
                data: { name },
              })
            }
          },
        }
      },
    },
  },
}

export default plugin
