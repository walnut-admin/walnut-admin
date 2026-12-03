import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectFindings,
  declaredDependencies,
  directionRuleOf,
  layerCoverageFindings,
  listScannedFiles,
  listSubpackages,
  manifestNaiveUiField,
  motionManifestFinding,
  motionRuleOf,
  optionalPeerManifestFindings,
  packageRootOf,
  pluginManifestFinding,
  readPluginManifest,
  ruleOf,
  scanAdminDeepPaths,
  scanSource,
  subpackageOf,
} from '../check-ui-layers.ts'

/** 临时仓库根（只造需要的目录 / 文件；用例结束统一清掉） */
const tempRoots: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'walnut-ui-layers-'))
  tempRoots.push(root)
  return root
}
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const UI_GROUP = 'packages/platform-web/ui'
const KNOWN_LAYERS = ['base', 'composite', 'motion', 'plugin'] as const

/** 造一个「层目录 + package.json」；返回仓库相对路径 */
function writeLayerPackage(root: string, layer: string): string {
  const dir = path.join(root, UI_GROUP, layer)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), '{}')
  return `${UI_GROUP}/${layer}/package.json`
}

describe('ruleOf —— 说明符到规则的映射', () => {
  it('识别四类违规', () => {
    expect(ruleOf('@/store/user')).toBe('alias-import')
    expect(ruleOf('vue-i18n')).toBe('i18n-engine')
    expect(ruleOf('vue-i18n/dist/vue-i18n.esm-bundler.js')).toBe('i18n-engine')
    expect(ruleOf('@walnut/ui/src/components/Switch/index')).toBe('deep-ui-path')
  })

  it('五个源码直消费的 UI 包都有深路径规则', () => {
    for (const specifier of [
      '@walnut/ui/src/components/Switch/index',
      '@walnut/ui-composite/src/components/Radio/index',
      '@walnut/ui-motion/src/components/Transition/index',
      '@walnut/ui-plugin/src/plugins/Password/index',
      '@walnut/hoc/src/valueCodec/index',
    ])
      expect(ruleOf(specifier), specifier).toBe('deep-ui-path')
    expect(ruleOf('@walnut/ui-composite/src')).toBe('deep-ui-path')
    expect(ruleOf('@walnut/hoc/src')).toBe('deep-ui-path')
  })

  it('放行包内相对 import、公开子路径与平台包', () => {
    for (const specifier of [
      './index.vue',
      '../types',
      'vue',
      'naive-ui',
      '@walnut/ui/components/Switch/index',
      '@walnut/hoc/valueCodec',
      '@walnut/client',
    ])
      expect(ruleOf(specifier), specifier).toBeNull()
  })

  it('naive-ui 的 es / lib 私有路径都报，根入口与普通子路径不报', () => {
    for (const specifier of [
      'naive-ui/es/dropdown/src/interface',
      'naive-ui/lib/data-table/src/interface',
      'naive-ui/es/_mixins',
    ])
      expect(ruleOf(specifier), specifier).toBe('naive-private-path')
    expect(ruleOf('naive-ui')).toBeNull()
    expect(ruleOf('naive-ui/dist/index.css')).toBeNull()
    expect(ruleOf('naive-ui/esm/index')).toBeNull()
  })
})

describe('motionRuleOf —— motion 层 peer 只有 vue', () => {
  it('motion 的 naive-ui 直连与子路径都报', () => {
    expect(motionRuleOf('motion', 'naive-ui')).toBe('motion-naive-ui')
    expect(motionRuleOf('motion', 'naive-ui/es/select/src/interface')).toBe('motion-naive-ui')
  })

  it('只有 motion 受限：composite / base 的 naive-ui 合法', () => {
    expect(motionRuleOf('composite', 'naive-ui')).toBeNull()
    expect(motionRuleOf('base', 'naive-ui')).toBeNull()
    expect(motionRuleOf(null, 'naive-ui')).toBeNull()
  })

  it('motion 的 vue / 轻三方放行', () => {
    for (const specifier of ['vue', '@vueuse/core', 'easy-fns-ts', 'lodash-es'])
      expect(motionRuleOf('motion', specifier), specifier).toBeNull()
  })
})

