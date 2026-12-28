import type { DocInteractionsOptions } from '../doc-interactions.ts'
/**
 * doc-interactions 纯函数 / 插件 / 数据一致性测试（零测试框架依赖，Node 24 原生运行）：
 *   node --test apps/docs/.vitepress/plugins/__tests__/doc-interactions.test.ts
 * 覆盖：全量错误码 catalog & 流程映射、headers/terms 查询、ADR 实时映射与静态兜底、
 * 稳定内容范围、markdown-it 规则（错误码 / 头 / 术语 / ADR / 跳过规则）、所有数据链接存在性。
 */
/* eslint-disable test/no-import-node-test -- docs 包不装 vitest；纯函数测试用 Node 24 原生 `node --test` 运行 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ADR_INDEX_HREF, ADR_SLUGS, getAdrHref, normalizeAdrCode } from '../../data/adr-refs.ts'
import { ERROR_CODES, getErrorCode, isKnownErrorCode } from '../../data/error-codes.ts'
import { CODE_FLOW, ERROR_FLOWS, ERROR_GROUP_LABELS } from '../../data/flows.ts'
import { getHeader, HEADERS, isKnownHeader } from '../../data/headers.ts'
import { splitRichText } from '../../data/rich-text.ts'
import { getAutoTermAliases, getAutoTerms, getTerm, TERMS } from '../../data/terms.ts'
import {
  DOC_INTERACTIONS_PLUGIN_NAME,
  docInteractionsMarkdownPlugin,
  EXCLUDED_CONTENT_DIRS,
  isStableContentPath,
  loadAdrRefs,
  STABLE_CONTENT_DIRS,
} from '../doc-interactions.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DOCS_ROOT = path.resolve(HERE, '../../..')
const CONTENT_ROOT = path.join(DOCS_ROOT, 'src/zh-CN/content')
const ADR_DIR = path.join(CONTENT_ROOT, 'adr')

/** 把站内 `/content/...` href 映射回 src 文件；带 #anchor 时要求文档里有显式 `{#anchor}`。 */
function assertDocLink(href: string, context: string): void {
  const [rawPath = '', anchor] = href.split('#')
  assert.ok(rawPath.startsWith('/content/'), `${context}: not an internal content link: ${href}`)
  const rel = rawPath.slice('/content/'.length)
  const candidates: string[] = []
  if (rel === '' || rel.endsWith('/')) candidates.push(path.join(CONTENT_ROOT, rel, 'index.md'))
  else {
    candidates.push(path.join(CONTENT_ROOT, `${rel}.md`))
    candidates.push(path.join(CONTENT_ROOT, rel, 'index.md'))
  }
  const file = candidates.find((candidate) => existsSync(candidate))
  assert.ok(file, `${context}: missing page for ${href}`)
  if (anchor) {
    const source = readFileSync(file, 'utf8')
    assert.ok(
      source.includes(`{#${anchor}}`),
      `${context}: missing explicit anchor #${anchor} in ${file}`,
    )
  }
}

test('error catalog: 88 codes, unique, complete metadata', () => {
  assert.equal(ERROR_CODES.length, 88)
  const codes = ERROR_CODES.map((entry) => entry.code)
  assert.equal(new Set(codes).size, 88)
  assert.ok(codes.includes('20000'))
  assert.ok(codes.includes('40102'))
  assert.equal(codes.filter((code) => code !== '20000').length, 87)
  const evidence = new Set(['production', 'drill-only', 'reserved', 'deprecated'])
  for (const entry of ERROR_CODES) {
    assert.match(entry.code, /^\d{5}$/)
    assert.equal(entry.code, String(entry.value))
    assert.match(entry.name, /^[A-Z][A-Z0-9_]+$/)
    assert.ok(entry.label.length > 0, `${entry.code} label`)
    assert.ok(entry.message.length > 0, `${entry.code} message`)
    assert.ok(entry.userFacing.length > 0, `${entry.code} userFacing`)
    if (entry.code !== '20000')
      assert.ok(entry.userFacing.includes('Web+Desktop'), `${entry.code} userFacing`)
    assert.ok(evidence.has(entry.evidence), `${entry.code} evidence`)
    assert.ok(entry.flowId && entry.flowName && entry.flowHref, `${entry.code} flow`)
    assert.ok(ERROR_GROUP_LABELS[entry.group], `${entry.code} group label`)
    assert.equal(entry.groupLabel, ERROR_GROUP_LABELS[entry.group])
    assert.equal(typeof entry.locked, 'boolean')
  }
  assert.equal(getErrorCode('40102')?.name, 'UNAUTHORIZED_REFRESH_TOKEN_EXPIRED')
  assert.equal(getErrorCode(40102)?.label, '会话已结束')
  assert.equal(getErrorCode(' 40102 ')?.code, '40102')
  assert.equal(getErrorCode('20000')?.name, 'SUCCESS')
  assert.equal(getErrorCode('40129')?.evidence, 'reserved')
  assert.equal(getErrorCode('40666')?.locked, true)
  assert.equal(isKnownErrorCode('40102'), true)
  assert.equal(isKnownErrorCode('40136'), false)
  assert.equal(isKnownErrorCode('40137'), false)
})

