# Round5 截图图库资源映射（four-end-screenshot-gallery）

> 本目录是文档站页面 [`/content/monorepo/four-end-screenshot-gallery`](/content/monorepo/four-end-screenshot-gallery) 的静态图片。
> **VitePress 实际读取的是 `apps/docs/src/public/`**（`srcDir: 'src'` → `publicDir = src/public`）；`apps/docs/public/` 是仓库既有镜像，两份内容保持一致（本目录两处各一份）。
> 图片来自 gitignored 的真实回归证据（`verification-artifacts/2026-12-19-round3/**`、`verification-artifacts/2026-12-18-overnight/**`、`e2e/round4-*/**`），
> 精选 35 张、统一重编码（无损 PNG 去 metadata；2 张为脱敏 WebP）。原始证据不入库，复现/复核见对应报告。

## 处理说明（敏感）

- **W6 `web/web-cap.webp`**：原图 `e2e/round4-qr-album/screenshots/web-cap-on-load.png`（2560×1800）右上角带「只是一个演示」账号/口令浮层；文档版**整块马赛克该浮层**并缩放到 1600×1125。CAP 人机验证控件与登录卡片保留可读。原图留在 gitignored 证据目录。
- **M6 `mobile/mobile-photo-picker.webp`**：原图 `e2e/round4-qr-album/screenshots/07-photo-picker.png`（1080×2400）相册缩略图里有多张二维码（一次性 login ticket）；文档版**对二维码缩略图区域做马赛克**，Photo Picker 界面（标题 / Photos / Albums / Recent 提示）保留。
- 其余 33 张为原尺寸无损 PNG 重编码（Pillow `optimize=True`），不带 EXIF/PNG 文本块；未裁剪、未改像素。
- 文档里不出现口令 / TOTP secret / 动态码 / JWT / 原始 ticket；账号名（admin、Kaguya、a***n 等）与 demo 手机号（13800138000）属测试数据；短码是已消费/过期 intent 的一次性匹配码。

## 文件 → 来源映射

### web（10 张）

| 图号 | 文档站路径 (`/media/round5/…`)     | 原图（gitignored）                                                                                    | 原图尺寸  | 输出尺寸  | 大小   | 处理      |
| ---- | ---------------------------------- | ----------------------------------------------------------------------------------------------------- | --------- | --------- | ------ | --------- |
| W1   | `web/web-login.png`                | `verification-artifacts/2026-12-19-round3/e2e/final-web/screenshots/reg-admin-01-login.png`           | 1440×900  | 1440×900  | 435 KB | 无损 PNG  |
| W2   | `web/web-mfa-method.png`           | `verification-artifacts/2026-12-19-round3/e2e/final-web/screenshots/reg-admin-03-mfa-method.png`      | 1440×900  | 1440×900  | 29 KB  | 无损 PNG  |
| W3   | `web/web-home.png`                 | `verification-artifacts/2026-12-19-round3/e2e/final-web/screenshots/reg-admin-04-home.png`            | 1440×900  | 1440×900  | 101 KB | 无损 PNG  |
| W4   | `web/web-policy-catalog.png`       | `verification-artifacts/2026-12-19-round3/e2e/final-web/screenshots/reg-admin-05-policy-catalog.png`  | 1440×900  | 1440×900  | 144 KB | 无损 PNG  |
| W5   | `web/web-policy-modes.png`         | `verification-artifacts/2026-12-19-round3/e2e/final-web/screenshots/reg-admin-06-policy-modes.png`    | 1440×900  | 1440×900  | 116 KB | 无损 PNG  |
| W6   | `web/web-cap.webp`                 | `e2e/round4-qr-album/screenshots/web-cap-on-load.png`                                                 | 2560×1800 | 1600×1125 | 168 KB | 脱敏 WebP |
| W7   | `web/web-40122-toast.png`          | `verification-artifacts/2026-12-19-round3/e2e/round4-boundary/screenshots/r4-40122-02-toast.png`      | 1440×900  | 1440×900  | 110 KB | 无损 PNG  |
| W8   | `web/web-40011-after-save.png`     | `verification-artifacts/2026-12-19-round3/e2e/round4-boundary/screenshots/r4-40011-04-after-save.png` | 1440×900  | 1440×900  | 63 KB  | 无损 PNG  |
| W9   | `web/web-multitab-40102-tab-a.png` | `verification-artifacts/2026-12-19-round3/e2e/round4-boundary/screenshots/r4-mt-07-final-tabA.png`    | 1440×900  | 1440×900  | 113 KB | 无损 PNG  |
| W10  | `web/web-multitab-40102-tab-b.png` | `verification-artifacts/2026-12-19-round3/e2e/round4-boundary/screenshots/r4-mt-08-final-tabB.png`    | 1440×900  | 1440×900  | 98 KB  | 无损 PNG  |