describe('manifestNaiveUiField —— motion package.json 声明面', () => {
  it('三类依赖字段任一命中都返回字段名', () => {
    expect(manifestNaiveUiField({ dependencies: { 'naive-ui': 'catalog:' } })).toBe('dependencies')
    expect(manifestNaiveUiField({ devDependencies: { 'naive-ui': 'catalog:' } })).toBe(
      'devDependencies',
    )
    expect(manifestNaiveUiField({ peerDependencies: { 'naive-ui': 'catalog:' } })).toBe(
      'peerDependencies',
    )
  })

  it('只声明 vue 时干净', () => {
    expect(manifestNaiveUiField({ peerDependencies: { vue: 'catalog:' } })).toBeNull()
    expect(manifestNaiveUiField({})).toBeNull()
  })
})

describe('scanSource —— 单文件扫描', () => {
  it('@/ 别名 import 报文件 + 行号', () => {
    const text = "import { useAppStore } from '@/store'\nexport const x = 1\n"
    expect(scanSource('src/a.ts', text)).toEqual([
      {
        file: 'src/a.ts',
        line: 1,
        rule: 'alias-import',
        snippet: "import { useAppStore } from '@/store'",
      },
    ])
  })

  it('vue-i18n 的静态 / 动态 import 都报', () => {
    const text = [
      "import { useI18n } from 'vue-i18n'",
      "const lazy = await import('vue-i18n/dist/vue-i18n.esm-bundler.js')",
    ].join('\n')
    const rules = scanSource('src/b.ts', text).map((finding) => finding.rule)
    expect(rules).toEqual(['i18n-engine', 'i18n-engine'])
  })

  it('@walnut/ui/src 深路径报，公开子路径不报', () => {
    const text = [
      "import deep from '@walnut/ui/src/components/Switch/index'",
      "import ok from '@walnut/ui/components/Switch/index'",
    ].join('\n')
    expect(scanSource('src/c.ts', text).map((finding) => finding.rule)).toEqual(['deep-ui-path'])
  })

  it('naive-ui 私有路径报文件 + 行号，根入口 import 不报', () => {
    const file = 'apps/admin/types/window.d.ts'
    const text = [
      "import type { DialogApi } from 'naive-ui'",
      "import type { DialogApiInjection } from 'naive-ui/lib/dialog/src/DialogProvider'",
    ].join('\n')
    expect(scanSource(file, text)).toEqual([
      {
        file,
        line: 2,
        rule: 'naive-private-path',
        snippet: "import type { DialogApiInjection } from 'naive-ui/lib/dialog/src/DialogProvider'",
      },
    ])
  })

  it('注释里提到 @/ 与 vue-i18n 不算违规（本文件自己的注释就写着它们）', () => {
    const text = [
      "// 禁止 from '@/store' 与 vue-i18n",
      "/* import x from 'vue-i18n' */",
      "import vue from 'vue'",
    ].join('\n')
    expect(scanSource('src/d.ts', text)).toEqual([])
  })

  it('字符串正文里的 from / import 不算违规（数据不是代码）', () => {
    const text = [
      'const msg = "do not import from \'@/store\'"',
      'const msg2 = \'never write from "vue-i18n"\'',
      'const msg3 = "import(\'@/api/user\')"',
      "import vue from 'vue'",
    ].join('\n')
    expect(scanSource('src/x.ts', text)).toEqual([])
  })

  it('模板字符串正文里的 from / import 不算违规', () => {
    const text = [
      "const doc = `do not write from 'vue-i18n' or from '@/store'`",
      "const doc2 = `import('@/api/user') is forbidden`",
      "import vue from 'vue'",
    ].join('\n')
    expect(scanSource('src/y.ts', text)).toEqual([])
  })

  it('正则字面量里的引号不会把后续注释变成代码（假红回归）', () => {
    const text = [
      'const re = /[\'"]/',
      "// from '@/store' 与 from 'vue-i18n' 都不允许",
      "import vue from 'vue'",
    ].join('\n')
    expect(scanSource('src/z.ts', text)).toEqual([])
  })

  it('.vue：模板 $t( 报警，行号对应原文件；$tabs 与注释里的 $t 不报', () => {
    const text = [
      '<script setup lang="ts">',
      "import { ref } from 'vue'",
      'const x = ref(0)',
      '</script>',
      '',
      '<template>',
      "  <span>{{ $t('name') }}</span>",
      '  <span v-bind:title="x">{{ $tabs }}</span>',
      "  <!-- {{ $t('old') }} -->",
      '</template>',
    ].join('\n')
    expect(scanSource('src/e.vue', text)).toEqual([
      {
        file: 'src/e.vue',
        line: 7,
        rule: 'template-dollar-t',
        snippet: "<span>{{ $t('name') }}</span>",
      },
    ])
  })

  it('.vue：script 里的 $t( 不算模板违规（脚本面的类型错误由 vue-tsc 管）', () => {
    const text = [
      '<script setup lang="ts">',
      "const label = $t('name')",
      '</script>',
      '<template><span>{{ label }}</span></template>',
    ].join('\n')
    expect(scanSource('src/f.vue', text)).toEqual([])
  })

  it('.vue 的 import 只扫 script 块（模板里的引号不干扰）', () => {
    const text = [
      '<template>',
      "  <a :href='x'>link</a>",
      '</template>',
      '<script setup lang="ts">',
      "import api from '@/api/user'",
      '</script>',
    ].join('\n')
    expect(scanSource('src/g.vue', text).map((finding) => finding.rule)).toEqual(['alias-import'])
  })

  it('.vue：属性值 / 注释里的 <script> 不会破坏块识别（$t 不漏报、script 不误判）', () => {
    const text = [
      '<template>',
      '  <div title="<script>">',
      "    <span>{{ $t('name') }}</span>",
      '  </div>',
      '  <!-- <script> 写在注释里也不影响 -->',
      '</template>',
      '<script setup lang="ts">',
      "import { ref } from 'vue'",
      'const x = ref(0)',
      '</script>',
    ].join('\n')
    expect(scanSource('src/h.vue', text)).toEqual([
      {
        file: 'src/h.vue',
        line: 3,
        rule: 'template-dollar-t',
        snippet: "<span>{{ $t('name') }}</span>",
      },
    ])
  })

  it('.vue：非调用的 :formatter="$t" / v-bind 与 @ 绑定都报', () => {
    const text = [
      '<template>',
      '  <Table :formatter="$t" />',
      '  <Button @click="$t" />',
      '  <Input v-bind:placeholder="$t" />',
      '  <span>{{ $tabs }}</span>',
      '</template>',
      '<script setup lang="ts">',
      "import Table from './Table/index.vue'",
      '</script>',
    ].join('\n')
    const findings = scanSource('src/i.vue', text)
    expect(findings.map((finding) => [finding.line, finding.rule])).toEqual([
      [2, 'template-dollar-t'],
      [3, 'template-dollar-t'],
      [4, 'template-dollar-t'],
    ])
  })

  it('.tsx：$t( / this.$t / JSX {$t} 都报，字符串与注释不报', () => {
    const text = [
      "import { defineComponent } from 'vue'",
      "const a = $t('name')",
      'const b = this.$t',
      'const c = <Table formatter={$t} />',
      'const d = "do not use $t(\'name\')"',
      "// const old = $t('name')",
    ].join('\n')
    expect(scanSource('src/j.tsx', text).map((finding) => finding.line)).toEqual([2, 3, 4])
  })
})

