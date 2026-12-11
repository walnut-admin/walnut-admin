/**
 * Secondary Authentication Business Component
 *
 * Provides unified secondary authentication flow for sensitive operations.
 * Supports SMS, Email, TOTP, and WebAuthn methods.
 *
 * Two modes:
 * - 'verify': User already has bound method, just verify (e.g., sensitive operation confirmation)
 * - 'bind': User needs to bind method first (e.g., first-time phone binding)
 */

import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

export default createOptimisticAsyncComponent(() => import('./index.vue'))