### desktop（5 张）

| 图号 | 文档站路径 (`/media/round5/…`)       | 原图（gitignored）                                                                                    | 原图尺寸 | 输出尺寸 | 大小   | 处理     |
| ---- | ------------------------------------ | ----------------------------------------------------------------------------------------------------- | -------- | -------- | ------ | -------- |
| D1   | `desktop/desktop-login.png`          | `verification-artifacts/2026-12-19-round3/e2e/final-desktop/screenshots/01-login-page.png`            | 1264×735 | 1264×735 | 162 KB | 无损 PNG |
| D2   | `desktop/desktop-mfa-verified.png`   | `verification-artifacts/2026-12-19-round3/e2e/final-desktop/screenshots/03-mfa-verified-card.png`     | 1264×735 | 1264×735 | 24 KB  | 无损 PNG |
| D3   | `desktop/desktop-home.png`           | `verification-artifacts/2026-12-19-round3/e2e/final-desktop/screenshots/04-home.png`                  | 1264×735 | 1264×735 | 83 KB  | 无损 PNG |
| D4   | `desktop/desktop-policy-catalog.png` | `verification-artifacts/2026-12-19-round3/e2e/final-desktop/screenshots/05-policy-center-catalog.png` | 1264×735 | 1264×735 | 108 KB | 无损 PNG |
| D5   | `desktop/desktop-policy-modes.png`   | `verification-artifacts/2026-12-19-round3/e2e/final-desktop/screenshots/06-policy-center-modes.png`   | 1264×735 | 1264×735 | 100 KB | 无损 PNG |

### miniapp（5 张）

| 图号 | 文档站路径 (`/media/round5/…`)    | 原图（gitignored）                                                                                        | 原图尺寸 | 输出尺寸 | 大小  | 处理     |
| ---- | --------------------------------- | --------------------------------------------------------------------------------------------------------- | -------- | -------- | ----- | -------- |
| MP1  | `miniapp/miniapp-login.png`       | `verification-artifacts/2026-12-19-round3/e2e/final-miniapp/screenshots/01-login.png`                     | 149×321  | 149×321  | 11 KB | 无损 PNG |
| MP2  | `miniapp/miniapp-home.png`        | `verification-artifacts/2026-12-19-round3/e2e/final-miniapp/screenshots/03-home.png`                      | 149×321  | 149×321  | 10 KB | 无损 PNG |
| MP3  | `miniapp/miniapp-profile.png`     | `verification-artifacts/2026-12-19-round3/e2e/final-miniapp/screenshots/04-profile.png`                   | 149×321  | 149×321  | 10 KB | 无损 PNG |
| MP4  | `miniapp/miniapp-qr-confirm.png`  | `verification-artifacts/2026-12-19-round3/e2e/final-miniapp/screenshots/12-pass1-miniapp-qr-confirm.png`  | 149×321  | 149×321  | 19 KB | 无损 PNG |
| MP5  | `miniapp/miniapp-qr-approved.png` | `verification-artifacts/2026-12-19-round3/e2e/final-miniapp/screenshots/13-pass1-miniapp-qr-approved.png` | 149×321  | 149×321  | 8 KB  | 无损 PNG |

### mobile（9 张）

