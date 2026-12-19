/**
 * `lib/single-page.ts`：单标签页契约的机械封装（不需要真实浏览器）。
 *
 * 这里锁的三件事：多余页真的被关、已有页被复用而不是新建、`withSinglePage` 在成功 / 抛错 /
 * openContext 失败时都按 page → context → browser 的顺序收尾。任何一条退化都会让旧 dev server
 * 选项卡或 ms-playwright 临时 profile 重新堆积。
 */
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeExtraPages, ensureSinglePage, withSinglePage } from './single-page.ts'

interface FakePage {
  id: string
  closed: boolean
  close: () => Promise<void>
  isClosed: () => boolean
}

interface FakeContext {
  pagesList: FakePage[]
  newPageCalls: number
  closed: boolean
  pages: () => Page[]
  newPage: () => Promise<Page>
  close: () => Promise<void>
}

interface FakeBrowser {
  closed: boolean
  close: () => Promise<void>
}

function makePage(id: string, options: { failClose?: boolean } = {}): FakePage {
  const page: FakePage = {
    id,
    closed: false,
    isClosed: () => page.closed,
    close: async () => {
      if (options.failClose === true) {
        throw new Error(`close ${id} failed`)
      }
      page.closed = true
    },
  }
  return page
}

function makeContext(
  pages: FakePage[],
  options: { newPageFails?: boolean; failContextClose?: boolean } = {},
): FakeContext {
  const context: FakeContext = {
    pagesList: pages,
    newPageCalls: 0,
    closed: false,
    pages: () => context.pagesList as unknown as Page[],
    newPage: async () => {
      context.newPageCalls += 1
      if (options.newPageFails === true) {
        throw new Error('newPage failed')
      }
      const created = makePage(`new-${context.newPageCalls}`)
      context.pagesList.push(created)
      return created as unknown as Page
    },
    close: async () => {
      if (options.failContextClose === true) {
        throw new Error('close context failed')
      }
      context.closed = true
    },
  }
  return context
}

function makeBrowser(): FakeBrowser {
  const browser: FakeBrowser = {
    closed: false,
    close: async () => {
      browser.closed = true
    },
  }
  return browser
}

const asPage = (page: FakePage): Page => page as unknown as Page
const asContext = (context: FakeContext): BrowserContext => context as unknown as BrowserContext
const asBrowser = (browser: FakeBrowser): Browser => browser as unknown as Browser

afterEach(() => {
  vi.restoreAllMocks()
})