test('error catalog: unknown / non-error five-digit tokens degrade', () => {
  for (const token of ['40130', '40058', '40059', '40091', '45011', '47821', '23505', '99999']) {
    assert.equal(getErrorCode(token), undefined, token)
  }
  for (const token of ['', '4010', '401020', 'MFA', '40102x']) {
    assert.equal(getErrorCode(token), undefined, token)
  }
  assert.equal(getErrorCode(null), undefined)
  assert.equal(getErrorCode(undefined), undefined)
})

test('error catalog: flow mapping covers all codes and all flow links exist', () => {
  const flowIds = new Set(Object.keys(ERROR_FLOWS))
  assert.deepEqual(new Set(Object.keys(CODE_FLOW)), new Set(ERROR_CODES.map((entry) => entry.code)))
  for (const entry of ERROR_CODES) {
    const flowId = CODE_FLOW[entry.code]
    assert.ok(flowId, `${entry.code} flow mapping`)
    const flow = ERROR_FLOWS[flowId]
    assert.ok(flow, `${entry.code} flow ${flowId}`)
    assert.equal(entry.flowId, flowId)
    assert.equal(entry.flowName, flow.name)
    assert.equal(entry.flowHref, flow.href)
  }
  for (const flow of Object.values(ERROR_FLOWS)) {
    assertDocLink(flow.href, `flow ${flow.id}`)
    for (const link of flow.links) assertDocLink(link.href, `flow ${flow.id} link`)
  }
  for (const flowId of flowIds) {
    assert.ok(
      ERROR_CODES.some((entry) => entry.flowId === flowId),
      `flow ${flowId} has no codes`,
    )
  }
  // 关键语义抽查（来自 error-codes.md）
  assert.equal(CODE_FLOW['40102'], 'session')
  assert.equal(CODE_FLOW['40119'], 'step-up')
  assert.equal(CODE_FLOW['40122'], 'admission')
  assert.equal(CODE_FLOW['40131'], 'wechat')
  assert.equal(CODE_FLOW['40050'], 'qr')
  assert.equal(CODE_FLOW['40060'], 'device-intent')
  assert.equal(CODE_FLOW['40607'], 'device')
})

test('headers: current X-* + common headers, case-insensitive lookup, links exist', () => {
  const names = HEADERS.map((entry) => entry.name)
  assert.equal(new Set(names).size, names.length)
  assert.ok(HEADERS.length >= 20)
  for (const required of [
    'X-Sign-Version',
    'X-Sign',
    'X-Sign-Ticket',
    'X-Nonce',
    'X-Timestamp',
    'X-Response-Sign',
    'X-Response-Sign-Version',
    'X-Cap-Token',
    'X-Device-Id',
    'X-Client-Type',
    'X-Refresh-Token',
    'X-Language',
    'X-Forwarded-For',
    'X-Real-IP',
    'X-Fingerprint',
    'X-IP',
    'X-Content-Type-Options',
    'X-Frame-Options',
    'Authorization',
    'Content-Type',
    'Cache-Control',
    'User-Agent',
    'Cookie',
    'Set-Cookie',
  ]) {
    assert.ok(isKnownHeader(required), `missing header ${required}`)
  }
  assert.equal(getHeader('x-sign-version')?.name, 'X-Sign-Version')
  assert.equal(getHeader('  authorization ')?.name, 'Authorization')
  assert.equal(getHeader('X-Sign-Mode'), undefined)
  assert.equal(getHeader('X-Unknown'), undefined)
  for (const entry of HEADERS) {
    assert.ok(entry.summary.length > 0, `${entry.name} summary`)
    assert.ok(['request', 'response', 'both'].includes(entry.direction), `${entry.name} direction`)
    for (const link of entry.links) assertDocLink(link.href, `header ${entry.name}`)
  }
})

