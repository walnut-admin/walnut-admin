import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * Contract wire ↔ OpenAPI parity（drift）：16 条已上收映射（14 响应 + 2 请求）的顶层 key / required
 * 双向对账、G1 mutation required 回归、G3 simulate 请求回归，以及全量 operation 的响应壳与 code 枚举。
 * 真源：`openapi.json` + contract 源码 AST + admin 复合类型 / service 结果类型（不读审计产物）。
 * 生成物没重导或任一真源改字段没同步即红；双轨口径见 ADR 0023。
 */

// ───────────────────────────────────────────────────────────── OpenAPI shapes

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'] as const
type HttpMethod = (typeof HTTP_METHODS)[number]

interface IOpenApiSchema {
  $ref?: string
  type?: string
  allOf?: IOpenApiSchema[]
  properties?: Record<string, IOpenApiSchema>
  required?: string[]
  enum?: Array<string | number>
}

interface IOpenApiOperation {
  responses?: Record<string, { content?: Record<string, { schema?: IOpenApiSchema }> }>
  requestBody?: { content?: Record<string, { schema?: IOpenApiSchema }> }
}

interface IOpenApiDocument {
  paths?: Record<string, Partial<Record<HttpMethod, IOpenApiOperation>>>
  components?: { schemas?: Record<string, IOpenApiSchema> }
}

const SERVER_ROOT = process.cwd()
const REPO_ROOT = resolve(SERVER_ROOT, '../..')
const CONTRACT_SRC_DIR = join(REPO_ROOT, 'packages/platform-any/contract/src')
const ADMIN_POLICY_CENTER_API_FILE = join(REPO_ROOT, 'apps/admin/src/api/system/policy-center.ts')
const POLICY_CENTER_SERVICE_FILE = join(
  SERVER_ROOT,
  'libs/auth/src/modules/policy-center/policy-center.service.ts',
)
const OPENAPI_FILE = join(SERVER_ROOT, 'openapi.json')

const document = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as IOpenApiDocument

function compareStrings(left: string, right: string): number {
  return left.localeCompare(right)
}

function diff(left: readonly string[], right: readonly string[]): string[] {
  return left.filter((item) => !right.includes(item))
}

function operationOf(path: string, method: HttpMethod): IOpenApiOperation {
  const operation = document.paths?.[path]?.[method]
  if (operation === undefined) throw new Error(`openapi.json 缺少 ${method.toUpperCase()} ${path}`)
  return operation
}

function responseSchemaOf(operation: IOpenApiOperation): IOpenApiSchema | undefined {
  return operation.responses?.['200']?.content?.['application/json']?.schema
}

/** 200 JSON 响应的数据 schema ref（本仓统一为 `{ code, msg, data }` 壳里的 `data`） */
function dataRefOf(operation: IOpenApiOperation): string | undefined {
  return responseSchemaOf(operation)?.allOf?.[0]?.properties?.data?.$ref
}

function requestBodyRefOf(operation: IOpenApiOperation): string | undefined {
  return operation.requestBody?.content?.['application/json']?.schema?.$ref
}

interface IShape {
  keys: string[]
  required: string[]
}

function shapeOf(keys: readonly string[], required: readonly string[]): IShape {
  return {
    keys: [...new Set(keys)].sort(compareStrings),
    required: [...new Set(required)].sort(compareStrings),
  }
}

/** 读 `components.schemas[name]` 的顶层 key / required（穿透 `$ref` / `allOf`） */
function schemaShape(name: string): IShape {
  const schemas = document.components?.schemas ?? {}
  const root = schemas[name]
  if (root === undefined) throw new Error(`openapi.json 缺少 components.schemas.${name}`)

  const seen = new Set<string>()
  const keys: string[] = []
  const required: string[] = []

  const visit = (schema: IOpenApiSchema | undefined): void => {
    if (schema === undefined) return
    if (schema.$ref !== undefined) {
      const refName = schema.$ref.split('/').pop()
      if (refName !== undefined && !seen.has(refName)) {
        seen.add(refName)
        visit(schemas[refName])
      }
      return
    }
    for (const part of schema.allOf ?? []) visit(part)
    if (schema.properties !== undefined) {
      keys.push(...Object.keys(schema.properties))
      required.push(...(schema.required ?? []))
    }
  }

  visit(root)
  return shapeOf(keys, required)
}

function operationEntries(): Array<{
  path: string
  method: HttpMethod
  operation: IOpenApiOperation
}> {
  const entries: Array<{ path: string; method: HttpMethod; operation: IOpenApiOperation }> = []
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = item[method]
      if (operation !== undefined) entries.push({ path, method, operation })
    }
  }
  return entries
}

