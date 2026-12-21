## 0.4.0

### 新功能

- [`cc80f63`](https://github.com/walnut-admin/walnut-admin/commit/cc80f6363f99d560a00cd196d5d788ae813891a8) by @Zhaocl1997 **scripts** add db:auth-readiness production gate
- [`36fa10e`](https://github.com/walnut-admin/walnut-admin/commit/36fa10e8c8663d5284001fddbb5e55e3e27f9d62) by @Zhaocl1997 **miniapp** add R2-B sign-key recovery flow and reset gate
- [`43e8038`](https://github.com/walnut-admin/walnut-admin/commit/43e80380b00272037c4e97bbbee2f05394e5cc26) by @Zhaocl1997 **mobile-app** add R2-B sign-key recovery flow and reset gate
- [`c71a6ac`](https://github.com/walnut-admin/walnut-admin/commit/c71a6acb1059cb1df457a317581d16eb7a10394b) by @Zhaocl1997 **session-key-sdk** deliver P-256 v3 full-stack signing and Round12 validation
- [`5e674da`](https://github.com/walnut-admin/walnut-admin/commit/5e674da7f36ccd9a4d4ffb1ef2d6e8b98da5c7e1) by @Zhaocl1997 **server** response signing v3, SignGuard split and MFA login fix
- [`9d0257d`](https://github.com/walnut-admin/walnut-admin/commit/9d0257db1e5cc158af2649fdb69c9662c16ba983) by @Zhaocl1997 **sdk** split sign-sdk, move primitives to crypto-sdk, add device identity SDK core
- [`f73cfe6`](https://github.com/walnut-admin/walnut-admin/commit/f73cfe678d500f2f4288027e3ba10db3726714d6) by @Zhaocl1997 **server** remove signing legacy, integrate device SDK and add docs norms
- [`a9a48fd`](https://github.com/walnut-admin/walnut-admin/commit/a9a48fd9f1d39412c1a758fe7a47b3f61653c068) by @Zhaocl1997 **error-presentation** add 90-code presentation policy package
- [`6e9e1c1`](https://github.com/walnut-admin/walnut-admin/commit/6e9e1c1fe9849bc0ca11d5f3c87e1e7b2d623c7b) by @Zhaocl1997 **admin** integrate error presentation and device-block UX across three surfaces
- [`e610f26`](https://github.com/walnut-admin/walnut-admin/commit/e610f26191d37895a9a4d61504dcc52b30ed413b) by @Zhaocl1997 **docs** add error-code evidence archive and flow guides
- [`5a8baed`](https://github.com/walnut-admin/walnut-admin/commit/5a8baedc2c8f10d8847354a5a7986433156285e3) by @Zhaocl1997 **docs** expand error-code and auth-flow media coverage
- [`6d803fb`](https://github.com/walnut-admin/walnut-admin/commit/6d803fb2df59a2747abf25dd402ddf6a851e2533) by @Zhaocl1997 **docs** complete UI error-code evidence coverage
- [`415ec00`](https://github.com/walnut-admin/walnut-admin/commit/415ec00ac6c1fcb32422e505b01d3afe164eb34c) by @Zhaocl1997 **docs** add auth-flow evidence and recapture P3 screens
- [`452f51b`](https://github.com/walnut-admin/walnut-admin/commit/452f51b5aa2e37cd82ac1d366dd08289379e4d90) by @Zhaocl1997 **security** make request and response signing v3-only
- [`2dbec92`](https://github.com/walnut-admin/walnut-admin/commit/2dbec927d381658a82bd5c32b06446e8a9c180ca) by @Zhaocl1997 **security** complete v3-only migration, evidence and docs

### 修复

- [`0373d9d`](https://github.com/walnut-admin/walnut-admin/commit/0373d9d6532b960e531c1282dc3d8db48537d5ad) by @Zhaocl1997 **miniapp** sync v3 review fixes and Round12 validation formatting
- [`ba4a7c8`](https://github.com/walnut-admin/walnut-admin/commit/ba4a7c893b3fae75f4089ba12b25616b81009d19) by @Zhaocl1997 **ci** build sign-sdk and crypto-sdk dists before OpenAPI export
- [`28bcbe2`](https://github.com/walnut-admin/walnut-admin/commit/28bcbe2ea1c5b07a90eaf49b0e9c72d84b374f84) by @Zhaocl1997 **contract** refresh i18n type coverage for v3 error codes
- [`2403c1a`](https://github.com/walnut-admin/walnut-admin/commit/2403c1ad0e2b8fdb041d4e9e4b1037e1bd108c76) by @Zhaocl1997 **server** avoid object spread in map for oxlint
- [`da839b8`](https://github.com/walnut-admin/walnut-admin/commit/da839b8552a033d7211efd2433153f64971eeec7) by @Zhaocl1997 **contract** regenerate OpenAPI for MFA-free session-key status
- [`5cfcb40`](https://github.com/walnut-admin/walnut-admin/commit/5cfcb40fecc992573d278ce1737efa98da7c62db) by @Zhaocl1997 **tooling** avoid single-arg Array constructor in doc-norm gate
- [`3e9544c`](https://github.com/walnut-admin/walnut-admin/commit/3e9544ccd48cd71baab0ac04e2dbbfcc095e29a7) by @Zhaocl1997 **admin** skip signing for SignFree bootstrap endpoints
- [`b671c43`](https://github.com/walnut-admin/walnut-admin/commit/b671c43bc33975a8e2f65f694c49e19db7dfaf92) by @Zhaocl1997 **miniapp** disable identifier mangling for DevTools enhanced compile
- [`8befa88`](https://github.com/walnut-admin/walnut-admin/commit/8befa88457c136f1d8013e72cfdd7f71cc544e41) by @Zhaocl1997 **ci** build miniapp workspace dependencies for runtime job
- [`cf86984`](https://github.com/walnut-admin/walnut-admin/commit/cf86984d89c5ce60234925168ad84b811913ff08) by @Zhaocl1997 **e2e** declare automator dependency for media capture
- [`bdfbb98`](https://github.com/walnut-admin/walnut-admin/commit/bdfbb98089430f4f61243a4ac2d2dea2fbc96e45) by @Zhaocl1997 **server** allow native refresh origin for revoked token reasons
- [`2be2e9d`](https://github.com/walnut-admin/walnut-admin/commit/2be2e9d744f21bc6130047706384676a99601f86) by @Zhaocl1997 **ci** avoid backticks in advisory affected summary
- [`c1ca941`](https://github.com/walnut-admin/walnut-admin/commit/c1ca941586937ed055ea62672c9ed463bc68edfb) by @Zhaocl1997 **admin** seed roles count header and localize lock page copy
- [`57c853c`](https://github.com/walnut-admin/walnut-admin/commit/57c853cb6204ccedbbeadbd0a8e7ffdc1824ff70) by @Zhaocl1997 **admin** preserve session-end reason and heal first aes-key 40012
- [`ee441ca`](https://github.com/walnut-admin/walnut-admin/commit/ee441cac1e7e74650ff4c9b7fae4e492b83232cb) by @Zhaocl1997 **session-key** reconcile before 40125 heal across clients
- [`3a31cde`](https://github.com/walnut-admin/walnut-admin/commit/3a31cded258a02e93d79de0e5a12307686303d18) by @Zhaocl1997 **identity** avoid lost update in concurrent role switches
- [`fc50f5b`](https://github.com/walnut-admin/walnut-admin/commit/fc50f5bf896d19f9e8a8ff514158522fae79a723) by @Zhaocl1997 **server** adapt i18n types and dependency configs for Renovate bump
- [`fef4462`](https://github.com/walnut-admin/walnut-admin/commit/fef446268b4aff59ef38c4fb9f252c171c92fd39) by @Zhaocl1997 **scripts** satisfy new oxlint correctness rules

### 重构

- [`fcae7cf`](https://github.com/walnut-admin/walnut-admin/commit/fcae7cfc65d196141cb7e5a339ab68f8136b71d6) by @Zhaocl1997 **utils** drop v1 raw builder and move terminal auth copy

---
由 `pnpm release` 生成（v0.4.0）。