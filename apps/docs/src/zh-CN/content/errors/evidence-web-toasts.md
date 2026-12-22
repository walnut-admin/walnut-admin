---
docType: error-code
owner: auth
---

# Web toast 证据：32 个错误码的注入响应截图

> **定位**：Web+Desktop 共享 admin 构建下，走全局 `WMessage` toast 的 32 个生产码的逐码影像；是 [错误码影像归档](/content/errors/evidence#web-expansion) 的展开页。
> **读者**：前端 / 测试 / 评审。
> **证据级别**：全部 `source: injected-response`。`page.route` 只把真实 `POST /api/system/user/list` 的响应替换为 canonical 错误壳 `{data:null,code,msg,requestId}`（`msg` 取服务端 `zh_CN/response.json`），随后完全走应用自身 `request → @walnut/error-presentation → 全局 WMessage toast`。**响应壳是注入的，UI 链路真实；这不是服务端真实抛错，也不能当作对应守卫 / 业务分支已端到端触发的证据。**
> **采集**：`round13-media-recapture-web`（`apps/e2e/tests/media/round13-media-expansion.spec.ts`）；实际 toast 文案逐码记在 `capture-log-web-expansion.json` 的 `kind: ui-text`；媒体索引 item 为 `wd-toast-<code>`（`/media/round13/index.json`）。截图内 `/system/user` 表头为「角色数量」。

## 全部 32 码

| 码      | 实测 toast 文案                                                    | 影像（`source: injected-response`）                               |
| ------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `40000` | `请求参数错误`                                                     | ![toast 40000](/media/round13/web-desktop/errors/toast-40000.png) |
| `40001` | `数据已存在`                                                       | ![toast 40001](/media/round13/web-desktop/errors/toast-40001.png) |
| `40002` | `无效的资源ID`                                                     | ![toast 40002](/media/round13/web-desktop/errors/toast-40002.png) |
| `40003` | `配置已被他人修改，请刷新后重试`                                   | ![toast 40003](/media/round13/web-desktop/errors/toast-40003.png) |
| `40099` | `通用请求参数错误`                                                 | ![toast 40099](/media/round13/web-desktop/errors/toast-40099.png) |
| `40104` | `账号被禁止登录`                                                   | ![toast 40104](/media/round13/web-desktop/errors/toast-40104.png) |
| `40105` | `无访问权限`                                                       | ![toast 40105](/media/round13/web-desktop/errors/toast-40105.png) |
| `40106` | `无角色权限`                                                       | ![toast 40106](/media/round13/web-desktop/errors/toast-40106.png) |
| `40107` | `第三方认证失败`                                                   | ![toast 40107](/media/round13/web-desktop/errors/toast-40107.png) |
| `40108` | `系统已禁止注册`                                                   | ![toast 40108](/media/round13/web-desktop/errors/toast-40108.png) |
| `40122` | `当前登录入口不支持该客户端类型`                                   | ![toast 40122](/media/round13/web-desktop/errors/toast-40122.png) |
| `40128` | `签名登记校验失败，请重新获取挑战后重试`                           | ![toast 40128](/media/round13/web-desktop/errors/toast-40128.png) |
| `40131` | `微信登录凭证无效或已过期，请重新登录`                             | ![toast 40131](/media/round13/web-desktop/errors/toast-40131.png) |
| `40132` | `微信拒绝了本次登录，请稍后重试或联系客服`                         | ![toast 40132](/media/round13/web-desktop/errors/toast-40132.png) |
| `40133` | `微信或手机号绑定冲突，请按提示换绑或联系客服`                     | ![toast 40133](/media/round13/web-desktop/errors/toast-40133.png) |
| `40134` | `需要先完成手机号验证`                                             | ![toast 40134](/media/round13/web-desktop/errors/toast-40134.png) |
| `40135` | `登录票据已失效，请重新发起微信登录`                               | ![toast 40135](/media/round13/web-desktop/errors/toast-40135.png) |
| `40136` | `该手机号已用于管理端账号，请使用管理端或联系管理员`               | ![toast 40136](/media/round13/web-desktop/errors/toast-40136.png) |
| `40137` | `该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。` | ![toast 40137](/media/round13/web-desktop/errors/toast-40137.png) |
| `40300` | `禁止访问`                                                         | ![toast 40300](/media/round13/web-desktop/errors/toast-40300.png) |
| `40400` | `资源未找到`                                                       | ![toast 40400](/media/round13/web-desktop/errors/toast-40400.png) |
| `40401` | `数据未找到`                                                       | ![toast 40401](/media/round13/web-desktop/errors/toast-40401.png) |
| `40609` | `检测到可疑请求`                                                   | ![toast 40609](/media/round13/web-desktop/errors/toast-40609.png) |
| `40610` | `路径被拒绝`                                                       | ![toast 40610](/media/round13/web-desktop/errors/toast-40610.png) |
| `40667` | `风控服务不可用，请稍后重试`                                       | ![toast 40667](/media/round13/web-desktop/errors/toast-40667.png) |
| `42901` | `接口限流`                                                         | ![toast 42901](/media/round13/web-desktop/errors/toast-42901.png) |
| `50000` | `服务器内部错误`                                                   | ![toast 50000](/media/round13/web-desktop/errors/toast-50000.png) |
| `50001` | `数据库错误`                                                       | ![toast 50001](/media/round13/web-desktop/errors/toast-50001.png) |
| `50002` | `缓存错误`                                                         | ![toast 50002](/media/round13/web-desktop/errors/toast-50002.png) |
| `50300` | `服务不可用`                                                       | ![toast 50300](/media/round13/web-desktop/errors/toast-50300.png) |
| `50301` | `接口不可用`                                                       | ![toast 50301](/media/round13/web-desktop/errors/toast-50301.png) |
| `50302` | `依赖服务不可用`                                                   | ![toast 50302](/media/round13/web-desktop/errors/toast-50302.png) |

## 边界与不能证明的事

- **只证明 UI 呈现**：32 张图证明「应用收到该 `code` 的 canonical 错误壳后，`@walnut/error-presentation` 解析为 toast、文案取服务端 `msg`、全局 toast 正常显示」。不证明服务端会真实抛出该码，也不证明对应守卫分支已触发。
- **真实触发另见**：`40103`（OPAQUE 错口令，真实登录页 toast）、`40116` / `40117`（真实 CAP 弹窗）、`40118`（真实 LockGuard）等有 `real` 证据；`40099` / `40127` / `40128` 有 `real-tampered` 或 `real` 证据。入口见 [错误码影像归档](/content/errors/evidence) 与 [v3-only 错误码证据](/content/errors/evidence-v3)。`40103` 不在这 32 张 toast 图内。
- **注入的 stage 与真实变体**：本页 `40099` 是默认 stage 的注入文案「通用请求参数错误」；真实 `meta.stage=response-signature` 的 toast「响应完整性校验失败，请重试」见 [v3-only 错误码证据](/content/errors/evidence-v3)。`40128` 的注入文案与真实 `challenge_invalid` 文案一致；真实触发图同样在 v3 页。
- **仍是缺口的真实触发**：`40105` / `40106`（真实权限 / 角色拒绝）、`40122`（真实浏览器拒绝路径）、`40667`（风控降级）、`42901`（OPAQUE 登录限流）、`50301`（功能开关）等只有注入响应图或页面渲染图；服务端真实触发未采集，见 [四端证据缺口](/content/errors/evidence-native) 与 [未采集清单](/content/errors/evidence#gaps)。
- **不在此页的码**：`drill-only` 10 码不伪造 UI；`40129` 为 reserved、不产生；Web `none` / `console` 类静默码用网络序列或 probe 为证。
- **复跑**：在 `apps/e2e/` 执行 `E2E_MEDIA_CAPTURE=1` + `node scripts/run.ts --project=media tests/media/round13-media-expansion.spec.ts`；命令、环境与脱敏见 `/media/round13/README.md` 与 [证据与视频归档](/content/testing/evidence)。

## 相关

[错误码影像归档](/content/errors/evidence) ｜ [v3-only 错误码证据](/content/errors/evidence-v3) ｜ [四端证据缺口](/content/errors/evidence-native) ｜ [90 码 × 三套端矩阵](/content/errors/matrix) ｜ [错误码总览](/content/errors/) ｜ [测试总览](/content/testing/)