describe('closeExtraPages', () => {
  it('保留指定页、关闭其余页，重复调用幂等', async () => {
    const [p1, p2, p3] = [makePage('p1'), makePage('p2'), makePage('p3')]
    const context = makeContext([p1, p2, p3])

    await expect(closeExtraPages(asContext(context), asPage(p2))).resolves.toBe(2)
    expect(p1.closed).toBe(true)
    expect(p2.closed).toBe(false)
    expect(p3.closed).toBe(true)

    await expect(closeExtraPages(asContext(context), asPage(p2))).resolves.toBe(0)
  })

  it('省略 keep 时关闭全部页面', async () => {
    const pages = [makePage('p1'), makePage('p2')]
    const context = makeContext(pages)

    await expect(closeExtraPages(asContext(context))).resolves.toBe(2)
    expect(pages.every((page) => page.closed)).toBe(true)
  })

  it('单页关闭失败只告警、不抛，且继续关闭后面的页', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const [bad, good] = [makePage('bad', { failClose: true }), makePage('good')]
    const context = makeContext([bad, good])

    await expect(closeExtraPages(asContext(context))).resolves.toBe(1)
    expect(bad.closed).toBe(false)
    expect(good.closed).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('ensureSinglePage', () => {
  it('复用第一张未关闭页并关掉多余的页（不新建）', async () => {
    const [p1, p2] = [makePage('p1'), makePage('p2')]
    const context = makeContext([p1, p2])

    const result = await ensureSinglePage(asContext(context))

    expect(result.page).toBe(asPage(p1))
    expect(result.created).toBe(false)
    expect(result.closedExtraPages).toBe(1)
    expect(context.newPageCalls).toBe(0)
    expect(p1.closed).toBe(false)
    expect(p2.closed).toBe(true)
  })

  it('keep 指定哪一页就保留哪一页', async () => {
    const [p1, p2, p3] = [makePage('p1'), makePage('p2'), makePage('p3')]
    const context = makeContext([p1, p2, p3])

    const result = await ensureSinglePage(asContext(context), { keep: asPage(p2) })

    expect(result.page).toBe(asPage(p2))
    expect(result.closedExtraPages).toBe(2)
    expect([p1.closed, p2.closed, p3.closed]).toEqual([true, false, true])
  })

  it('没有可用页（空 context / 全是已关闭页）时才新建一页', async () => {
    const empty = makeContext([])
    const first = await ensureSinglePage(asContext(empty))
    expect(first.created).toBe(true)
    expect(empty.newPageCalls).toBe(1)
    expect(empty.pagesList).toHaveLength(1)

    const stale = makePage('stale')
    stale.closed = true
    const withStale = makeContext([stale])
    const second = await ensureSinglePage(asContext(withStale))
    expect(second.created).toBe(true)
    expect(second.page).not.toBe(asPage(stale))
    expect(withStale.newPageCalls).toBe(1)
    expect(withStale.pagesList).toHaveLength(2)
  })

  it('keep 是已关闭页时回落到第一张未关闭页', async () => {
    const closedKeep = makePage('closed')
    closedKeep.closed = true
    const alive = makePage('alive')
    const context = makeContext([closedKeep, alive])

    const result = await ensureSinglePage(asContext(context), { keep: asPage(closedKeep) })

    expect(result.page).toBe(asPage(alive))
    expect(result.created).toBe(false)
    expect(context.newPageCalls).toBe(0)
  })
})

describe('withSinglePage', () => {
  it('成功路径：只保留一页，收尾关闭 page / context / browser', async () => {
    const [p1, p2] = [makePage('p1'), makePage('p2')]
    const context = makeContext([p1, p2])
    const browser = makeBrowser()
    let seenPage: Page | undefined
    let seenClosedExtra = -1

    const value = await withSinglePage(
      asBrowser(browser),
      async () => asContext(context),
      async (session) => {
        seenPage = session.page
        seenClosedExtra = session.closedExtraPages
        return 'ok'
      },
    )

    expect(value).toBe('ok')
    expect(seenPage).toBe(asPage(p1))
    expect(seenClosedExtra).toBe(1)
    expect(p1.closed).toBe(true)
    expect(p2.closed).toBe(true)
    expect(context.closed).toBe(true)
    expect(browser.closed).toBe(true)
  })

  it('回调抛错时照样回收，并把原错误抛出去', async () => {
    const page = makePage('p1')
    const context = makeContext([page])
    const browser = makeBrowser()

    await expect(
      withSinglePage(
        asBrowser(browser),
        async () => asContext(context),
        async () => {
          throw new Error('assertion failed')
        },
      ),
    ).rejects.toThrow('assertion failed')

    expect(page.closed).toBe(true)
    expect(context.closed).toBe(true)
    expect(browser.closed).toBe(true)
  })

  it('openContext 失败时仍关闭 browser（默认）', async () => {
    const browser = makeBrowser()

    await expect(
      withSinglePage(
        asBrowser(browser),
        async () => {
          throw new Error('newContext failed')
        },
        async () => 'unreachable',
      ),
    ).rejects.toThrow('newContext failed')

    expect(browser.closed).toBe(true)
  })

  it('closeBrowser: false 时保留 browser 给外层复用，但 page/context 已关', async () => {
    const page = makePage('p1')
    const context = makeContext([page])
    const browser = makeBrowser()

    await withSinglePage(
      asBrowser(browser),
      async () => asContext(context),
      async () => undefined,
      { closeBrowser: false },
    )

    expect(page.closed).toBe(true)
    expect(context.closed).toBe(true)
    expect(browser.closed).toBe(false)
  })

  it('page.close 失败不会阻断 context / browser 的关闭', async () => {
    const page = makePage('p1', { failClose: true })
    const context = makeContext([page])
    const browser = makeBrowser()

    // finally 里的 page.close 失败被吞掉，但后面的 context.close / browser.close 仍会执行。
    await withSinglePage(
      asBrowser(browser),
      async () => asContext(context),
      async () => undefined,
    )

    expect(page.closed).toBe(false)
    expect(context.closed).toBe(true)
    expect(browser.closed).toBe(true)
  })
})
