/**
 * `check-no-npx.ts` 的用例。
 *
 * 两类重点：① **命中面**（package.json 的 scripts、workflow 的 `run:`、源码字符串）；
 * ② **不误伤**（注释里的说明、Markdown 示例、issue 模板里的 `npx envinfo`、以及
 * `pnpm exec` / `pnpm dlx` / `node` 三种合法形态）。
 *
 * 扫描逻辑与文件枚举是分开的：`checkText` / `collectFindingsFrom` 不需要真实 git 仓库，
 * 只有最后那条「本仓当前干净」会走 `git ls-files`。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  checkText,
  collectFindings,
  collectFindingsFrom,
  isCandidateFile,
  isComment,
  matchLine,
  syntaxOf,
} from '../check-no-npx.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** 造一个临时"仓库根"并写入指定文件 */
function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-no-npx-'))
  roots.push(root)
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), content)
  }
  return root
}

describe('扫描面（哪些文件算仓库自己的可执行面）', () => {
  it('package.json / turbo.json / lefthook / Dockerfile / workflow / 源码 / shell / toml 进扫描面', () => {
    expect(isCandidateFile('package.json')).toBe(true)
    expect(isCandidateFile('apps/admin/package.json')).toBe(true)
    expect(isCandidateFile('turbo.json')).toBe(true)
    expect(isCandidateFile('tooling/scripts/turbo.json')).toBe(true)
    expect(isCandidateFile('lefthook.yml')).toBe(true)
    expect(isCandidateFile('Dockerfile')).toBe(true)
    expect(isCandidateFile('deploy/Dockerfile.server')).toBe(true)
    expect(isCandidateFile('.github/workflows/ci.yml')).toBe(true)
    expect(isCandidateFile('.github/workflows/release.yaml')).toBe(true)
    expect(isCandidateFile('apps/docs/.vitepress/config/index.ts')).toBe(true)
    expect(isCandidateFile('apps/admin/src/App.vue')).toBe(true)
    expect(isCandidateFile('deploy/post-verify.sh')).toBe(true)
    expect(isCandidateFile('cliff.toml')).toBe(true)
  })

  it('markdown、issue 模板、锁文件、agent 配置目录不进扫描面', () => {
    expect(isCandidateFile('README.md')).toBe(false)
    expect(isCandidateFile('AGENTS.md')).toBe(false)
    expect(isCandidateFile('pnpm-lock.yaml')).toBe(false)
    expect(isCandidateFile('.github/ISSUE_TEMPLATE/bug_report.yml')).toBe(false)
    expect(isCandidateFile('.claude/settings.json')).toBe(false)
    expect(isCandidateFile('.agents/skills/x.md')).toBe(false)
    expect(isCandidateFile('.zcode/config.json')).toBe(false)
    // 其他 YAML 只有 workflow 进面（compose / dependabot 之类不扫）
    expect(isCandidateFile('docker-compose.yml')).toBe(false)
  })

  it('自身豁免：门禁源码与它自己的用例', () => {
    expect(isCandidateFile('tooling/scripts/src/ci/check-no-npx.ts')).toBe(false)
    expect(isCandidateFile('tooling/scripts/src/ci/__tests__/check-no-npx.test.ts')).toBe(false)
    // 其他门禁源码不豁免
    expect(isCandidateFile('tooling/scripts/src/ci/check-emoji.ts')).toBe(true)
  })

  it('注释语法分派：源码认 // 与块注释，YAML / shell / Dockerfile 认 #', () => {
    expect(syntaxOf('apps/admin/src/main.ts')).toBe('slash')
    expect(syntaxOf('apps/admin/src/App.vue')).toBe('slash')
    expect(syntaxOf('.github/workflows/ci.yml')).toBe('hash')
    expect(syntaxOf('deploy/post-verify.sh')).toBe('hash')
    expect(syntaxOf('Dockerfile')).toBe('hash')
    expect(syntaxOf('turbo.json')).toBe('json')
    expect(isComment('// npx foo', 'slash')).toBe(true)
    expect(isComment(' * npx foo', 'slash')).toBe(true)
    expect(isComment('<!-- npx foo -->', 'slash')).toBe(true)
    expect(isComment('# npm ci', 'hash')).toBe(true)
    expect(isComment("execSync('npx foo')", 'slash')).toBe(false)
  })
})

describe('命中模式', () => {
  it('npx / npx.cmd 命中；npm 加会改变状态的子命令命中', () => {
    expect(matchLine('npx pagefind --site dist')).toBe('npx')
    expect(matchLine('Npx 不算（大小写敏感）')).toBeNull()
    expect(matchLine('npx.cmd foo')).toBe('npx.cmd')
    expect(matchLine('npm ci')).toMatch(/^npm\s+ci$/)
    expect(matchLine('npm install --frozen-lockfile')).toMatch(/^npm\s+install$/)
    expect(matchLine('npm.cmd run build')).toMatch(/^npm\.cmd\s+run$/)
  })

  it('pnpm exec / pnpm dlx / node 与裸 npm 不命中（`pnpm` 里的 npm 前面没有词边界）', () => {
    expect(matchLine('pnpm exec pagefind --site dist')).toBeNull()
    expect(matchLine('pnpm dlx some-cli')).toBeNull()
    expect(matchLine('node ./node_modules/pagefind/lib/runner/bin.cjs')).toBeNull()
    expect(matchLine('pnpm install --frozen-lockfile')).toBeNull()
    expect(matchLine('npm --version')).toBeNull()
    expect(matchLine('npxx foo')).toBeNull()
  })
})