describe('directionRuleOf —— §5.3 依赖方向矩阵', () => {
  it('composite 允许 base / motion / hoc，禁止 plugin', () => {
    for (const specifier of [
      '@walnut/ui/components/Button/index',
      '@walnut/ui-motion/components/Transition/index',
      '@walnut/hoc/valueCodec',
    ])
      expect(directionRuleOf('composite', specifier), specifier).toBeNull()

    expect(directionRuleOf('composite', '@walnut/ui-plugin/plugins/Password/index')).toBe(
      'layer-direction',
    )
  })

  it('base 禁止 composite / motion / plugin / hoc', () => {
    for (const specifier of [
      '@walnut/ui-composite/components/Radio/index',
      '@walnut/ui-motion/components/Transition/index',
      '@walnut/ui-plugin/plugins/Password/index',
      '@walnut/hoc/valueCodec',
    ])
      expect(directionRuleOf('base', specifier), specifier).toBe('layer-direction')
  })

  it('motion 禁止 base / composite / plugin / hoc', () => {
    for (const specifier of [
      '@walnut/ui/components/Button/index',
      '@walnut/ui-composite/components/Radio/index',
      '@walnut/ui-plugin/plugins/Password/index',
      '@walnut/hoc/valueCodec',
    ])
      expect(directionRuleOf('motion', specifier), specifier).toBe('layer-direction')
  })

  it('plugin 允许 base / composite / motion / hoc', () => {
    for (const specifier of [
      '@walnut/ui/components/Button/index',
      '@walnut/ui-composite/components/Radio/index',
      '@walnut/ui-motion/components/Transition/index',
      '@walnut/hoc/valueCodec',
    ])
      expect(directionRuleOf('plugin', specifier), specifier).toBeNull()
  })

  it('自身包、非矩阵节点与未知子包不报', () => {
    expect(directionRuleOf('base', '@walnut/ui/components/Button/index')).toBeNull()
    expect(directionRuleOf('composite', '@walnut/ui-composite/components/Radio/index')).toBeNull()
    expect(directionRuleOf('composite', '@walnut/client/hooks/core/useProps')).toBeNull()
    expect(directionRuleOf('base', 'naive-ui')).toBeNull()
    expect(directionRuleOf('unknown', '@walnut/ui-composite/components/Radio/index')).toBeNull()
  })
})