| 图号 | 文档站路径 (`/media/round5/…`)     | 原图（gitignored）                                                                            | 原图尺寸  | 输出尺寸  | 大小   | 处理      |
| ---- | ---------------------------------- | --------------------------------------------------------------------------------------------- | --------- | --------- | ------ | --------- |
| M1   | `mobile/mobile-login.png`          | `e2e/round4-final-mobile/run-cold/screenshots/01-login-page.png`                              | 1080×2400 | 1080×2400 | 107 KB | 无损 PNG  |
| M2   | `mobile/mobile-mfa.png`            | `e2e/round4-final-mobile/run-cold/screenshots/04-mfa-step.png`                                | 1080×2400 | 1080×2400 | 127 KB | 无损 PNG  |
| M3   | `mobile/mobile-home.png`           | `e2e/round4-final-mobile/run-cold/screenshots/05-home-after-mfa.png`                          | 1080×2400 | 1080×2400 | 102 KB | 无损 PNG  |
| M4   | `mobile/mobile-profile.png`        | `e2e/round4-final-mobile/run-cold/screenshots/06-profile-loaded.png`                          | 1080×2400 | 1080×2400 | 191 KB | 无损 PNG  |
| M5   | `mobile/mobile-signed-out.png`     | `e2e/round4-final-mobile/run-cold/screenshots/11-signed-out.png`                              | 1080×2400 | 1080×2400 | 107 KB | 无损 PNG  |
| M6   | `mobile/mobile-photo-picker.webp`  | `e2e/round4-qr-album/screenshots/07-photo-picker.png`                                         | 1080×2400 | 1080×2400 | 42 KB  | 脱敏 WebP |
| M7   | `mobile/mobile-scan-confirm.png`   | `e2e/round4-qr-album/screenshots/08-scan-confirm.png`                                         | 1080×2400 | 1080×2400 | 189 KB | 无损 PNG  |
| M8   | `mobile/mobile-scan-approved.png`  | `e2e/round4-qr-album/screenshots/09-scan-approved.png`                                        | 1080×2400 | 1080×2400 | 113 KB | 无损 PNG  |
| M9   | `mobile/mobile-biometric-lock.png` | `verification-artifacts/2026-12-19-round3/biometric-poc/screenshots/33-lock-after-cancel.png` | 1080×2400 | 1080×2400 | 255 KB | 无损 PNG  |

### passkey（2 张）

| 图号 | 文档站路径 (`/media/round5/…`)     | 原图（gitignored）                                                                                             | 原图尺寸 | 输出尺寸 | 大小  | 处理     |
| ---- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------- | -------- | ----- | -------- |
| PK1  | `passkey/passkey-bind-success.png` | `verification-artifacts/2026-12-18-overnight/e2e/round2-webauthn/screenshots/06-webauthn-bind-success.png`     | 1440×900 | 1440×900 | 61 KB | 无损 PNG |
| PK2  | `passkey/passkey-mfa-methods.png`  | `verification-artifacts/2026-12-18-overnight/e2e/round2-webauthn/screenshots/08-mfa-methods-with-webauthn.png` | 1440×900 | 1440×900 | 37 KB | 无损 PNG |

### crossend（4 张）

| 图号 | 文档站路径 (`/media/round5/…`)         | 原图（gitignored）                                                | 原图尺寸 | 输出尺寸 | 大小   | 处理     |
| ---- | -------------------------------------- | ----------------------------------------------------------------- | -------- | -------- | ------ | -------- |
| X1   | `crossend/crossend-web-entry.png`      | `e2e/round4-crossend/screenshots/10-web-auth-entry.png`           | 1424×789 | 1424×789 | 190 KB | 无损 PNG |
| X2   | `crossend/crossend-native-confirm.png` | `e2e/round4-crossend/screenshots/05b-native-device-confirm.png`   | 572×262  | 572×262  | 14 KB  | 无损 PNG |
| X3   | `crossend/crossend-web-home.png`       | `e2e/round4-crossend/screenshots/12-web-home-after-oneclick.png`  | 1424×789 | 1424×789 | 102 KB | 无损 PNG |
| X4   | `crossend/crossend-desktop-home.png`   | `e2e/round4-crossend/screenshots/15-desktop-home-after-remfa.png` | 1264×735 | 1264×735 | 90 KB  | 无损 PNG |

合计 **35 张 / 3745565 B（约 3.57 MB，单份）**；`apps/docs/public/` 与 `apps/docs/src/public/` 各一份（合计约 7.14 MB）。

## 校验

- 敏感扫描与体积明细：`verification-artifacts/2026-12-19-round5/reports/docs-gallery.md`（ignored 报告）。
- 文档站门禁：`lint:docs-refs`、`lint:adr`、`lint:doc-ts`、`lint:doc-budget`、`build:docs`、`oxfmt --check`、`git diff --check`。
- 图片尺寸/哈希/原图哈希见 `verification-artifacts/2026-12-19-round5/scripts/docs-gallery/manifest.json`（ignored 脚本目录，本 README 由该 manifest 生成）。