test('terms: required vocabulary, auto list, unique aliases, links exist', () => {
  const ids = TERMS.map((entry) => entry.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const required of [
    'aes-key',
    'session-key',
    'sk1',
    'pk1',
    'cap',
    'opaque',
    'mfa',
    'totp',
    'webauthn',
    'device-identity',
    'replay',
    'pop',
    'nonce',
    'canonical',
    'hkdf',
    'kresp',
    'resp-v3',
    'v3-pre',
    'device-rsa',
    'step-up',
    'mfa-pending',
  ]) {
    assert.ok(getTerm(required), `missing term ${required}`)
  }
  const auto = getAutoTerms()
  assert.ok(auto.length >= 20, `auto terms ${auto.length}`)
  assert.ok(auto.some((entry) => entry.id === 'aes-key' && entry.aliases.includes('AES key')))
  assert.ok(
    auto.some((entry) => entry.id === 'session-key' && entry.aliases.includes('sessionKey')),
  )
  assert.ok(
    auto.some((entry) => entry.id === 'device-identity' && entry.aliases.includes('设备身份')),
  )
  assert.equal(getTerm('ticket')?.auto, false)
  assert.equal(getTerm('nope'), undefined)
  const aliases = getAutoTermAliases().map((row) => row.alias)
  assert.equal(new Set(aliases).size, aliases.length, 'duplicate auto aliases')
  const lengths = aliases.map((alias) => alias.length)
  assert.deepEqual(
    lengths,
    [...lengths].sort((a, b) => b - a),
    'aliases must be longest-first',
  )
  for (const entry of TERMS) {
    assert.ok(entry.summary.length > 10, `${entry.id} summary`)
    for (const link of entry.links) assertDocLink(link.href, `term ${entry.id}`)
  }
})

test('ADR map is read live from numbered files only (no zod-evaluation / index)', () => {
  const map = loadAdrRefs()
  const disk = readdirSync(ADR_DIR)
    .filter((name) => /^\d{4}-.+\.md$/.test(name))
    .map((name) => name.slice(0, 4))
    .sort()
  assert.deepEqual([...map.keys()].sort(), disk)
  assert.ok(map.size >= 57)
  assert.equal(map.has('0001'), true)
  assert.equal(map.has('0057'), true)
  assert.equal(map.has('0000'), false)
  for (const info of map.values()) {
    assert.match(info.code, /^\d{4}$/)
    assert.match(info.href, /^\/content\/adr\/\d{4}-[a-z0-9-]+$/)
    assert.ok(info.title.length > 0, `${info.code} title`)
    const file = path.join(ADR_DIR, `${info.slug}.md`)
    assert.ok(existsSync(file), `${info.code} -> ${file}`)
    const href = info.href
    assert.ok(href)
    assertDocLink(href, `ADR ${info.code}`)
  }
  assert.equal(map.get('0055')?.href, '/content/adr/0055-session-p256-v3-request-signing')
  assert.equal(ADR_INDEX_HREF, '/content/adr/')
})

test('static ADR fallback matches disk map (href uses same slugs)', () => {
  const map = loadAdrRefs()
  assert.deepEqual(Object.keys(ADR_SLUGS).sort(), [...map.keys()].sort())
  for (const [code, info] of map) {
    assert.equal(getAdrHref(code), info.href, code)
    assert.equal(ADR_SLUGS[code], info.slug, code)
    assert.equal(getAdrHref(Number(code)), info.href, code)
  }
  assert.equal(normalizeAdrCode('ADR-0055'), '0055')
  assert.equal(normalizeAdrCode(55), '0055')
  assert.equal(normalizeAdrCode('0055'), '0055')
  assert.equal(normalizeAdrCode('55x'), undefined)
  assert.equal(getAdrHref('9999'), undefined)
})

