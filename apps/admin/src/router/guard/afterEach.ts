import type { Router } from 'vue-router'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'
import { useAppStoreCachedViews } from '@/store/modules/app/app-cached-views'
import { useAppStoreTab } from '@/store/modules/app/app-tab'

export function createAfterEachGuard(router: Router) {
  router.afterEach((to, from) => {
    // store 在回调里解析：模块顶层的 hook 调用会把 store 拖进 router 的模块求值图
    const appStoreTab = useAppStoreTab()
    const appStoreCachedViews = useAppStoreCachedViews()

    // if the route exists in tabs
    // and when going to the route, it carrys query
    // add the query to the tab for user experience
    const isExistInTab = appStoreTab.tabs.some((i) => i.name === to.name)
    if (isExistInTab && Reflect.ownKeys(to.query).length !== 0)
      appStoreTab.setTabByName(to.name as string, { query: to.query })

    // if from page is not in keep-alive
    // when left, clear all unfinished requests using cancel tokens
    // since current page is not keep-alive, re-open current page will mount again
    if (!from.meta.cache) {
      removeCurrentPageRequests(from.path)
    }

    // if target is cacheable, set the name into cached name list
    // then in beforeEach, it will not do the loadingbar stuff
    if (to.meta.cache) {
      appStoreCachedViews.setCached(to.name)
    }

    return true
  })
}
