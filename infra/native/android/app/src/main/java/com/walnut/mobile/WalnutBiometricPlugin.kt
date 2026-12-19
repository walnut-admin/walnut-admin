package com.walnut.mobile

import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import javax.crypto.Cipher

/**
 * Capacitor app-local 插件 `WalnutBiometric`：L1 本机指纹锁（BiometricPrompt + CryptoObject）。
 *
 * 对外方法（全部 resolve 一个带 `ok` 的结果对象，不把内部异常文本 / 密钥材料交给 JS）：
 * - `status()` → 协议版本、canAuthenticate(BIOMETRIC_STRONG)、设备安全锁屏、enabled/vault/key、
 *   进程内 unlocked 标记、reason；
 * - `enable()` → 随机 32B token + auth-bound AES-256-GCM key，BiometricPrompt(CryptoObject) 加密后落盘；
 * - `verify()` → BiometricPrompt(CryptoObject) 解封 + 常量时间 verifier 校验；**不返回 token**；
 * - `disable()` / `reset()` → 清 prefs + 删 key alias（幂等 best effort；不要求先过指纹，
 *   以免 lockout / 指纹不可用时无法解除锁）；
 * - `lock()` → 仅清进程内 unlocked 标记（UI 门禁由 JS 状态机负责）；
 * - `openEnrollmentSettings()` → 跳系统录入指纹页（无硬件时不调用）。
 *
 * 并发：所有状态迁移在 `lock` 上串行；同一时刻只允许一个系统 prompt（否则 `BUSY`）。
 * prompt 必须在 UI 线程创建 / 发起；回调在主线程，完成后在锁内一次性收口（resolve 一次）。
 * 失败 reason 见 `apps/mobile-app/src/native/biometric.ts`；不打印任何 token / 密文 / 凭据。
 */
@CapacitorPlugin(name = "WalnutBiometric")
class WalnutBiometricPlugin : Plugin() {
    companion object {
        const val PROTOCOL_VERSION = 1
        private const val MIN_API = Build.VERSION_CODES.P
        private const val LOG_TAG = "WalnutBiometric"
        private const val PROMPT_START_RETRY_MS = 150L
        private const val PROMPT_START_MAX_RETRIES = 40
    }

    private enum class Mode {
        ENABLE,
        VERIFY,
    }

    private class PendingPrompt(
        val call: PluginCall,
        val mode: Mode,
        val enrollment: BiometricVault.Enrollment? = null,
        val verification: BiometricVault.Verification? = null,
    ) {
        var prompt: BiometricPrompt? = null
    }

    private val lock = Any()
    private val vault: BiometricVault by lazy { BiometricVault(context.applicationContext) }
    private var pending: PendingPrompt? = null
    private var unlockedMarker = false
    private var destroyed = false

    // ---------------------------------------------------------------------------------------------
    // Capacitor methods
    // ---------------------------------------------------------------------------------------------

    @PluginMethod
    fun status(call: PluginCall) {
        val result =
            try {
                synchronized(lock) { buildStatus() }
            } catch (_: Throwable) {
                // 状态探测失败不应让 App 白屏：返回 unavailable，由 JS 走“无指纹锁”的普通登录流程。
                unavailableStatus()
            }
        call.resolve(result)
    }

    @PluginMethod
    fun enable(call: PluginCall) {
        synchronized(lock) {
            if (destroyed) {
                call.resolve(failure("ACTIVITY_UNAVAILABLE"))
                return
            }
            if (pending != null) {
                call.resolve(failure("BUSY"))
                return
            }

            enablePrecondition()?.let { reason ->
                call.resolve(failure(reason))
                return
            }

            if (vault.isEnabled()) {
                // 幂等：已开启时不再弹 prompt / 不重生成令牌（避免旧密文被换 key 弄坏）。
                unlockedMarker = true
                call.resolve(JSObject().put("ok", true).put("alreadyEnabled", true).put("unlocked", true))
                return
            }

            // 有 enabled 标记但没有完整 vault 属于坏状态：开新锁前先清干净。
            if (vault.enabledFlag()) {
                vault.disable()
            }

            val enrollment =
                try {
                    vault.prepareEnrollment()
                } catch (error: BiometricVaultException) {
                    call.resolve(failure(error.reason))
                    return
                } catch (_: Throwable) {
                    call.resolve(failure("FAILED"))
                    return
                }

            val activity = currentActivity()
            if (activity == null) {
                vault.abortEnrollment()
                call.resolve(failure("ACTIVITY_UNAVAILABLE"))
                return
            }

            val state = PendingPrompt(call, Mode.ENABLE, enrollment = enrollment)
            pending = state
            showPrompt(activity, state)
        }
    }