test('stable content scope: 9 stable dirs auto-wrapped, 6 frozen/process dirs excluded', () => {
  assert.deepEqual(
    [...STABLE_CONTENT_DIRS],
    [
      'backend',
      'frontend',
      'shared',
      'flows',
      'errors',
      'testing',
      'monorepo',
      'dependencies',
      'start',
    ],
  )
  assert.deepEqual(
    [...EXCLUDED_CONTENT_DIRS],
    ['archive', 'plans', 'reports', 'industry-research', 'roadmap', 'adr'],
  )
  for (const dir of STABLE_CONTENT_DIRS)
    assert.equal(isStableContentPath(`content/${dir}/x.md`), true, dir)
  for (const dir of EXCLUDED_CONTENT_DIRS)
    assert.equal(isStableContentPath(`content/${dir}/x.md`), false, dir)
  assert.equal(isStableContentPath('record/2026-12-22.md'), false)
  assert.equal(isStableContentPath('zh-CN/content/shared/sign.md'), false)
  assert.equal(isStableContentPath('content/shared/sign.md'), true)
  assert.equal(isStableContentPath('content\\backend\\x.md'), true)
  assert.equal(isStableContentPath('content/errors/matrix.md'), true)
})

// ---------- plugin harness（不依赖 markdown-it：直接驱动 core rule 的 token 转换） ----------

class FakeToken {
  type: string
  content = ''
  children: FakeToken[] | null = null
  constructor(type: string) {
    this.type = type
  }
}

interface FakeState {
  tokens: FakeToken[]
  env: Record<string, unknown>
  Token: typeof FakeToken
}

type Plugin = typeof docInteractionsMarkdownPlugin
type MdArg = Parameters<Plugin>[0]

function token(type: string, content = ''): FakeToken {
  const result = new FakeToken(type)
  result.content = content
  return result
}

function inline(children: FakeToken[]): FakeToken {
  const result = new FakeToken('inline')
  result.children = children
  return result
}

function runPlugin(
  tokens: FakeToken[],
  relativePath: string,
  options: Pick<DocInteractionsOptions, 'disabled'> = {},
): FakeToken[] {
  let rule: ((state: FakeState) => void) | undefined
  let ruleName = ''
  const md = {
    core: {
      ruler: {
        push: (name: string, fn: (state: FakeState) => void) => {
          ruleName = name
          rule = fn
        },
      },
    },
  }
  docInteractionsMarkdownPlugin(md as unknown as MdArg, { adrRefs: loadAdrRefs(), ...options })
  assert.equal(ruleName, DOC_INTERACTIONS_PLUGIN_NAME)
  assert.ok(rule)
  rule({ tokens, env: { relativePath }, Token: FakeToken })
  return tokens
}

/** 把 inline children 逐 token 原样拼接：html_inline 是生成的组件标签，text 是原文。 */
function flatten(children: FakeToken[]): string {
  return children.map((child) => child.content).join('')
}

function renderText(content: string, relativePath = 'content/shared/sign.md'): string {
  const tokens = runPlugin([inline([token('text', content)])], relativePath)
  return flatten(tokens[0]?.children ?? [])
}

function renderCode(content: string, relativePath = 'content/shared/sign.md'): string {
  const tokens = runPlugin([inline([token('code_inline', content)])], relativePath)
  return flatten(tokens[0]?.children ?? [])
}

test('plugin: stable text wraps known error codes / headers / terms, skips non-codes', () => {
  const out = renderText('错误码 40102、40130、47821 与 MFA、CAP、nonce_replay、X-Sign-Version 头')
  assert.ok(out.includes('<WErrorCode code="40102" />'))
  assert.ok(!out.includes('40130</'))
  assert.ok(!out.includes('47821</'))
  assert.ok(out.includes('40130') && out.includes('47821'))
  assert.ok(out.includes('<WTerm term="mfa" label="MFA" />'))
  assert.ok(out.includes('<WTerm term="cap" label="CAP" />'))
  assert.ok(out.includes('nonce_replay'))
  assert.ok(!out.includes('term="nonce"'))
  assert.ok(out.includes('<WHeader name="X-Sign-Version" label="X-Sign-Version" />'))
  assert.ok(renderText('20000 成功').includes('<WErrorCode code="20000" />'))
})