// ───────────────────────────────────────────────────── contract TS AST parsing

interface IInterfaceDecl {
  file: string
  keys: string[]
  required: string[]
  bases: string[]
}

type InterfaceIndex = Map<string, IInterfaceDecl>

interface IResolvedShape extends IShape {
  file: string
}

function parseInterfaces(file: string, source: string, index: InterfaceIndex): void {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )

  for (const statement of sourceFile.statements) {
    if (!ts.isInterfaceDeclaration(statement)) continue

    const keys: string[] = []
    const required: string[] = []
    for (const member of statement.members) {
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) continue
      if (!ts.isIdentifier(member.name) && !ts.isStringLiteral(member.name)) {
        throw new Error(`parity 解析器不支持 ${file} 中 ${statement.name.text} 的非字面量成员`)
      }
      keys.push(member.name.text)
      if (member.questionToken === undefined) required.push(member.name.text)
    }

    const bases = (statement.heritageClauses ?? []).flatMap((clause) =>
      clause.types.map((type) => type.expression.getText(sourceFile)),
    )
    const name = statement.name.text

    if (index.has(name)) {
      throw new Error(`parity 解析器遇到重名 interface ${name}（${file}），需扩展合并语义`)
    }
    index.set(name, {
      file,
      keys: [...new Set(keys)],
      required: [...new Set(required)],
      bases,
    })
  }
}

function loadInterfacesFromFiles(files: readonly string[]): InterfaceIndex {
  const index: InterfaceIndex = new Map()
  for (const file of files) {
    parseInterfaces(file, readFileSync(file, 'utf8'), index)
  }
  return index
}

function loadContractInterfaces(): InterfaceIndex {
  const files = readdirSync(CONTRACT_SRC_DIR)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .sort(compareStrings)
    .map((file) => join(CONTRACT_SRC_DIR, file))
  return loadInterfacesFromFiles(files)
}

function loadSingleFileInterfaces(file: string): InterfaceIndex {
  return loadInterfacesFromFiles([file])
}

/** 解析 interface 的顶层 key / required（含 `extends` 链，`?` 才是 optional） */
function resolveInterface(
  name: string,
  index: InterfaceIndex,
  seen: ReadonlySet<string> = new Set(),
): IResolvedShape {
  if (seen.has(name)) throw new Error(`interface 继承环：${[...seen, name].join(' -> ')}`)
  const declaration = index.get(name)
  if (declaration === undefined) throw new Error(`找不到 interface ${name}`)

  const nextSeen = new Set(seen)
  nextSeen.add(name)

  const keys = [...declaration.keys]
  const required = [...declaration.required]
  for (const base of declaration.bases) {
    // 只支持具名基接口（`Foo` / `Foo<T>`）；utility type 等需显式扩展解析器
    const baseName = base.replace(/<[\s\S]*>$/, '').trim()
    const resolved = resolveInterface(baseName, index, nextSeen)
    keys.push(...resolved.keys)
    required.push(...resolved.required)
  }

  return { file: declaration.file, ...shapeOf(keys, required) }
}

// ─────────────────────────────────────────────────── the 16 fixed wire mappings

type WireKind = 'response' | 'request'

interface IWireMapping {
  kind: WireKind
  method: HttpMethod
  /** OpenAPI path（占位符为 `{id}`，不是 Nest 的 `:id`） */
  path: string
  /** OpenAPI components.schemas 名 */
  schema: string
  /** contract 源码 interface 名（与 adminLocalType 二选一） */
  contractType?: string
  /** admin 本地复合 interface（policy-center mutation 响应） */
  adminLocalType?: string
}