    @PluginMethod
    fun verify(call: PluginCall) {
        synchronized(lock) {
            if (destroyed) {
                call.resolve(failure("ACTIVITY_UNAVAILABLE"))
                return
            }
            if (pending != null) {
                call.resolve(failure("BUSY"))
                return
            }
            if (!vault.enabledFlag()) {
                call.resolve(failure("NOT_ENABLED"))
                return
            }
            if (!vault.isEnabled()) {
                // enabled 标记在但密文 / verifier 缺失：清掉坏状态，只能回退完整登录。
                vault.disable()
                unlockedMarker = false
                call.resolve(failure("INVALIDATED"))
                return
            }

            verifyPrecondition()?.let { reason ->
                call.resolve(failure(reason))
                return
            }

            val verification =
                try {
                    vault.prepareVerification()
                } catch (error: BiometricVaultException) {
                    call.resolve(failure(error.reason))
                    return
                } catch (_: Throwable) {
                    call.resolve(failure("FAILED"))
                    return
                }

            val activity = currentActivity()
            if (activity == null) {
                call.resolve(failure("ACTIVITY_UNAVAILABLE"))
                return
            }

            val state = PendingPrompt(call, Mode.VERIFY, verification = verification)
            pending = state
            showPrompt(activity, state)
        }
    }

    @PluginMethod
    fun disable(call: PluginCall) {
        synchronized(lock) {
            cancelPendingLocked("CANCELLED")
            val keyDeleted = vault.disable()
            unlockedMarker = false
            call.resolve(
                JSObject()
                    .put("ok", true)
                    .put("keyDeleted", keyDeleted)
                    .put("unlocked", false),
            )
        }
    }

    /** 登出 / 会话失效 / 恢复收口时调用：不弹窗、best effort 清空全部本机指纹锁状态。 */
    @PluginMethod
    fun reset(call: PluginCall) {
        synchronized(lock) {
            cancelPendingLocked("CANCELLED")
            val keyDeleted = vault.disable()
            unlockedMarker = false
            call.resolve(JSObject().put("ok", true).put("keyDeleted", keyDeleted).put("unlocked", false))
        }
    }

    /** 仅清进程内 unlocked 标记；不弹窗、不删 vault。JS 状态机在后台超时 / 手动锁定时调用。 */
    @PluginMethod
    fun lock(call: PluginCall) {
        synchronized(lock) {
            unlockedMarker = false
            call.resolve(JSObject().put("ok", true).put("unlocked", false))
        }
    }

