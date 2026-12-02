import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  collectFindings,
  listScannedFiles,
  listSubpackages,
  ruleOf,
  scanSource,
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

describe('真实仓库：UI 目录组的扫描面', () => {
  it('至少识别出 base 子包，且扫描面非空', () => {
    const subpackages = listSubpackages(REPO_ROOT)
    expect(subpackages).toContain('base')
    expect(listScannedFiles(REPO_ROOT, subpackages).length).toBeGreaterThan(0)
  })

  it('当前子包源码零违规（新增违规会先在这里红）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })
})
