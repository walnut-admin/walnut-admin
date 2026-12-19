import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildCapApiEndpoint,
  createCapSolver,
  loadCapWidget,
  MOBILE_CAP_WASM_PATH,
  MOBILE_CAP_WIDGET_PATH,
  resolveCapWasmUrl,
  resolveCapWidgetUrl,
} from './cap'

type GlobalWithCap = typeof globalThis & {
  Cap?: unknown
  CAP_CUSTOM_WASM_URL?: string
}

function globals(): GlobalWithCap {
  return globalThis as GlobalWithCap
}

afterEach(() => {
  delete globals().Cap
  delete globals().CAP_CUSTOM_WASM_URL
  vi.restoreAllMocks()
})

describe('cap solver URL 约定', () => {
  it('apiEndpoint 按 baseURL 归一并以 / 结尾（widget 会直接拼 challenge / redeem）', () => {
    expect(buildCapApiEndpoint('http://10.0.2.2:3000/w/v1')).toBe(
      'http://10.0.2.2:3000/w/v1/security/cap/',
    )
    expect(buildCapApiEndpoint('https://api.example/w/v1/')).toBe(
      'https://api.example/w/v1/security/cap/',
    )
    expect(buildCapApiEndpoint('/api')).toBe('/api/security/cap/')
    expect(buildCapApiEndpoint('')).toBe('/security/cap/')
  })

  it('wASM / widget 使用本地绝对 origin（blob worker 需要绝对 URL）', () => {
    expect(MOBILE_CAP_WASM_PATH).toBe('/vendor/cap/cap_wasm.js')
    expect(MOBILE_CAP_WIDGET_PATH).toBe('/vendor/cap/widget@0.1.25.js')
    expect(resolveCapWasmUrl('https://localhost')).toBe('https://localhost/vendor/cap/cap_wasm.js')
    expect(resolveCapWasmUrl('https://localhost/')).toBe('https://localhost/vendor/cap/cap_wasm.js')
    expect(resolveCapWidgetUrl('http://127.0.0.1:5173')).toBe(
      'http://127.0.0.1:5173/vendor/cap/widget@0.1.25.js',
    )
  })
})

describe('createCapSolver', () => {
  it('通过 window.Cap 求解：设置本地 WASM URL、传 apiEndpoint、token 只存内存', async () => {
    const instances: Array<{ options: { apiEndpoint: string }; element?: HTMLElement }> = []
    class FakeCap {
      token: string | null = null

      constructor(options: { apiEndpoint: string }, element?: HTMLElement) {
        instances.push({ options, ...(element === undefined ? {} : { element }) })
      }

      async solve() {
        this.token = 'deadbeef:cafebabe'
        return { success: true, token: this.token }
      }

      reset() {
        this.token = null
      }
    }
    globals().Cap = FakeCap

    const solver = createCapSolver({
      baseURL: 'http://10.0.2.2:3000/w/v1',
      origin: 'http://localhost',
    })

    expect(solver.getToken()).toBeNull()
    await expect(solver.solve()).resolves.toBe('deadbeef:cafebabe')
    expect(solver.getToken()).toBe('deadbeef:cafebabe')
    expect(globals().CAP_CUSTOM_WASM_URL).toBe('http://localhost/vendor/cap/cap_wasm.js')
    expect(instances).toHaveLength(1)
    expect(instances[0]?.options).toEqual({
      apiEndpoint: 'http://10.0.2.2:3000/w/v1/security/cap/',
    })
    expect(instances[0]?.element).toBeUndefined()
  })

  it('invalidate 只在仍是被替换的 token 时清空（不误清并发换到的新 token）', async () => {
    class FakeCap {
      token: string | null = null

      async solve() {
        this.token = 'new-token:abc'
        return { token: this.token }
      }
    }
    globals().Cap = FakeCap
    const solver = createCapSolver({ baseURL: '', origin: 'https://localhost' })

    await solver.solve()
    solver.invalidate('other-token')
    expect(solver.getToken()).toBe('new-token:abc')
    solver.invalidate('new-token:abc')
    expect(solver.getToken()).toBeNull()
  })

  it('并发 solve 单飞：只实例化 / 求解一次', async () => {
    let solveCount = 0
    let release!: (token: string) => void
    const gate = new Promise<string>((resolve) => {
      release = resolve
    })

    class FakeCap {
      token: string | null = null

      async solve() {
        solveCount += 1
        const token = await gate
        this.token = token
        return { success: true, token }
      }
    }
    globals().Cap = FakeCap
    const solver = createCapSolver({ baseURL: '/api', origin: 'https://localhost' })

    const first = solver.solve()
    const second = solver.solve()
    await vi.waitFor(() => expect(solveCount).toBe(1))

    release('single:flight')
    await expect(Promise.all([first, second])).resolves.toEqual(['single:flight', 'single:flight'])
    expect(solver.getToken()).toBe('single:flight')
  })

  it('求解失败不写 token，且清掉单飞状态允许下次重试', async () => {
    let calls = 0
    class FakeCap {
      token: string | null = null

      async solve() {
        calls += 1
        if (calls === 1) throw new Error('wasm blocked')
        this.token = 'retry:ok'
        return { success: true, token: this.token }
      }
    }
    globals().Cap = FakeCap
    const solver = createCapSolver({ baseURL: '/api', origin: 'https://localhost' })

    await expect(solver.solve()).rejects.toThrow('wasm blocked')
    expect(solver.getToken()).toBeNull()
    await expect(solver.solve()).resolves.toBe('retry:ok')
    expect(calls).toBe(2)
  })
})

describe('loadCapWidget（自托管 widget）', () => {
  it('无 document / origin 且 window.Cap 缺失时 fail-closed', async () => {
    await expect(loadCapWidget().catch((error: unknown) => error)).resolves.toBeInstanceOf(Error)
  })

  it('加载本地 widget 脚本并解析 window.Cap；设置 CAP_CUSTOM_WASM_URL', async () => {
    const scripts: Array<{
      src: string
      async?: boolean
      dataset: Record<string, string>
      listeners: Map<string, () => void>
      addEventListener: (name: string, listener: () => void) => void
      remove: () => void
    }> = []

    class LoadedCap {
      token: string | null = null

      async solve() {
        return { token: 'loaded:token' }
      }
    }

    const doc = {
      createElement: () => {
        const script = {
          src: '',
          async: false,
          dataset: {} as Record<string, string>,
          listeners: new Map<string, () => void>(),
          addEventListener(name: string, listener: () => void) {
            script.listeners.set(name, listener)
          },
          remove: () => undefined,
        }
        return script
      },
      head: {
        appendChild: (script: (typeof scripts)[number]) => {
          scripts.push(script)
          globals().Cap = LoadedCap
          script.listeners.get('load')?.()
        },
      },
    } as unknown as Document

    await expect(loadCapWidget({ origin: 'https://localhost', document: doc })).resolves.toBe(
      LoadedCap,
    )
    expect(scripts[0]?.src).toBe('https://localhost/vendor/cap/widget@0.1.25.js')
    expect(scripts[0]?.dataset.walnutCapWidget).toBe('true')
    expect(globals().CAP_CUSTOM_WASM_URL).toBe('https://localhost/vendor/cap/cap_wasm.js')
  })
})
