# 锁屏（AppLock）

应用级锁屏组件与 `/lock` 锁屏页。锁屏状态由 `apps/admin/src/store/modules/app/app-lock.ts` 的 `useAppStoreLock()` 维护；Header 通过锁图标触发，`/lock` 路由指向 `AppLock/lock.vue`。

:::info
无需引入，可直接使用
:::

## 路径

| 内容                                | 路径                                                  |
| ----------------------------------- | ----------------------------------------------------- |
| 触发入口 `AppLock`（Header 锁图标） | `apps/admin/src/components/App/AppLock/index.vue`     |
| 锁屏页 `Lock`（桌面 / 移动布局）    | `apps/admin/src/components/App/AppLock/lock.vue`      |
| 模式副作用 `useAppLock`             | `apps/admin/src/components/App/AppLock/useAppLock.ts` |
| 锁屏状态 store                      | `apps/admin/src/store/modules/app/app-lock.ts`        |
| `/lock` 路由                        | `apps/admin/src/router/routes/mainout.ts`             |
| 锁屏接口封装                        | `apps/admin/src/api/system/user_lock.ts`              |

## 用法与行为

- **手动锁屏**：点击 Header 的锁图标（`data-testid="lock-trigger"`），调用 `appStoreLock.lock(currentRoute)`，记录当前路由并跳转 `/lock`。
- **锁屏模式**：`lockMode` 取 `default` / `idle` / `security`（`LockModeConst`）。`default` 免密解锁；`idle` / `security` 由 `useAppLock()` 监听空闲、页面离开或隐藏并自动锁屏。
- **解锁面板**：`UnlockPanel` 在 `default` / `idle` 下显示免密解锁按钮（`UnlockButton`）；`security` 下显示锁屏密码面板，失败时留在锁屏页展示错误与 `retryAfterSec` 倒计时。
- **忘记锁屏密码**：`security` 面板可切换到登录口令 OPAQUE 兜底（`verifyStartAPI` / `verifyFinishAPI`），验证通过就地解锁、不签发 token。
- **跨端锁定**：监听 `AppSocketEvents.LOCK` / `UNLOCK` 执行 `lockFromSocket` / `unlockFromSocket`。

## Props / 事件

`AppLock` 与 `Lock` 均无对外 props / emits；锁屏状态经 Pinia store 与路由交互。E2E 使用 `data-testid="lock-trigger"`（入口）与 `data-testid="lock-page"`（锁屏容器）。

## 相关接口

| 方法    | 路径                              | 说明                                            |
| ------- | --------------------------------- | ----------------------------------------------- |
| `GET`   | `/system/user/lock/read`          | 读取锁屏状态与偏好                              |
| `PATCH` | `/system/user/lock`               | 锁屏并记录 `lockRoute`                          |
| `PATCH` | `/system/user/lock/unlock`        | 解锁当前设备（`security` 模式传 `lockPwdHash`） |
| `POST`  | `/system/user/lock/verify/start`  | 忘记密码兜底 OPAQUE 第一步                      |
| `POST`  | `/system/user/lock/verify/finish` | 忘记密码兜底 OPAQUE 第二步                      |