describe('scanSource —— 跨层方向按文件所属子包判定', () => {
  it('base 文件 import composite 报 layer-direction，行号对应原文件', () => {
    const file = 'packages/platform-web/ui/base/src/components/Button/index.ts'
    const text = [
      "import { computed } from 'vue'",
      "import Radio from '@walnut/ui-composite/components/Radio/index'",
    ].join('\n')
    expect(scanSource(file, text)).toEqual([
      {
        file,
        line: 2,
        rule: 'layer-direction',
        snippet: "import Radio from '@walnut/ui-composite/components/Radio/index'",
      },
    ])
  })

  it('motion 文件 import naive-ui 报 motion-naive-ui，composite 文件不报', () => {
    const motionFile = 'packages/platform-web/ui/motion/src/components/Transition/index.vue'
    const text = [
      '<script setup lang="ts">',
      "import { NButton } from 'naive-ui'",
      '</script>',
    ].join('\n')
    expect(scanSource(motionFile, text).map((finding) => finding.rule)).toEqual(['motion-naive-ui'])

    const compositeFile = 'packages/platform-web/ui/composite/src/components/Scrollbar/index.vue'
    expect(scanSource(compositeFile, text)).toEqual([])
  })

  it('composite 文件 import base / hoc 合法', () => {
    const file = 'packages/platform-web/ui/composite/src/components/Select/index.ts'
    const text = [
      "import Button from '@walnut/ui/components/Button/index'",
      "import { decodeTypedValue } from '@walnut/hoc/valueCodec'",
    ].join('\n')
    expect(scanSource(file, text)).toEqual([])
  })

  it('subpackageOf 从仓库相对路径取子包目录名', () => {
    expect(subpackageOf('packages/platform-web/ui/composite/src/x.ts')).toBe('composite')
    expect(subpackageOf('packages/platform-web/ui/base/src/x.vue')).toBe('base')
    expect(subpackageOf('packages/platform-web/ui/plugin/src/x.ts')).toBe('plugin')
    expect(subpackageOf('src/x.ts')).toBeNull()
  })
})

