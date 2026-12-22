# ADR-0005: JIT for Frontend-Only, CJS Build for Shared Packages

**Date:** 2026-07-28
**Status:** Accepted

> **Partially superseded by:** [ADR 0031](./0031-rust-toolchain-migration.md) 与 [ADR 0033](./0033-server-esm-migration.md)
> ——「共享包 `vite build`（CJS）」已是历史形态：共享包现由 `tsdown` 同批产出 ESM + CJS 双格式
> （`dist/*.js` / `*.cjs`），server 全面 ESM 后 `"import"` 也指向 dist 产物；`@walnut/axios` 已更名
> `@walnut/http` 并上收 platform-any（ADR 0041）。**「前端 only 包 JIT（源码直消费）、共享包必须
> 产出 dist」的分工仍有效**；exports 与构建细节以 ADR 0002 / 0031 / 0033 为准。

## Context

The monorepo has two categories of packages:

| Category          | Consumers          | Example                             |
| ----------------- | ------------------ | ----------------------------------- |
| **Shared**        | Frontend + Backend | `@walnut/contract`, `@walnut/utils` |
| **Frontend-only** | Admin SPA only     | `@walnut/client`, `@walnut/axios`   |

For shared packages, the backend (CJS, SWC) needs build artifacts. For frontend-only packages, Vite handles TypeScript natively.

## Decision

| Package            | Build              | Frontend Resolution | Backend Resolution   |
| ------------------ | ------------------ | ------------------- | -------------------- |
| `@walnut/contract` | `vite build` (CJS) | `"source"` → raw TS | `"require"` → `.cjs` |
| `@walnut/utils`    | `vite build` (CJS) | `"source"` → raw TS | `"require"` → `.cjs` |
| `@walnut/client`   | No build (`echo`)  | JIT → raw TS        | N/A                  |
| `@walnut/axios`    | No build (`echo`)  | JIT → raw TS        | N/A                  |

**JIT (Just-In-Time) pattern**: `exports` points to `.ts` source files. Vite resolves and bundles them directly. Zero build latency. Turborepo recommends this for frontend-only packages.

**CJS build pattern**: Vite builds CJS to `dist/*.cjs`. Backend resolves via tsconfig path aliases (for dev) or pnpm workspace resolution (for prod, via `"require"` condition).

## Alternatives considered

- **Use JIT source exports for every package, including the shared ones** —— the backend is CJS/SWC and needs real build artifacts to resolve `require`.

## Consequences

- `@walnut/contract` and `@walnut/utils` have a build step (`vite build`). Must run before backend dev/build.
- `@walnut/client` and `@walnut/axios` have no build step. Instant HMR.
- `turbo.json` `build` task has `dependsOn: ["^build"]` so shared packages build before consumers.
