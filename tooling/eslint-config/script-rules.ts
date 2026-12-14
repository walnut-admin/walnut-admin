import type { Rule } from 'eslint'

/**
 * 本地 ESLint 规则：脚本入口的两条形态约定。
 *
 * 为什么是本地规则：约定长在每个文件内部，写门禁脚本反而要自己解析 AST 与文件发现。
 * `script-header` 只保证「有一段文件头」，不保证质量；挡的是「新加 bin 一句注释都没有」。
 * `script-exit-code` 只认 `process.exit(<字面量>)` 与 `main()` 里的 `return <字面量>`，
 * 允许集 0/1/2/3（3 = 未验证，规范由 `SkippedError` 产生）。
 * 刻意不查 `process.exit(变量)` 与 `process.exitCode = N`（判不出取值 / 信号码出口）。
 */

/** 本仓的四态退出码。写在规则里而不是散在调用方 —— 它是「退出码」这件事的全部语义。 */
const DEFAULT_ALLOWED = [0, 1, 2, 3]

interface ExitCodeOptions {
  allowed?: number[]
}

/**
 * 取数字字面量的值。必须同时处理一元负号：`process.exit(-1)` 是
 * `UnaryExpression(-, Literal(1))`，只认 `Literal` 会让 `-1` 静默漏过。
 */
function numericLiteral(node: unknown): number | null {
  const n = node as
    | { type?: string; value?: unknown; operator?: string; argument?: unknown }
    | undefined
  if (n?.type === 'Literal' && typeof n.value === 'number') return n.value
  if (
    n?.type === 'UnaryExpression' &&
    n.operator === '-' &&
    typeof n.argument === 'object' &&
    n.argument !== null
  ) {
    const inner = numericLiteral(n.argument)
    return inner === null ? null : -inner
  }
  return null
}

const scriptHeader: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Require a leading comment block in script entry files',
    },
    schema: [],
    messages: {
      missing:
        '脚本入口必须有文件头注释（说明这个脚本做什么）—— 本仓 bin 的惯例是开头一段 `//` 或 `/** */`。',
    },
  },

  create(context) {
    const sourceCode = context.sourceCode
    return {
      Program(node) {
        const first = node.body[0]
        if (first === undefined) return
        // `range[1] <= first.range[0]` = 只认**第一个语句之前**的注释。
        // （ESLint 的类型把 `range` 标成可选，但解析器一定会给 —— 拿不到就当没有，
        //   宁可漏报也不误报。）
        const head = first.range?.[0] ?? -1
        const header = sourceCode.getAllComments().some((comment) => {
          // shebang 不算文件头（它每份都一样，说明不了任何事）。必须按运行期
          // `type === 'Shebang'` 判：ESLint 类型定义里没有这一支，要显式放宽成 string
          // 再比，否则会被 TS 判成恒真比较。
          if ((comment.type as string) === 'Shebang') return false
          return (comment.range?.[1] ?? Number.POSITIVE_INFINITY) <= head
        })
        if (!header) context.report({ node: first, messageId: 'missing' })
      },
    }
  },
}

const scriptExitCode: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Restrict script exit codes to the repo four-state convention (0/1/2/3)',
    },
    schema: [
      {
        type: 'object',
        properties: { allowed: { type: 'array', items: { type: 'number' } } },
        additionalProperties: false,
      },
    ],
    messages: {
      exit: '退出码只能是 0（通过）/ 1（查出违规）/ 2（前置未满足）/ 3（未验证：压根没跑），这里写的是 {{value}}。',
      mainReturn: '`main()` 的返回值就是退出码，只能是 0 / 1 / 2 / 3，这里返回的是 {{value}}。',
    },
  },

  create(context) {
    const options = (context.options[0] ?? {}) as ExitCodeOptions
    const allowed = new Set(options.allowed ?? DEFAULT_ALLOWED)

    /** 最近的一层函数是不是名为 `main` 的函数声明 */
    function insideMain(node: unknown): boolean {
      const ancestors = context.sourceCode.getAncestors(node as never)
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const a = ancestors[i] as { type?: string; id?: { name?: string } | null }
        const isFunction =
          a.type === 'FunctionDeclaration' ||
          a.type === 'FunctionExpression' ||
          a.type === 'ArrowFunctionExpression'
        if (!isFunction) continue
        return a.type === 'FunctionDeclaration' && a.id?.name === 'main'
      }
      return false
    }

    return {
      CallExpression(node) {
        const callee = node.callee as {
          type?: string
          object?: { name?: string }
          property?: { name?: string }
        }
        const isProcessExit =
          callee.type === 'MemberExpression' &&
          callee.object?.name === 'process' &&
          callee.property?.name === 'exit'
        if (!isProcessExit || node.arguments.length !== 1) return
        const value = numericLiteral(node.arguments[0])
        if (value === null || allowed.has(value)) return
        context.report({ node, messageId: 'exit', data: { value: String(value) } })
      },

      ReturnStatement(node) {
        const value = numericLiteral(node.argument)
        if (value === null || allowed.has(value)) return
        if (!insideMain(node)) return
        context.report({
          node: node.argument as never,
          messageId: 'mainReturn',
          data: { value: String(value) },
        })
      },
    }
  },
}

const plugin: { rules: Record<string, Rule.RuleModule> } = {
  rules: {
    'script-header': scriptHeader,
    'script-exit-code': scriptExitCode,
  },
}

export default plugin
export { DEFAULT_ALLOWED, scriptExitCode, scriptHeader }
