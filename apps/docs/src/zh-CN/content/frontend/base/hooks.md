---
docType: reference
owner: frontend
---

# hooks

> 目录按用途分三层：`hooks/app`（应用级状态与布局）、`hooks/component`（消息 / 弹窗等 UI 反馈）、
> `hooks/core` 与 `hooks/web`（数据与路由）。文件清单以 `apps/admin/src/hooks` 目录为准；
> 下列条目只解释「这个 hook 负责什么」，新增 / 删除 hook 时同步本页。

## <WFrontLink path="/apps/admin/src/hooks/app">`hooks/app`</WFrontLink>

### <WFrontLink path="/apps/admin/src/hooks/app/useAppContentFull.ts">`useAppContentFull.ts`</WFrontLink>

- **功能**：读取路由 query 的 `full` 参数，切换应用布局为内容全屏。
- **使用场景**：需要全屏展示某个页面内容时。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppDark.ts">`useAppDark.ts`</WFrontLink>

- **功能**：封装暗色模式状态（`isDark` / `toggleDark`）。
- **使用场景**：切换亮 / 暗主题。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppEnv.ts">`useAppEnv.ts`</WFrontLink>

- **功能**：提供 `useAppEnvTitle` / `useAppEnvProxy` / `useAppEnvSeconds` / `useAppEnvSentry` 等环境配置读取。
- **使用场景**：按构建期 env 决定标题、代理、超时与 Sentry 配置。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppHijackF5.ts">`useAppHijackF5.ts`</WFrontLink>

- **功能**：拦截 F5 / 刷新，改用局部刷新。
- **使用场景**：避免整页刷新导致的状态丢失。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppIntro.ts">`useAppIntro.ts`</WFrontLink>

- **功能**：页面加载后延时展示应用引导。
- **使用场景**：新用户首次进入时介绍功能模块。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppResize.ts">`useAppResize.ts`</WFrontLink>

- **功能**：监听窗口尺寸变化，调整设备类型与菜单折叠状态。
- **使用场景**：响应式布局。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppTextSelection.ts">`useAppTextSelection.ts`</WFrontLink>

- **功能**：监听文本选择事件。
- **使用场景**：调试或处理用户选中文本的行为。

### <WFrontLink path="/apps/admin/src/hooks/app/useAppTitle.ts">`useAppTitle.ts`</WFrontLink>

- **功能**：按路由与文档可见性动态更新页面标题。
- **使用场景**：页面标题跟随当前菜单 / 文档状态。

## <WFrontLink path="/apps/admin/src/hooks/component">`hooks/component`</WFrontLink>

### <WFrontLink path="/apps/admin/src/hooks/component/useConfirm.ts">`useConfirm.ts`</WFrontLink>

- **功能**：封装确认对话框（`useAppDialog` / `useAppConfirm`）。
- **使用场景**：删除、提交等需要二次确认的操作。

### <WFrontLink path="/apps/admin/src/hooks/component/useCountdown.ts">`useCountdown.ts`</WFrontLink>

- **功能**：转出 `useCountdownStorage`（来自 `@walnut/ui-composite/hooks/useCountdown`），支持持久化倒计时。
- **使用场景**：验证码、活动倒计时。

### <WFrontLink path="/apps/admin/src/hooks/component/useDriver.ts">`useDriver.ts`</WFrontLink>

- **功能**：基于 driver.js 的多步骤引导。
- **使用场景**：新功能引导。

### <WFrontLink path="/apps/admin/src/hooks/component/useMessage.ts">`useMessage.ts`</WFrontLink>

- **功能**：封装消息提示（`useAppMessage` / `AppMsg` / `useAppMsgSuccess` 等）。
- **使用场景**：操作结果反馈。

### <WFrontLink path="/apps/admin/src/hooks/component/useNoti.ts">`useNoti.ts`</WFrontLink>

- **功能**：封装通知提示（`useAppNotification` / `AppNoti`）。
- **使用场景**：系统通知、重要提醒。

## <WFrontLink path="/apps/admin/src/hooks/core">`hooks/core`</WFrontLink>

### <WFrontLink path="/apps/admin/src/hooks/core/useDeptTree.ts">`useDeptTree.ts`</WFrontLink>

- **功能**：读取部门树并转换为表单 / 查询可用的选项。
- **使用场景**：角色数据权限、用户部门选择。

### <WFrontLink path="/apps/admin/src/hooks/core/useDict.ts">`useDict.ts`</WFrontLink>

- **功能**：提供字典数据查询（`getDictNameFromMap` / `getDictDataFromMap`）。
- **使用场景**：表单、表格、详情里按字典值展示标签。

### <WFrontLink path="/apps/admin/src/hooks/core/useRedirect.ts">`useRedirect.ts`</WFrontLink>

- **功能**：把当前路由 `replace` 到内置的 `/redirect/...` 路由。
- **使用场景**：需要经 `/redirect` 页中转（如刷新当前页）。

## <WFrontLink path="/apps/admin/src/hooks/web">`hooks/web`</WFrontLink>

### <WFrontLink path="/apps/admin/src/hooks/web/useMonitor.ts">`useMonitor.ts`</WFrontLink>

- **功能**：上报用户在线监控心跳（`sendUserMonitorBeacon` 等）。
- **使用场景**：在线用户与页面停留统计。

### <WFrontLink path="/apps/admin/src/hooks/web/useRouterParam.ts">`useRouterParam.ts`</WFrontLink>

- **功能**：读取 / 设置路径参数。
- **使用场景**：按路径参数渲染页面内容。

### <WFrontLink path="/apps/admin/src/hooks/web/useRouterQuery.ts">`useRouterQuery.ts`</WFrontLink>

- **功能**：读取 / 设置查询参数。
- **使用场景**：筛选、搜索条件与 URL 同步。

> 通用能力（`useDark` / `useBreakpoints` / `useIdle` 等）已统一收口到 `@walnut/client` 的
> composables 或直接使用 `@vueuse/core`，不再在 `apps/admin/src/hooks` 下维护一层薄包装。