describe('plugin 声明面 —— 裸 import 必须在 manifest 落地', () => {
  const manifest = {
    dependencies: { '@walnut/contract': 'workspace:*', '@vueuse/core': 'catalog:' },
    devDependencies: { 'naive-ui': 'catalog:' },
    peerDependencies: { '@zxcvbn-ts/core': 'catalog:', vue: 'catalog:' },
  }

  it('packageRootOf：归一化 scoped / 普通包，跳过相对与虚拟说明符', () => {
    expect(packageRootOf('@walnut/ui-composite/components/Radio/index')).toBe(
      '@walnut/ui-composite',
    )
    expect(packageRootOf('libphonenumber-js/examples.mobile.json')).toBe('libphonenumber-js')
    expect(packageRootOf('vue')).toBe('vue')
    for (const specifier of [
      './x',
      '../y',
      '@/store',
      '#internal',
      'node:fs',
      'fs',
      'virtual:icon',
    ])
      expect(packageRootOf(specifier), specifier).toBeNull()
  })

  it('declaredDependencies 取三个字段的并集', () => {
    expect([...declaredDependencies(manifest)].sort()).toEqual([
      '@vueuse/core',
      '@walnut/contract',
      '@zxcvbn-ts/core',
      'naive-ui',
      'vue',
    ])
  })

  it('plugin 文件 import 未声明的包报 undeclared-dependency', () => {
    const file = 'packages/platform-web/ui/plugin/src/components/Password/index.vue'
    const text = [
      '<script setup lang="ts">',
      "import { LOGIN_MAX_LENGTH } from '@walnut/contract'",
      "import { ZxcvbnFactory } from '@zxcvbn-ts/core'",
      "import { computed } from 'vue'",
      "import { uniq } from 'lodash-es'",
      '</script>',
    ].join('\n')
    expect(scanSource(file, text, manifest)).toEqual([
      {
        file,
        line: 5,
        rule: 'undeclared-dependency',
        snippet: "import { uniq } from 'lodash-es'",
      },
    ])
  })

  it('未声明检查只对 plugin 生效，且 @/ 与 vue-i18n 仍报更具体的规则', () => {
    const compositeFile = 'packages/platform-web/ui/composite/src/components/Select/index.ts'
    expect(scanSource(compositeFile, "import x from 'lodash-es'", manifest)).toEqual([])

    const pluginFile = 'packages/platform-web/ui/plugin/src/components/Password/index.ts'
    expect(
      scanSource(pluginFile, "import store from '@/store'", manifest).map((f) => f.rule),
    ).toEqual(['alias-import'])
    expect(
      scanSource(pluginFile, "import { useI18n } from 'vue-i18n'", manifest).map((f) => f.rule),
    ).toEqual(['i18n-engine'])
  })

  it('真实 plugin manifest 能读出三类声明字段', () => {
    const real = readPluginManifest(REPO_ROOT)
    expect(real).not.toBeNull()
    expect(declaredDependencies(real!).has('@zxcvbn-ts/core')).toBe(true)
    expect(declaredDependencies(real!).has('signature_pad')).toBe(true)
  })
})