test('plugin: liveness/URL boundaries + sk1- prefix + Chinese term', () => {
  const url = renderText('见 https://example.com/40102/MFA 与 40102')
  assert.ok(url.startsWith('见 https://example.com/40102/MFA 与 '))
  assert.ok(url.endsWith('<WErrorCode code="40102" />'))
  assert.ok(!url.includes('<WTerm term="mfa"'))
  const prefix = renderText('v3.<sk1-kid>.<sig> 与 v3.<pk1-kid>.<sig>，设备身份与 设备 RSA')
  assert.ok(prefix.includes('<WTerm term="sk1" label="sk1-" />'))
  assert.ok(prefix.includes('<WTerm term="pk1" label="pk1-" />'))
  assert.ok(prefix.includes('<WTerm term="device-identity" label="设备身份" />'))
  assert.ok(prefix.includes('<WTerm term="device-rsa" label="设备 RSA" />'))
  assert.ok(!prefix.includes('term="replay"'))
})

test('plugin: whole inline code becomes component; mixed code rebuilds <code class="w-pop-code">', () => {
  assert.equal(renderCode('40102'), '<WErrorCode code="40102" />')
  assert.equal(
    renderCode('X-Sign-Version'),
    '<WHeader name="X-Sign-Version" label="X-Sign-Version" />',
  )
  assert.equal(
    renderCode('x-client-type'),
    '<WHeader name="X-Client-Type" label="x-client-type" />',
  )
  assert.equal(renderCode('MFA'), '<WTerm term="mfa" label="MFA" code="1" />')
  assert.equal(
    renderCode('X-Sign-Version: 3'),
    '<code class="w-pop-code"><WHeader name="X-Sign-Version" label="X-Sign-Version" />: 3</code>',
  )
  assert.equal(
    renderCode('v3.<sk1-kid>.<sig>'),
    '<code class="w-pop-code">v3.&lt;<WTerm term="sk1" label="sk1-" code="1" />kid&gt;.&lt;sig&gt;</code>',
  )
  assert.equal(renderCode('nonce_replay'), 'nonce_replay')
  assert.equal(renderCode('40130'), '40130')
  const mixed = renderCode('X-Sign-Version: 3 且 MFA 与 40102 与 40130')
  assert.ok(mixed.includes('<WHeader name="X-Sign-Version"'))
  assert.ok(mixed.includes('<WTerm term="mfa" label="MFA" code="1" />'))
  assert.ok(mixed.includes('<WErrorCode code="40102" />'))
  assert.ok(mixed.includes('40130'))
  assert.ok(mixed.includes('w-pop-code'))
})

test('plugin: ADR refs on archive/all-site: parallel / range / mixed forms', () => {
  const archive = 'content/archive/2026-09-21-architecture-review.md'
  const out = renderText(
    'ADR 0043 / 0044、ADR 0054–0057、ADR-0012、ADR 0040/0042/0043–0046、ADR 1–2 人日、ADR 9999。',
    archive,
  )
  assert.equal(countOf(out, '<WAdrRef'), 2 + 2 + 1 + 4)
  assert.ok(out.includes('code="0043"'))
  assert.ok(out.includes('code="0044"'))
  assert.ok(out.includes('label="ADR 0054"'))
  assert.ok(out.includes('code="0057"'))
  assert.ok(!out.includes('code="0055"'))
  assert.ok(!out.includes('code="0056"'))
  assert.ok(out.includes('label="ADR-0012"'))
  assert.ok(out.includes('code="0040"') && out.includes('code="0042"'))
  assert.ok(out.includes('code="0046"'))
  assert.ok(out.includes('ADR 1–2 人日'))
  assert.ok(out.includes('ADR 9999'))
  assert.ok(out.includes('href="/content/adr/0054-'))
  assert.ok(out.includes('status="Superseded'))
  const broken = renderText('ADR 0043 / 0099 与 ADR 0054–0099 与 ADR 0001–0017', archive)
  assert.ok(broken.includes('0099'))
  assert.ok(broken.includes('code="0054"') && !broken.includes('code="0099"'))
  assert.ok(broken.includes('code="0001"') && broken.includes('code="0017"'))
  assert.equal(countOf(broken, '<WAdrRef'), 1 + 1 + 2)
})

test('plugin: non-stable content gets ADR refs only (no code / header / term wrapping)', () => {
  const out = renderText('40102 MFA X-Sign-Version 与 ADR 0055', 'content/archive/old.md')
  assert.ok(out.includes('40102 MFA X-Sign-Version'))
  assert.ok(!out.includes('<WErrorCode'))
  assert.ok(!out.includes('<WTerm'))
  assert.ok(!out.includes('<WHeader'))
  assert.ok(out.includes('<WAdrRef code="0055"'))
  const record = renderText('40102 MFA 与 ADR 0055', 'record/2026-12-22.md')
  assert.ok(record.includes('40102 MFA'))
  assert.ok(record.includes('<WAdrRef code="0055"'))
})