const WIRE_MAPPINGS: readonly IWireMapping[] = [
  // ── 14 条响应（policy-center 9 / auth 3 / capabilities 2）
  {
    kind: 'response',
    method: 'post',
    path: '/auth/opaque/login/start',
    schema: 'AuthOpaqueUnifiedStartLoginResultDTO',
    contractType: 'IWalnutAdminOpaqueLoginStartResponse',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/auth/opaque/user/status',
    schema: 'AuthOpaquePasswordStatusDTO',
    contractType: 'IWalnutAdminOpaquePasswordStatus',
  },
  {
    kind: 'response',
    method: 'post',
    path: '/auth/password/strength/check',
    schema: 'PasswordStrengthCheckResultDTO',
    contractType: 'IWalnutAdminPasswordStrengthCheckResponse',
  },
  {
    // capabilities 双轨：miniapp / mobile-app 用 contract 型，admin 用生成的 AuthCapabilitiesDTO
    kind: 'response',
    method: 'get',
    path: '/auth/capabilities',
    schema: 'AuthCapabilitiesDTO',
    contractType: 'IWalnutAdminAuthCapabilities',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/auth/app/capabilities',
    schema: 'AppAuthCapabilitiesDTO',
    contractType: 'IWalnutAdminAppAuthCapabilities',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/system/policy-center/catalog',
    schema: 'PolicyCenterDTOCatalogResponse',
    contractType: 'IWalnutAdminPolicyCenterCatalog',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/system/policy-center/effective',
    schema: 'PolicyCenterDTOEffectiveResponse',
    contractType: 'IWalnutAdminPolicyCenterEffectiveResponse',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/system/policy-center/exceptions',
    schema: 'PolicyCenterDTOExceptionsResponse',
    contractType: 'IWalnutAdminPolicyExceptionResponse',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/system/policy-center/revisions',
    schema: 'PolicyCenterDTORevisionListResponse',
    contractType: 'IWalnutAdminPolicyRevisionListResponse',
  },
  {
    kind: 'response',
    method: 'get',
    path: '/system/policy-center/revisions/{id}',
    schema: 'PolicyCenterDTORevisionView',
    contractType: 'IWalnutAdminPolicyRevisionView',
  },
  {
    kind: 'response',
    method: 'post',
    path: '/system/policy-center/simulate',
    schema: 'PolicyCenterDTOSimulationResponse',
    contractType: 'IWalnutAdminPolicySimulationResponse',
  },
  {
    // 3 个 mutation 共用一个响应 DTO；实际形状由 admin 复合类型与 service 结果类型描述
    kind: 'response',
    method: 'patch',
    path: '/system/policy-center/app-settings',
    schema: 'PolicyCenterDTORevisionMutationResponse',
    adminLocalType: 'PolicyCenterRevisionMutationResponse',
  },
  {
    kind: 'response',
    method: 'patch',
    path: '/system/policy-center/modes',
    schema: 'PolicyCenterDTORevisionMutationResponse',
    adminLocalType: 'PolicyCenterRevisionMutationResponse',
  },
  {
    kind: 'response',
    method: 'post',
    path: '/system/policy-center/rollback',
    schema: 'PolicyCenterDTORevisionMutationResponse',
    adminLocalType: 'PolicyCenterRevisionMutationResponse',
  },
  // ── 2 条请求（contract 类型描述 body，opaque 登录 start / 口令强度检查）
  {
    kind: 'request',
    method: 'post',
    path: '/auth/opaque/login/start',
    schema: 'AuthOpaqueUnifiedStartLoginDTO',
    contractType: 'IWalnutAdminOpaqueLoginStartRequest',
  },
  {
    kind: 'request',
    method: 'post',
    path: '/auth/password/strength/check',
    schema: 'PasswordStrengthCheckRequestDTO',
    contractType: 'IWalnutAdminPasswordStrengthCheckRequest',
  },
]

function resolveMappingShape(
  mapping: IWireMapping,
  contractIndex: InterfaceIndex,
  adminIndex: InterfaceIndex,
): IResolvedShape {
  if (mapping.adminLocalType !== undefined) {
    return resolveInterface(mapping.adminLocalType, adminIndex)
  }
  if (mapping.contractType === undefined) {
    throw new Error(
      `${mapping.method.toUpperCase()} ${mapping.path} 映射未声明 contractType / adminLocalType`,
    )
  }
  return resolveInterface(mapping.contractType, contractIndex)
}

// ────────────────────────────────────────────────── response envelope + codes

const HTTP_200_JSON = 'application/json'

/**
 * 无 `{ code, msg, data }` 壳的 6 个 operation（有意例外，集合封闭）：
 * - 2 个 OAuth callback：200 无 JSON body；
 * - 2 个 SSE：200 是事件流，无 JSON schema；
 * - 2 个 CAP raw：cap.js 原始响应，不是 ResponseBase 壳。
 */
const ENVELOPE_EXEMPTIONS: Readonly<Record<string, string>> = {
  'GET /auth/oauth/gitee/callback': 'OAuth callback：200 无 JSON body',
  'GET /auth/oauth/github/callback': 'OAuth callback：200 无 JSON body',
  'GET /auth/oauth/gitee/sse/{fp}': 'SSE 事件流：200 无 application/json schema',
  'GET /auth/oauth/github/sse/{fp}': 'SSE 事件流：200 无 application/json schema',
  'POST /security/cap/challenge': 'CAP raw body：cap.js 原始响应（有意不走 ResponseBase 壳）',
  'POST /security/cap/redeem': 'CAP raw body：cap.js 原始响应（有意不走 ResponseBase 壳）',
}