describe('optionalPeerManifestFindings —— optional peer 三处登记', () => {
  const manifest = {
    peerDependencies: {
      vue: 'catalog:',
      'naive-ui': 'catalog:',
      'ali-oss': 'catalog:',
    },
    peerDependenciesMeta: { 'ali-oss': { optional: true } },
    devDependencies: { 'ali-oss': 'catalog:' },
  }

  it('必选 peer 不参与核对，三处齐备的 optional peer 干净', () => {
    expect(optionalPeerManifestFindings(manifest)).toEqual([])
  })

  it('非必选 peer 未标 optional -> optional-peer-manifest', () => {
    expect(
      optionalPeerManifestFindings(
        { ...manifest, peerDependenciesMeta: {} },
        'ui/plugin/package.json',
      ),
    ).toEqual([
      {
        file: 'ui/plugin/package.json',
        line: 1,
        rule: 'optional-peer-manifest',
        snippet: expect.stringContaining('ali-oss'),
      },
    ])
  })

  it('optional peer 缺 devDependency -> optional-peer-manifest', () => {
    expect(
      optionalPeerManifestFindings({ ...manifest, devDependencies: {} }).map((f) => f.snippet),
    ).toEqual([expect.stringContaining('devDependencies')])
  })

  it('peer / dev 版本必须同为 catalog: -> optional-peer-manifest', () => {
    const findings = optionalPeerManifestFindings({
      ...manifest,
      devDependencies: { 'ali-oss': '1.0.0' },
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]?.rule).toBe('optional-peer-manifest')
    expect(findings[0]?.snippet).toContain('catalog:')
  })

  it('meta 标了 optional 但不在 peerDependencies -> optional-peer-manifest', () => {
    const findings = optionalPeerManifestFindings({
      ...manifest,
      peerDependenciesMeta: { ...manifest.peerDependenciesMeta, stale: { optional: true } },
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]?.snippet).toContain('stale')
  })

  it('真实 plugin manifest 的三处登记全部齐备', () => {
    const real = readPluginManifest(REPO_ROOT)
    expect(real).not.toBeNull()
    expect(optionalPeerManifestFindings(real!)).toEqual([])
  })
})

describe('pluginManifestFinding —— 声明面前置条件不静默跳过', () => {
  it('package.json 解析失败 -> manifest-invalid', () => {
    const root = tempRoot()
    const dir = path.join(root, UI_GROUP, 'plugin')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'package.json'), '{ not json')
    expect(pluginManifestFinding(root)).toEqual({
      file: `${UI_GROUP}/plugin/package.json`,
      line: 1,
      rule: 'manifest-invalid',
      snippet: expect.stringContaining('解析失败'),
    })
  })

  it('plugin 目录在但 package.json 不在 -> fail-closed', () => {
    const root = tempRoot()
    mkdirSync(path.join(root, UI_GROUP, 'plugin'), { recursive: true })
    expect(pluginManifestFinding(root)?.rule).toBe('manifest-invalid')
  })

  it('package.json 合法 / plugin 目录都不在 -> 不报', () => {
    const ok = tempRoot()
    writeLayerPackage(ok, 'plugin')
    expect(pluginManifestFinding(ok)).toBeNull()
    expect(pluginManifestFinding(tempRoot())).toBeNull()
  })
})

describe('layerCoverageFindings —— 扫描面自身不许静默缩小', () => {
  const filesFor = (layers: readonly string[]) =>
    layers.map((layer) => `${UI_GROUP}/${layer}/src/index.ts`)

  it('四个已知层都有目录 / package.json / 扫描文件 -> 空', () => {
    const root = tempRoot()
    for (const layer of KNOWN_LAYERS) writeLayerPackage(root, layer)
    expect(layerCoverageFindings(root, [...KNOWN_LAYERS], filesFor(KNOWN_LAYERS))).toEqual([])
  })

  it('删掉一个已知层目录 -> layer-coverage（其余包非空也要红）', () => {
    const root = tempRoot()
    for (const layer of ['base', 'composite', 'plugin'] as const) writeLayerPackage(root, layer)
    const findings = layerCoverageFindings(
      root,
      ['base', 'composite', 'plugin'],
      filesFor(['base', 'composite', 'plugin']),
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.rule).toBe('layer-coverage')
    expect(findings[0]?.file).toContain('/motion')
  })

  it('层目录在但缺 package.json -> manifest-invalid（listSubpackages 会漏掉它）', () => {
    const root = tempRoot()
    for (const layer of KNOWN_LAYERS) {
      if (layer === 'base') mkdirSync(path.join(root, UI_GROUP, 'base'), { recursive: true })
      else writeLayerPackage(root, layer)
    }
    const findings = layerCoverageFindings(
      root,
      ['composite', 'motion', 'plugin'],
      filesFor(['composite', 'motion', 'plugin']),
    )
    expect(findings.map((finding) => finding.rule)).toContain('manifest-invalid')
    expect(findings.some((finding) => finding.file.includes('/base/package.json'))).toBe(true)
  })

  it('层的 src 没有扫描文件 -> layer-coverage', () => {
    const root = tempRoot()
    for (const layer of KNOWN_LAYERS) writeLayerPackage(root, layer)
    const findings = layerCoverageFindings(
      root,
      [...KNOWN_LAYERS],
      filesFor(['base', 'composite', 'plugin']),
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.rule).toBe('layer-coverage')
    expect(findings[0]?.snippet).toContain('motion')
  })

  it('未知子包目录 -> unknown-subpackage（direction / plugin 规则不会生效）', () => {
    const root = tempRoot()
    for (const layer of KNOWN_LAYERS) writeLayerPackage(root, layer)
    writeLayerPackage(root, 'widgets')
    const findings = layerCoverageFindings(
      root,
      [...KNOWN_LAYERS, 'widgets'],
      filesFor([...KNOWN_LAYERS, 'widgets']),
    )
    expect(findings).toEqual([
      {
        file: `${UI_GROUP}/widgets/package.json`,
        line: 1,
        rule: 'unknown-subpackage',
        snippet: expect.stringContaining('widgets'),
      },
    ])
  })
})