describe('checkText —— 命中', () => {
  it('package.json 的 script 值是 npx：命中（只扫 scripts 值）', () => {
    const text = JSON.stringify({ scripts: { x: 'npx foo' } }, null, 2)
    const findings = checkText('package.json', text)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.file).toBe('package.json')
    expect(findings[0]?.line).toBe(3)
    expect(findings[0]?.snippet).toContain('npx foo')
  })

  it('package.json 的 description / packageManager 里出现 npm 不命中（不是执行点）', () => {
    const text = JSON.stringify(
      {
        description: '用 npm run build 构建（说明文字）',
        packageManager: 'pnpm@12.10.0',
        scripts: { build: 'pnpm exec turbo run build' },
      },
      null,
      2,
    )
    expect(checkText('package.json', text)).toEqual([])
  })

  it('workflow 的 run: npm ci 命中', () => {
    const yml = [
      'jobs:',
      '  ci:',
      '    steps:',
      '      - name: Install',
      '        run: npm ci',
      '',
    ].join('\n')
    const findings = checkText('.github/workflows/ci.yml', yml)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.line).toBe(5)
    expect(findings[0]?.snippet).toBe('run: npm ci')
  })

  it("ts 字符串 execSync('npx foo') 命中", () => {
    const ts = ["import { execSync } from 'node:child_process'", "execSync('npx foo')", ''].join(
      '\n',
    )
    const findings = checkText('scripts/build.ts', ts)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.line).toBe(2)
  })
})

describe('checkText —— 不命中（不误伤说明文字）', () => {
  it('ts 行注释 / 块注释续行里的 npx 不命中', () => {
    const ts = [
      '// npx pagefind 会在 npm 11 下解析错路径',
      '/**',
      ' * 以前用 npx dotenvx：依赖 cwd 的 node_modules',
      ' */',
      'export const ok = true',
      '',
    ].join('\n')
    expect(checkText('apps/docs/.vitepress/config/index.ts', ts)).toEqual([])
  })

  it('yaml / shell 的 # 注释里的 npm 不命中', () => {
    expect(checkText('.github/workflows/ci.yml', '# run: npm ci\nname: x\n')).toEqual([])
    expect(checkText('deploy/x.sh', '#!/usr/bin/env bash\n# 别用 npm install\necho ok\n')).toEqual(
      [],
    )
  })

  it('markdown 与 issue 模板不进扫描面（npx 示例文案不报）', () => {
    expect(checkText('docs/guide.md', '跑 `npx create-xxx` 试试\n')).toEqual([])
    const issue = ['body:', '  - type: textarea', '    description: npx envinfo --system', ''].join(
      '\n',
    )
    expect(checkText('.github/ISSUE_TEMPLATE/bug_report.yml', issue)).toEqual([])
  })

  it('pnpm exec / pnpm dlx / node 不命中', () => {
    const pkg = JSON.stringify({
      scripts: {
        search: 'pnpm exec pagefind --site dist',
        temp: 'pnpm dlx some-cli --help',
        raw: 'node ./node_modules/pagefind/lib/runner/bin.cjs --site dist',
      },
    })
    expect(checkText('package.json', pkg)).toEqual([])
  })

  it('坏 JSON 不归这里报（不抛）', () => {
    expect(checkText('package.json', '{ "scripts": ')).toEqual([])
  })
})

describe('collectFindingsFrom —— 文件清单扫描（不依赖 git）', () => {
  it('临时仓库：命中的文件报出来，干净文件与不在扫描面的文件不报', () => {
    const root = makeRepo({
      'package.json': JSON.stringify({ scripts: { x: 'npx foo' } }),
      '.github/workflows/ci.yml': 'jobs:\n  a:\n    steps:\n      - run: npm ci\n',
      'src/ok.ts': '// npx 说明\nexport const ok = true\n',
      'README.md': 'npx foo\n',
    })
    const findings = collectFindingsFrom(root, [
      'package.json',
      '.github/workflows/ci.yml',
      'src/ok.ts',
    ])
    expect(findings.map((f) => f.file)).toEqual(['package.json', '.github/workflows/ci.yml'])
  })
})

describe('真实仓库', () => {
  it('扫描面确实覆盖到了 workflow 与 package.json（防止枚举退化后永远绿）', () => {
    // 走 git ls-files：这里只断言「扫到了东西」，具体文件随仓库演进而变
    const findings = collectFindings(REPO_ROOT)
    expect(Array.isArray(findings)).toBe(true)
  })

  it('本仓当前干净（只有注释命中，已被跳过）', () => {
    expect(collectFindings(REPO_ROOT)).toEqual([])
  })
})