function envelopeOf(operation: IOpenApiOperation): Record<string, IOpenApiSchema> | undefined {
  const schema = operation.responses?.['200']?.content?.[HTTP_200_JSON]?.schema
  return schema?.allOf?.[0]?.properties
}

function labelOf(method: HttpMethod, path: string): string {
  return `${method.toUpperCase()} ${path}`
}

// ─────────────────────────────────────────────────────────────────── tests

describe('contract wire parity：16 条已上收映射 ↔ OpenAPI schema', () => {
  const contractIndex = loadContractInterfaces()
  const adminIndex = loadSingleFileInterfaces(ADMIN_POLICY_CENTER_API_FILE)

  it('映射表自洽：14 响应 + 2 请求，无重复，每条只有一个类型真源', () => {
    expect(WIRE_MAPPINGS.filter((mapping) => mapping.kind === 'response')).toHaveLength(14)
    expect(WIRE_MAPPINGS.filter((mapping) => mapping.kind === 'request')).toHaveLength(2)
    expect(
      new Set(
        WIRE_MAPPINGS.map((mapping) => `${mapping.kind} ${labelOf(mapping.method, mapping.path)}`),
      ).size,
    ).toBe(16)

    for (const mapping of WIRE_MAPPINGS) {
      const hasContractType = mapping.contractType !== undefined
      const hasAdminLocalType = mapping.adminLocalType !== undefined
      expect(
        hasContractType !== hasAdminLocalType,
        `${labelOf(mapping.method, mapping.path)} 必须且只能声明 contractType / adminLocalType 之一`,
      ).toBe(true)
    }
  })

  it.each(WIRE_MAPPINGS)(
    '$kind · $method $path ↔ $schema：顶层 key / required 双向一致',
    (mapping) => {
      const label = labelOf(mapping.method, mapping.path)
      const operation = operationOf(mapping.path, mapping.method)
      const expectedRef = `#/components/schemas/${mapping.schema}`

      if (mapping.kind === 'response') {
        expect(
          dataRefOf(operation),
          `${label} 的 200 data 未指向 ${mapping.schema}（映射表与真实响应脱节）`,
        ).toBe(expectedRef)
      } else {
        expect(
          requestBodyRefOf(operation),
          `${label} 的 requestBody 未指向 ${mapping.schema}（映射表与真实请求体脱节）`,
        ).toBe(expectedRef)
      }

      const contract = resolveMappingShape(mapping, contractIndex, adminIndex)
      const schema = schemaShape(mapping.schema)

      expect(
        contract.keys.length,
        `${contract.file} 的 interface 顶层 key 解析为空（解析器假绿风险）`,
      ).toBeGreaterThan(0)
      expect(
        schema.keys.length,
        `${mapping.schema} 的 properties 为空（解析器假绿风险）`,
      ).toBeGreaterThan(0)
      expect(
        diff(schema.required, schema.keys),
        `${mapping.schema}.required 含 properties 之外的字段`,
      ).toEqual([])

      const parity = {
        missingInContract: diff(schema.keys, contract.keys),
        extraInContract: diff(contract.keys, schema.keys),
        requiredInSchemaMissingInContract: diff(schema.required, contract.required),
        requiredInContractMissingInSchema: diff(contract.required, schema.required),
      }

      expect(
        parity,
        [
          `${label} 的 contract 类型 ↔ ${mapping.schema} 漂移（contract 类型 ${mapping.contractType ?? mapping.adminLocalType}）`,
          `  contract keys: [${contract.keys.join(', ')}]`,
          `  openapi  keys: [${schema.keys.join(', ')}]`,
          `  contract required: [${contract.required.join(', ')}]`,
          `  openapi  required: [${schema.required.join(', ')}]`,
        ].join('\n'),
      ).toEqual({
        missingInContract: [],
        extraInContract: [],
        requiredInSchemaMissingInContract: [],
        requiredInContractMissingInSchema: [],
      })
    },
  )
})

