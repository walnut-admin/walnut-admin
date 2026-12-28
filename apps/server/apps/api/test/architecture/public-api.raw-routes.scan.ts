import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import ts from 'typescript'

import type { WalnutPublicApiRawMount } from './public-api.registry'

/**
 * raw Express 挂载的反向源码扫描（test-side）：只读三份组合根 / 引导文件，不执行应用。
 * 解析 `app.use` / `app.useStaticAssets` / `instance.get|all`，并核对 main 对两个 composition 的接线。
 */
export type WalnutRawExpressSource = 'main.ts' | 'probes.composition.ts' | 'metrics.composition.ts'

export interface IWalnutRawExpressMount {
  readonly source: WalnutRawExpressSource
  readonly mount: WalnutPublicApiRawMount
  readonly path: string
  readonly line: number
}

export interface IWalnutRawExpressScan {
  readonly mounts: readonly IWalnutRawExpressMount[]
  /** main.ts 是否真的调用了 mountProbeRoutes / mountMetricsRoute */
  readonly wiring: { readonly probes: boolean; readonly metrics: boolean }
}

const RAW_SOURCE_FILES: readonly { source: WalnutRawExpressSource; file: string }[] = [
  { source: 'main.ts', file: 'apps/api/src/main.ts' },
  { source: 'probes.composition.ts', file: 'apps/api/src/app/probes.composition.ts' },
  { source: 'metrics.composition.ts', file: 'apps/api/src/app/metrics.composition.ts' },
]

function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
}

function collectStringConstants(sourceFile: ts.SourceFile): Map<string, string> {
  const values = new Map<string, string>()
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))
    ) {
      values.set(node.name.text, node.initializer.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return values
}

function collectInitializedNames(
  sourceFile: ts.SourceFile,
  predicate: (initializerText: string) => boolean,
): Set<string> {
  const names = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      predicate(node.initializer.getText(sourceFile))
    ) {
      names.add(node.name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return names
}

/** 解析字符串 / 常量标识符 / 模板；无法静态求值的表达式保留为 `{表达式原文}` 占位 */
function resolvePathText(
  expression: ts.Expression | undefined,
  constants: ReadonlyMap<string, string>,
): string | undefined {
  if (expression === undefined) return undefined
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    return expression.text
  }
  if (ts.isIdentifier(expression)) return constants.get(expression.text)
  if (!ts.isTemplateExpression(expression)) return undefined

  let text = expression.head.text
  for (const span of expression.templateSpans) {
    const raw = span.expression.getText()
    const identifier = ts.isIdentifier(span.expression) ? span.expression.text : undefined
    const value = identifier === undefined ? constants.get(raw) : constants.get(identifier)
    text += value ?? `{${raw}}`
    text += span.literal.text
  }
  return text
}

function staticPrefixOf(
  call: ts.CallExpression,
  sourceFile: ts.SourceFile,
  constants: ReadonlyMap<string, string>,
): string | undefined {
  const options = call.arguments[1]
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return undefined

  const prefix = options.properties.find(
    (property) =>
      ts.isPropertyAssignment(property) && property.name.getText(sourceFile) === 'prefix',
  )
  if (prefix === undefined || !ts.isPropertyAssignment(prefix)) return undefined

  const resolved = resolvePathText(prefix.initializer, constants)
  if (resolved === undefined) return undefined
  return resolved.endsWith('/') ? `${resolved}*` : resolved
}

/** 反向扫描三份源码里的 raw Express 挂载点；不接受注入清单，避免与登记表形成同源循环 */
export function scanRawExpressRoutes(serverRoot: string = process.cwd()): IWalnutRawExpressScan {
  const wiring: { probes: boolean; metrics: boolean } = { probes: false, metrics: false }
  const mounts: IWalnutRawExpressMount[] = []

  for (const { source, file } of RAW_SOURCE_FILES) {
    const sourceText = readFileSync(resolve(serverRoot, file), 'utf8')
    const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true)
    const constants = collectStringConstants(sourceFile)
    const rawInstances = collectInitializedNames(
      sourceFile,
      (text) => text.includes('getHttpAdapter()') && text.includes('getInstance()'),
    )
    const rawApps = collectInitializedNames(sourceFile, (text) =>
      text.includes('NestFactory.create'),
    )

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        if (source === 'main.ts' && ts.isIdentifier(node.expression)) {
          if (node.expression.text === 'mountProbeRoutes') wiring.probes = true
          if (node.expression.text === 'mountMetricsRoute') wiring.metrics = true
        }

        if (
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression)
        ) {
          const target = node.expression.expression.text
          const method = node.expression.name.text

          if (rawInstances.has(target) && (method === 'get' || method === 'all')) {
            const path = resolvePathText(node.arguments[0], constants)
            if (path !== undefined) {
              mounts.push({
                source,
                mount: method === 'get' ? 'instance.get' : 'instance.all',
                path,
                line: lineOf(sourceFile, node),
              })
            }
          }

          if (rawApps.has(target) && method === 'use') {
            const path = resolvePathText(node.arguments[0], constants)
            if (path !== undefined) {
              mounts.push({ source, mount: 'app.use', path, line: lineOf(sourceFile, node) })
            }
          }

          if (rawApps.has(target) && method === 'useStaticAssets') {
            const path = staticPrefixOf(node, sourceFile, constants)
            if (path !== undefined) {
              mounts.push({
                source,
                mount: 'app.useStaticAssets',
                path,
                line: lineOf(sourceFile, node),
              })
            }
          }
        }
      }

      ts.forEachChild(node, visit)
    }

    visit(sourceFile)
  }

  return {
    mounts: mounts.sort(
      (a, b) => a.path.localeCompare(b.path) || a.mount.localeCompare(b.mount) || a.line - b.line,
    ),
    wiring,
  }
}