describe('scanAdminDeepPaths —— admin 反向 import UI 包深路径与 naive 私有路径', () => {
  it('admin 里的 @/ 与 vue-i18n 不报，只报 UI 包深路径', () => {
    const root = tempRoot()
    const file = 'apps/admin/src/views/demo/index.ts'
    mkdirSync(path.join(root, 'apps/admin/src/views/demo'), { recursive: true })
    writeFileSync(
      path.join(root, file),
      [
        "import store from '@/store'",
        "import { useI18n } from 'vue-i18n'",
        "import Radio from '@walnut/ui-composite/src/components/Radio/index'",
      ].join('\n'),
    )
    expect(scanAdminDeepPaths(root, [file])).toEqual([
      {
        file,
        line: 3,
        rule: 'deep-ui-path',
        snippet: "import Radio from '@walnut/ui-composite/src/components/Radio/index'",
      },
    ])
  })

  it('types 目录里的 naive 私有路径同样报', () => {
    const root = tempRoot()
    const file = 'apps/admin/types/window.d.ts'
    mkdirSync(path.join(root, 'apps/admin/types'), { recursive: true })
    writeFileSync(
      path.join(root, file),
      [
        "import type { DialogApi } from 'naive-ui'",
        "import type { DialogApiInjection } from 'naive-ui/lib/dialog/src/DialogProvider'",
      ].join('\n'),
    )
    expect(scanAdminDeepPaths(root, [file])).toEqual([
      {
        file,
        line: 2,
        rule: 'naive-private-path',
        snippet: "import type { DialogApiInjection } from 'naive-ui/lib/dialog/src/DialogProvider'",
      },
    ])
  })
})

describe('真实仓库：UI 目录组的扫描面', () => {
  it('至少识别出 base / composite / motion / plugin 子包，且扫描面非空', () => {
    const subpackages = listSubpackages(REPO_ROOT)
    expect(subpackages).toContain('base')
    expect(subpackages).toContain('composite')
    expect(subpackages).toContain('motion')
    expect(subpackages).toContain('plugin')
    expect(listScannedFiles(REPO_ROOT, subpackages).length).toBeGreaterThan(0)
  })

  it('当前子包源码零违规（新增违规会先在这里红）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })

  it('四个已知层齐全、没有未登记子包，plugin / motion 的声明面干净', () => {
    const subpackages = listSubpackages(REPO_ROOT)
    expect(layerCoverageFindings(REPO_ROOT, subpackages)).toEqual([])
    expect(pluginManifestFinding(REPO_ROOT)).toBeNull()
    expect(scanAdminDeepPaths(REPO_ROOT)).toEqual([])
  })

  it('motion 的 package.json 不声明 naive-ui', () => {
    expect(motionManifestFinding(REPO_ROOT)).toBeNull()
  })
})