describe('contract wire parity：G1 回归（PolicyCenter mutation 响应）', () => {
  it('openapi required 只含 revision；admin 复合类型与 service 结果类型的 key/required 相同', () => {
    const schema = schemaShape('PolicyCenterDTORevisionMutationResponse')
    expect(schema.keys).toEqual(['effective', 'mode', 'revision'])
    expect(schema.required).toEqual(['revision'])

    const admin = resolveInterface(
      'PolicyCenterRevisionMutationResponse',
      loadSingleFileInterfaces(ADMIN_POLICY_CENTER_API_FILE),
    )
    expect(admin.keys).toEqual(schema.keys)
    expect(admin.required).toEqual(schema.required)

    // 实际响应形状的服务侧声明：{ revision; effective?; mode? }
    const service = resolveInterface(
      'IPolicyCenterRevisionViewResult',
      loadSingleFileInterfaces(POLICY_CENTER_SERVICE_FILE),
    )
    expect(service.keys).toEqual(schema.keys)
    expect(service.required).toEqual(schema.required)
  })
})

describe('contract wire parity：G3 回归（PolicyCenter simulate 请求）', () => {
  it('admin 手写 PolicyCenterSimulateRequest 与 OpenAPI schema 的 key / required 一致（全部可选）', () => {
    const schema = schemaShape('PolicyCenterDTOSimulateRequest')
    const admin = resolveInterface(
      'PolicyCenterSimulateRequest',
      loadSingleFileInterfaces(ADMIN_POLICY_CENTER_API_FILE),
    )

    expect(
      schema.required,
      'PolicyCenterDTOSimulateRequest 应全字段可选（matrix 缺省 true）',
    ).toEqual([])
    expect(admin.required, 'admin PolicyCenterSimulateRequest 应全字段可选').toEqual([])
    expect(admin.keys).toEqual(schema.keys)
  })
})

describe('contract wire parity：全量 operation 的响应壳与 code 枚举', () => {
  it('豁免集合封闭：恰好是已知 6 个无 ResponseBase 壳的 operation', () => {
    const actual = operationEntries()
      .filter(({ operation }) => envelopeOf(operation) === undefined)
      .map(({ method, path }) => labelOf(method, path))
      .sort(compareStrings)

    expect(actual, `无壳 operation 集合变化：需逐条确认是否有意（见 ENVELOPE_EXEMPTIONS）`).toEqual(
      Object.keys(ENVELOPE_EXEMPTIONS).sort(compareStrings),
    )
  })

  it('非豁免 operation 的 200 JSON 壳恒为 { code, msg, data }', () => {
    const violations: string[] = []
    for (const { path, method, operation } of operationEntries()) {
      const label = labelOf(method, path)
      if (ENVELOPE_EXEMPTIONS[label] !== undefined) continue
      const envelope = envelopeOf(operation)
      if (envelope === undefined) {
        violations.push(`${label} 缺 200 application/json 的 ResponseBase 壳`)
        continue
      }
      const keys = Object.keys(envelope).sort(compareStrings)
      if (keys.join(',') !== 'code,data,msg') {
        violations.push(`${label} 壳字段为 [${keys.join(', ')}]，应为 [code, data, msg]`)
      }
    }
    expect(violations, violations.join('\n')).toEqual([])
  })

  it('带壳 operation 的 code 枚举 == contract WalnutAdminConstAppResponseCode 全值集', () => {
    const expectedCodes = Object.values(WalnutAdminConstAppResponseCode).sort((a, b) => a - b)
    expect(new Set(expectedCodes).size, 'contract 响应码值集存在重复').toBe(expectedCodes.length)

    const violations: string[] = []
    let checked = 0
    for (const { path, method, operation } of operationEntries()) {
      const label = labelOf(method, path)
      const envelope = envelopeOf(operation)
      if (envelope === undefined) continue
      checked += 1

      const code = envelope.code
      if (code === undefined || code.type !== 'number') {
        violations.push(`${label} 的 code 字段缺失或不是 number`)
        continue
      }
      const rawEnum = code.allOf?.[0]?.enum
      if (!Array.isArray(rawEnum)) {
        violations.push(`${label} 的 code 缺 enum`)
        continue
      }
      const actualCodes = rawEnum.map((value) => Number(value)).sort((a, b) => a - b)
      if (JSON.stringify(actualCodes) !== JSON.stringify(expectedCodes)) {
        const missing = diff(expectedCodes.map(String), actualCodes.map(String))
        const extra = diff(actualCodes.map(String), expectedCodes.map(String))
        violations.push(
          `${label} 的 code 枚举与 contract 不一致（missing=[${missing.join(', ')}] extra=[${extra.join(', ')}]）`,
        )
      }
    }

    const expectedChecked = operationEntries().length - Object.keys(ENVELOPE_EXEMPTIONS).length
    expect(violations, violations.join('\n')).toEqual([])
    expect(checked, '带壳 operation 数量 / 豁免口径不符').toBe(expectedChecked)
    expect(checked).toBeGreaterThan(0)
  })
})