test('plugin: skips headings / links / code inside links / raw HTML; missing targets stay plain', () => {
  const heading = runPlugin(
    [
      token('heading_open'),
      inline([token('text', '40102 与 MFA 与 ADR 0055')]),
      token('heading_close'),
    ],
    'content/shared/sign.md',
  )
  assert.equal(flatten(heading[1]?.children ?? []), '40102 与 MFA 与 ADR 0055')
  const linked = runPlugin(
    [
      inline([
        token('link_open'),
        token('text', 'ADR 0055 与 MFA 40102'),
        token('code_inline', 'CAP'),
        token('link_close'),
      ]),
    ],
    'content/shared/sign.md',
  )
  assert.equal(flatten(linked[0]?.children ?? []), 'ADR 0055 与 MFA 40102CAP')
  const rawTokens = runPlugin(
    [
      inline([
        token('html_inline', '<span>'),
        token('text', '40102 MFA ADR 0055'),
        token('html_inline', '</span>'),
        token('text', ' 之后 40102'),
      ]),
    ],
    'content/shared/sign.md',
  )
  const raw = flatten(rawTokens[0]?.children ?? [])
  assert.ok(raw.startsWith('<span>40102 MFA ADR 0055</span>'))
  assert.ok(raw.endsWith('<WErrorCode code="40102" />'))
  const afterVoid = runPlugin(
    [inline([token('html_inline', '<br>'), token('text', 'MFA')])],
    'content/shared/sign.md',
  )
  assert.ok(flatten(afterVoid[0]?.children ?? []).includes('<WTerm term="mfa" label="MFA" />'))
  const missing = renderText('ADR 9999 与 ADR 0055')
  assert.equal(countOf(missing, '<WAdrRef'), 1)
  assert.ok(missing.includes('ADR 9999'))
  const image = runPlugin([inline([token('image', 'MFA 40102')])], 'content/shared/sign.md')
  assert.equal(flatten(image[0]?.children ?? []), 'MFA 40102')
})

test('plugin: ADR refs inside inline code are linked too (single span only)', () => {
  const out = renderCode('见 ADR 0055', 'content/shared/sign.md')
  assert.ok(out.includes('<WAdrRef code="0055"'))
  assert.ok(out.includes('w-pop-code'))
  assert.equal(renderCode('ADR 0055', 'content/shared/sign.md').startsWith('<WAdrRef'), true)
})

test('plugin: per-section opt-out marker (off/on) and plugin-level disabled', () => {
  const tokens = runPlugin(
    [
      token('html_block', '<!-- doc-interactions: off -->'),
      inline([token('text', '40102 MFA ADR 0055')]),
      token('html_block', '<!-- doc-interactions: on -->'),
      inline([token('text', '40102 MFA ADR 0055')]),
    ],
    'content/shared/sign.md',
  )
  assert.equal(flatten(tokens[1]?.children ?? []), '40102 MFA ADR 0055')
  const on = flatten(tokens[3]?.children ?? [])
  assert.ok(on.includes('<WErrorCode code="40102" />'))
  assert.ok(on.includes('<WTerm term="mfa" label="MFA" />'))
  assert.ok(on.includes('<WAdrRef code="0055"'))
  const disabled = runPlugin(
    [inline([token('text', '40102 MFA ADR 0055')])],
    'content/shared/sign.md',
    { disabled: true },
  )
  assert.equal(flatten(disabled[0]?.children ?? []), '40102 MFA ADR 0055')
})

test('rich text: splits backtick inline code without HTML injection', () => {
  assert.deepEqual(splitRichText('a `b` c'), [
    { text: 'a ', code: false },
    { text: 'b', code: true },
    { text: ' c', code: false },
  ])
  assert.deepEqual(splitRichText('plain'), [{ text: 'plain', code: false }])
  assert.deepEqual(splitRichText('`x`'), [{ text: 'x', code: true }])
  assert.deepEqual(splitRichText('`<b>`'), [{ text: '<b>', code: true }])
  assert.deepEqual(splitRichText('a ` b'), [{ text: 'a ` b', code: false }])
})

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}