    @PluginMethod
    fun openEnrollmentSettings(call: PluginCall) {
        val activity = currentActivity()
        if (activity == null) {
            call.resolve(failure("ACTIVITY_UNAVAILABLE").put("opened", false))
            return
        }

        try {
            val intent =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Intent(Settings.ACTION_BIOMETRIC_ENROLL)
                        .putExtra(
                            Settings.EXTRA_BIOMETRIC_AUTHENTICATORS_ALLOWED,
                            BiometricManager.Authenticators.BIOMETRIC_STRONG,
                        )
                } else {
                    Intent(Settings.ACTION_SECURITY_SETTINGS)
                }
            activity.startActivity(intent)
            call.resolve(JSObject().put("ok", true).put("opened", true))
        } catch (_: ActivityNotFoundException) {
            call.resolve(failure("FAILED").put("opened", false))
        } catch (_: Throwable) {
            call.resolve(failure("FAILED").put("opened", false))
        }
    }

    override fun handleOnDestroy() {
        synchronized(lock) {
            destroyed = true
            cancelPendingLocked("CANCELLED")
            unlockedMarker = false
        }
        super.handleOnDestroy()
    }

    // ---------------------------------------------------------------------------------------------
    // Status / preconditions
    // ---------------------------------------------------------------------------------------------

    private fun buildStatus(): JSObject {
        val apiLevel = Build.VERSION.SDK_INT
        val deviceSecure = readDeviceSecure()
        var supported = false
        var enrolled = false
        var reason: String? = null

        if (apiLevel < MIN_API) {
            reason = "UNSUPPORTED_API"
        } else {
            when (canAuthenticateStrong()) {
                BiometricManager.BIOMETRIC_SUCCESS -> {
                    supported = true
                    enrolled = true
                }
                BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> reason = "NO_HARDWARE"
                BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> {
                    supported = true
                    reason = "NONE_ENROLLED"
                }
                BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> {
                    supported = true
                    reason = "HW_UNAVAILABLE"
                }
                BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> {
                    supported = true
                    reason = "SECURITY_UPDATE_REQUIRED"
                }
                BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> reason = "UNSUPPORTED"
                else -> reason = "UNKNOWN"
            }
        }
        if (reason == null && !deviceSecure) {
            reason = "DEVICE_NOT_SECURE"
        }

        val enabled = vault.isEnabled()
        if (!enabled) {
            unlockedMarker = false
        }
        val unlocked = enabled && unlockedMarker

        return JSObject()
            .put("protocolVersion", PROTOCOL_VERSION)
            .put("apiLevel", apiLevel)
            .put("supported", supported)
            .put("enrolled", enrolled)
            .put("deviceSecure", deviceSecure)
            .put("enabled", enabled)
            .put("hasVault", vault.hasVault())
            .put("hasKey", vault.hasKey())
            .put("unlocked", unlocked)
            .put("locked", enabled && !unlocked)
            .put("reason", reason ?: JSONObject.NULL)
    }

    private fun unavailableStatus(): JSObject =
        JSObject()
            .put("protocolVersion", PROTOCOL_VERSION)
            .put("apiLevel", Build.VERSION.SDK_INT)
            .put("supported", false)
            .put("enrolled", false)
            .put("deviceSecure", false)
            .put("enabled", false)
            .put("hasVault", false)
            .put("hasKey", false)
            .put("unlocked", false)
            .put("locked", false)
            .put("reason", "UNKNOWN")

    private fun enablePrecondition(): String? {
        if (Build.VERSION.SDK_INT < MIN_API) return "UNSUPPORTED_API"
        if (!readDeviceSecure()) return "DEVICE_NOT_SECURE"
        return when (canAuthenticateStrong()) {
            BiometricManager.BIOMETRIC_SUCCESS -> null
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "NO_HARDWARE"
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "NONE_ENROLLED"
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "HW_UNAVAILABLE"
            BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "SECURITY_UPDATE_REQUIRED"
            BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> "UNSUPPORTED"
            else -> "UNKNOWN"
        }
    }

    /** 返回非 null 表示不能弹 prompt；永久不可用的情形顺手清掉已失效的 vault。 */
    private fun verifyPrecondition(): String? {
        if (Build.VERSION.SDK_INT < MIN_API) {
            wipeAndInvalidate()
            return "INVALIDATED"
        }
        if (!readDeviceSecure()) {
            // 安全锁屏被移除 → auth-bound key 不可再用（等价 key 永久失效）。
            wipeAndInvalidate()
            return "INVALIDATED"
        }
        return when (canAuthenticateStrong()) {
            BiometricManager.BIOMETRIC_SUCCESS -> null
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> {
                // 全部指纹被移除：旧 key 无法再授权，按失效处理。
                wipeAndInvalidate()
                "INVALIDATED"
            }
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> {
                wipeAndInvalidate()
                "INVALIDATED"
            }
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "HW_UNAVAILABLE"
            BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "SECURITY_UPDATE_REQUIRED"
            BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> {
                wipeAndInvalidate()
                "INVALIDATED"
            }
            else -> "FAILED"
        }
    }

    private fun wipeAndInvalidate() {
        vault.disable()
        unlockedMarker = false
    }

    private fun canAuthenticateStrong(): Int =
        try {
            BiometricManager.from(context)
                .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        } catch (_: Throwable) {
            BiometricManager.BIOMETRIC_STATUS_UNKNOWN
        }

    private fun readDeviceSecure(): Boolean =
        try {
            val keyguard = context.getSystemService(KeyguardManager::class.java)
            keyguard?.isDeviceSecure == true
        } catch (_: Throwable) {
            false
        }

    private fun currentActivity(): FragmentActivity? {
        val current = this.activity ?: return null
        if (current.isFinishing || current.isDestroyed) return null
        return current
    }

    // ---------------------------------------------------------------------------------------------
    // BiometricPrompt lifecycle
    // ---------------------------------------------------------------------------------------------

    private fun showPrompt(activity: FragmentActivity, state: PendingPrompt) {
        val cipher = state.enrollment?.cipher ?: state.verification?.cipher
        if (cipher == null) {
            finishPrompt(state, failure("FAILED"))
            return
        }

        val promptInfo =
            try {
                BiometricPrompt.PromptInfo.Builder()
                    .setTitle(context.getString(R.string.biometric_prompt_title))
                    .setSubtitle(context.getString(R.string.biometric_prompt_subtitle))
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .setNegativeButtonText(context.getString(R.string.biometric_prompt_negative))
                    .setConfirmationRequired(false)
                    .build()
            } catch (_: Throwable) {
                finishPrompt(state, failure("FAILED"))
                return
            }

        val callback =
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    handleSuccess(state, result.cryptoObject?.cipher)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    handleError(state, errorCode)
                }

                override fun onAuthenticationFailed() {
                    // 单次指纹不匹配：系统提示仍可重试，不回调 JS、不改变状态，避免误判为终态。
                }
            }

        val handler = Handler(Looper.getMainLooper())

        // 回前台时 appStateChange / visibilitychange 可能早于 Activity 真正 resume：此时 FragmentManager
        // 仍 isStateSaved，androidx BiometricPrompt 会只打一条 E 日志并静默不回调（verify 永久卡住）。
        // 这里在 UI 线程上等状态恢复再发起（最多 ~6s），超时按 ACTIVITY_UNAVAILABLE 收口，JS 留在锁屏可重试。
        fun tryAuthenticate(attempt: Int) {
            if (pending !== state) return
            if (activity.isFinishing || activity.isDestroyed) {
                finishPrompt(state, failure("ACTIVITY_UNAVAILABLE"))
                return
            }
            if (activity.supportFragmentManager.isStateSaved) {
                if (attempt >= PROMPT_START_MAX_RETRIES) {
                    Log.w(LOG_TAG, "BiometricPrompt not started: FragmentManager state still saved")
                    finishPrompt(state, failure("ACTIVITY_UNAVAILABLE"))
                    return
                }
                handler.postDelayed({ tryAuthenticate(attempt + 1) }, PROMPT_START_RETRY_MS)
                return
            }
            try {
                val prompt =
                    BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
                var stale = false
                synchronized(lock) {
                    if (pending !== state) {
                        stale = true
                    } else {
                        state.prompt = prompt
                    }
                }
                if (stale) return
                prompt.authenticate(promptInfo, BiometricPrompt.CryptoObject(cipher))
            } catch (error: Throwable) {
                Log.w(LOG_TAG, "showPrompt authenticate failed: ${error.javaClass.simpleName}: ${error.message}")
                finishPrompt(state, failure("FAILED"))
            }
        }

        try {
            activity.runOnUiThread { tryAuthenticate(0) }
        } catch (_: Throwable) {
            Log.w(LOG_TAG, "showPrompt runOnUiThread failed")
            finishPrompt(state, failure("FAILED"))
        }
    }

    private fun handleSuccess(state: PendingPrompt, cipherFromCallback: Cipher?) {
        Log.i(LOG_TAG, "onAuthenticationSucceeded: callbackCipher=$cipherFromCallback mode=${state.mode}")
        val result =
            try {
                when (state.mode) {
                    Mode.ENABLE -> {
                        val enrollment =
                            state.enrollment
                                ?: throw BiometricVaultException("FAILED", "missing enrollment state")
                        vault.completeEnrollment(enrollment, cipherFromCallback)
                        JSObject().put("ok", true).put("unlocked", true)
                    }
                    Mode.VERIFY -> {
                        val verification =
                            state.verification
                                ?: throw BiometricVaultException("FAILED", "missing verification state")
                        vault.completeVerification(verification, cipherFromCallback)
                        JSObject().put("ok", true).put("unlocked", true)
                    }
                }
            } catch (error: BiometricVaultException) {
                failure(error.reason)
            } catch (error: Throwable) {
                Log.w(LOG_TAG, "handleSuccess failed: ${error.javaClass.simpleName}: ${error.message}")
                failure("FAILED")
            }
        finishPrompt(state, result)
    }

    private fun handleError(state: PendingPrompt, errorCode: Int) {
        var reason = mapPromptError(errorCode)
        Log.w(LOG_TAG, "BiometricPrompt error code=$errorCode mapped=$reason mode=${state.mode}")
        if (state.mode == Mode.VERIFY) {
            when (reason) {
                // 指纹被清空 / 硬件消失 / 安全锁屏被移除：存量 key 已不能再用 → 清状态并标记失效。
                "NOT_ENROLLED", "NO_HARDWARE", "DEVICE_NOT_SECURE" -> {
                    vault.disable()
                    reason = "INVALIDATED"
                }
            }
        }
        finishPrompt(state, failure(reason, errorCode))
    }

    private fun mapPromptError(errorCode: Int): String =
        when (errorCode) {
            BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_CANCELED -> "CANCELLED"
            BiometricPrompt.ERROR_NEGATIVE_BUTTON -> "NEGATIVE_BUTTON"
            BiometricPrompt.ERROR_LOCKOUT -> "LOCKOUT"
            BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "LOCKOUT_PERMANENT"
            BiometricPrompt.ERROR_NO_BIOMETRICS -> "NOT_ENROLLED"
            BiometricPrompt.ERROR_HW_UNAVAILABLE -> "HW_UNAVAILABLE"
            BiometricPrompt.ERROR_HW_NOT_PRESENT -> "NO_HARDWARE"
            BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED -> "SECURITY_UPDATE_REQUIRED"
            BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> "DEVICE_NOT_SECURE"
            BiometricPrompt.ERROR_TIMEOUT -> "TIMEOUT"
            BiometricPrompt.ERROR_UNABLE_TO_PROCESS,
            BiometricPrompt.ERROR_NO_SPACE,
            BiometricPrompt.ERROR_VENDOR,
            -> "FAILED"
            else -> "FAILED"
        }

    /** 回调收口：只有当前 pending 才生效；resolve 恰好一次。 */
    private fun finishPrompt(state: PendingPrompt, result: JSObject) {
        val ok = result.optBoolean("ok", false)
        synchronized(lock) {
            if (pending !== state) {
                return
            }
            pending = null
            state.prompt = null
            if (state.mode == Mode.ENABLE) {
                if (ok) {
                    unlockedMarker = true
                } else {
                    vault.abortEnrollment()
                }
            } else {
                unlockedMarker = ok
            }
        }
        try {
            state.call.resolve(result)
        } catch (_: Throwable) {
            // call 可能已随 Activity 销毁失效；忽略。
        }
    }

    private fun cancelPendingLocked(reason: String) {
        val state = pending ?: return
        pending = null
        val prompt = state.prompt
        state.prompt = null
        if (state.mode == Mode.ENABLE) {
            vault.abortEnrollment()
        }
        unlockedMarker = false

        if (prompt != null) {
            try {
                val activity = this.activity
                if (activity != null) {
                    activity.runOnUiThread {
                        try {
                            prompt.cancelAuthentication()
                        } catch (_: Throwable) {
                            // 已结束 / Activity 已销毁：忽略。
                        }
                    }
                }
            } catch (_: Throwable) {
                // 不阻断收口。
            }
        }
        try {
            state.call.resolve(failure(reason))
        } catch (_: Throwable) {
            // 忽略。
        }
    }

    private fun failure(reason: String, nativeCode: Int? = null): JSObject {
        val result = JSObject().put("ok", false).put("reason", reason)
        if (nativeCode != null) {
            result.put("nativeCode", nativeCode)
        }
        return result
    }
}
