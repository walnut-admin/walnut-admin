import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectFindings,
  declaredDependencies,
  directionRuleOf,
  listScannedFiles,
  listSubpackages,
  manifestNaiveUiField,
  motionManifestFinding,
  motionRuleOf,
  packageRootOf,
  readPluginManifest,
  ruleOf,
  scanSource,
  subpackageOf,
} from '../check-ui-layers.ts'

describe('ruleOf —— 说明符到规则的映射', () => {
  it('识别四类违规', () => {
    expect(ruleOf('@/store/user')).toBe('alias-import')
    expect(ruleOf('vue-i18n')).toBe('i18n-engine')
    expect(ruleOf('vue-i18n/dist/vue-i18n.esm-bundler.js')).toBe('i18n-engine')
    expect(ruleOf('@walnut/ui/src/components/Switch/index')).toBe('deep-ui-path')
  })

  it('放行包内相对 import、公开子路径与平台包', () => {
    for (const specifier of [
      './index.vue',
      '../types',
      'vue',
      'naive-ui',
      '@walnut/ui/components/Switch/index',
      '@walnut/client',
    ])
      expect(ruleOf(specifier), specifier).toBeNull()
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

  it('注释里提到 @/ 与 vue-i18n 不算违规（本文件自己的注释就写着它们）', () => {
    const text = [
      "// 禁止 from '@/store' 与 vue-i18n",
      "/* import x from 'vue-i18n' */",
      "import vue from 'vue'",
    ].join('\n')
    expect(scanSource('src/d.ts', text)).toEqual([])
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
})

describe('directionRuleOf —— §5.3 依赖方向矩阵', () => {
  it('composite 允许 base / motion / hoc，禁止 plugin', () => {
    for (const specifier of [
      '@walnut/ui/components/Button/index',
      '@walnut/ui-motion/components/Transition/index',
      '@walnut/hoc/WithValue',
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
      '@walnut/hoc/WithValue',
    ])
      expect(directionRuleOf('base', specifier), specifier).toBe('layer-direction')
  })

  it('motion 禁止 base / composite / plugin / hoc', () => {
    for (const specifier of [
      '@walnut/ui/components/Button/index',
      '@walnut/ui-composite/components/Radio/index',
      '@walnut/ui-plugin/plugins/Password/index',
      '@walnut/hoc/WithValue',
    ])
      expect(directionRuleOf('motion', specifier), specifier).toBe('layer-direction')
  })

  it('plugin 允许 base / composite / motion / hoc', () => {
    for (const specifier of [
      '@walnut/ui/components/Button/index',
      '@walnut/ui-composite/components/Radio/index',
      '@walnut/ui-motion/components/Transition/index',
      '@walnut/hoc/WithValue',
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
      "import { WithValue } from '@walnut/hoc/WithValue'",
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

  it('motion 的 package.json 不声明 naive-ui', () => {
    expect(motionManifestFinding(REPO_ROOT)).toBeNull()
  })
})
