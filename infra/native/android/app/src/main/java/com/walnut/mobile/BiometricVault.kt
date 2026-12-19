package com.walnut.mobile

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Arrays
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * L1 本机指纹锁的密码学保险库（与 JS 状态机 / BiometricPrompt 解耦，便于单测与审计）。
 *
 * 安全边界（务必与报告一致）：
 * - 这里的 key 只保护「32 字节随机本机解锁令牌」，**不**保护 AT/RT/sessionKey/signKey
 *   （它们仍在 [SecureStore] 的 `walnut_secure_store_v1` 非 auth-bound key 下，保持不变）；
 * - key 驻留 AndroidKeyStore，AES-256-GCM、auth-per-use、biometric-enrollment 变更即永久失效；
 * - SharedPreferences 只存 `v1:` + Base64(IV || ciphertext || tag)、SHA-256(token) verifier、
 *   enabled 标记与创建时间；**不存明文 token / 指纹模板 / 任何会话凭据**；
 * - 解锁 token 不出原生层，[Verification] 成功后只返回“校验通过”；
 * - 解密 / AAD / verifier 任一失败都 fail-closed：清 prefs + 删 alias，再抛明确 reason；
 * - 不打印任何 key / token / 密文。
 *
 * 失败 reason 与 `apps/mobile-app/src/native/biometric.ts` 的联合类型一一对应。
 */
class BiometricVault(private val context: Context) {
    companion object {
        const val PREFS_NAME = "walnut_biometric"
        const val KEY_ALIAS = "walnut_biometric_v1"
        const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val CIPHERTEXT_PREFIX = "v1:"
        const val TOKEN_BYTES = 32
        const val IV_BYTES = 12
        const val TAG_BITS = 128
        const val KEY_BITS = 256
        const val PREF_ENABLED = "biometric_enabled_v1"
        const val PREF_BLOB = "biometric_vault_v1"
        const val PREF_VERIFIER = "biometric_verifier_v1"
        const val PREF_CREATED_AT = "biometric_created_at_v1"

        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private val AAD = KEY_ALIAS.toByteArray(Charsets.UTF_8)
        private const val LOG_TAG = "WalnutBiometric"
    }

    /** 一次待授权的「录入」：cipher 已 init(ENCRYPT)，token 只在本对象内存里，完成后清零。 */
    class Enrollment internal constructor(
        internal val cipher: Cipher,
        internal val token: ByteArray,
        internal val iv: ByteArray,
    )

    /** 一次待授权的「解锁」：cipher 已 init(DECRYPT) 并绑定存储的 IV / AAD。 */
    class Verification internal constructor(
        internal val cipher: Cipher,
        internal val ciphertext: ByteArray,
        internal val verifier: ByteArray,
    )

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val random = SecureRandom()

    fun enabledFlag(): Boolean = prefs.getBoolean(PREF_ENABLED, false)

    fun hasVault(): Boolean =
        prefs.getString(PREF_BLOB, null) != null && prefs.getString(PREF_VERIFIER, null) != null

    /** enabled 标记与密文 / verifier 必须同时存在；缺一即视为未开启（fail-closed）。 */
    fun isEnabled(): Boolean = enabledFlag() && hasVault()

    fun hasKey(): Boolean =
        try {
            keyStore().containsAlias(KEY_ALIAS)
        } catch (_: Throwable) {
            false
        }

    /**
     * 生成新 key + 32B token，并返回已 init(ENCRYPT) 的 cipher 供 BiometricPrompt 绑定。
     * 任何旧状态（含 stale alias / prefs）先被清掉；只有 [completeEnrollment] 成功才写 enabled。
     */
    @Synchronized
    fun prepareEnrollment(): Enrollment {
        wipeStorage()

        val token = ByteArray(TOKEN_BYTES).also(random::nextBytes)
        try {
            val key = generateKey()
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val iv = cipher.iv
            check(iv != null && iv.size == IV_BYTES) { "unexpected GCM IV length" }
            return Enrollment(cipher, token, iv.copyOf())
        } catch (error: BiometricVaultException) {
            Arrays.fill(token, 0)
            wipeStorage()
            throw error
        } catch (error: Exception) {
            Log.w(LOG_TAG, "prepareEnrollment failed: ${error.javaClass.simpleName}: ${error.message}")
            Arrays.fill(token, 0)
            wipeStorage()
            throw BiometricVaultException("FAILED", "biometric enrollment could not be prepared", error)
        }
    }

    /**
     * 在 `onAuthenticationSucceeded` 里调用：用**回传的** cipher 加密 token 并持久化。
     * 必须使用 `result.cryptoObject.cipher`（缺省才回退同一次 init 的 cipher），否则认证与密钥使用没有绑定。
     */
    @Synchronized
    fun completeEnrollment(enrollment: Enrollment, cipherFromCallback: Cipher?) {
        val token = enrollment.token
        try {
            val cipher = cipherFromCallback ?: enrollment.cipher
            // updateAAD 放在认证通过之后：auth-per-use 密钥在认证前执行任何操作都可能消耗/错配授权。
            cipher.updateAAD(AAD)
            val ciphertext = cipher.doFinal(token)
            val verifier = MessageDigest.getInstance("SHA-256").digest(token)

            val combined = ByteArray(enrollment.iv.size + ciphertext.size)
            System.arraycopy(enrollment.iv, 0, combined, 0, enrollment.iv.size)
            System.arraycopy(ciphertext, 0, combined, enrollment.iv.size, ciphertext.size)

            val blob = CIPHERTEXT_PREFIX + Base64.encodeToString(combined, Base64.NO_WRAP)
            val saved =
                prefs
                    .edit()
                    .putBoolean(PREF_ENABLED, true)
                    .putString(PREF_BLOB, blob)
                    .putString(PREF_VERIFIER, Base64.encodeToString(verifier, Base64.NO_WRAP))
                    .putLong(PREF_CREATED_AT, System.currentTimeMillis())
                    .commit()
            if (!saved) {
                throw BiometricVaultException("STORAGE_FAILED", "biometric vault could not be persisted")
            }
        } catch (error: BiometricVaultException) {
            wipeStorage()
            throw error
        } catch (error: UserNotAuthenticatedException) {
            wipeStorage()
            throw BiometricVaultException(
                "NOT_UNLOCKED",
                "biometric authentication was not bound to the cipher",
                error,
            )
        } catch (error: Exception) {
            var cause: Throwable? = error.cause
            var depth = 0
            while (cause != null && depth < 4) {
                Log.w(LOG_TAG, "  completeEnrollment cause[$depth]: ${cause.javaClass.name}: ${cause.message}")
                cause = cause.cause
                depth += 1
            }
            Log.w(
                LOG_TAG,
                "completeEnrollment failed: ${error.javaClass.simpleName}: ${error.message}; " +
                    "callbackCipherNull=${cipherFromCallback == null}; " +
                    "sameCipher=${cipherFromCallback === enrollment.cipher}; ivLen=${enrollment.iv.size}",
            )
            wipeStorage()
            throw BiometricVaultException("FAILED", "biometric enrollment could not be completed", error)
        } finally {
            Arrays.fill(token, 0)
        }
    }

    /** 录入被取消 / 失败 / Activity 销毁：清掉刚生成的 key 与 prefs（此时尚未 enabled）。 */
    @Synchronized
    fun abortEnrollment() {
        wipeStorage()
    }

    /**
     * 读密文、校验 key 可用性、init(DECRYPT) 并返回待授权对象。
     * 换指纹 / 清锁屏 / 换钥匙导致 key 永久失效 → 清状态并抛 `INVALIDATED`。
     */
    @Synchronized
    fun prepareVerification(): Verification {
        if (!enabledFlag()) {
            throw BiometricVaultException("NOT_ENABLED", "biometric app lock is not enabled")
        }

        val blob = prefs.getString(PREF_BLOB, null)
        val verifierEncoded = prefs.getString(PREF_VERIFIER, null)
        if (blob == null || verifierEncoded == null) {
            wipeStorage()
            throw BiometricVaultException("INVALIDATED", "biometric vault is incomplete")
        }

        val combined: ByteArray
        val verifier: ByteArray
        try {
            require(blob.startsWith(CIPHERTEXT_PREFIX)) { "unsupported vault version" }
            combined = Base64.decode(blob.removePrefix(CIPHERTEXT_PREFIX), Base64.NO_WRAP)
            verifier = Base64.decode(verifierEncoded, Base64.NO_WRAP)
            require(combined.size > IV_BYTES) { "vault ciphertext is truncated" }
            require(verifier.size == 32) { "vault verifier is invalid" }
        } catch (error: Exception) {
            wipeStorage()
            throw BiometricVaultException("DECRYPT_FAILED", "biometric vault is malformed", error)
        }

        val key = loadKeyOrNull()
        if (key == null) {
            wipeStorage()
            throw BiometricVaultException("INVALIDATED", "biometric key is missing")
        }

        val iv = combined.copyOfRange(0, IV_BYTES)
        val ciphertext = combined.copyOfRange(IV_BYTES, combined.size)

        val cipher: Cipher
        try {
            cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
        } catch (error: KeyPermanentlyInvalidatedException) {
            wipeStorage()
            throw BiometricVaultException(
                "INVALIDATED",
                "biometric key was invalidated by a biometric enrollment change",
                error,
            )
        } catch (error: UserNotAuthenticatedException) {
            // 非永久失效：保留 vault，用户可重试 / 走其他方式登录。
            throw BiometricVaultException(
                "NOT_UNLOCKED",
                "biometric authentication is required before using the key",
                error,
            )
        } catch (error: Exception) {
            Log.w(LOG_TAG, "prepareVerification failed: ${error.javaClass.simpleName}: ${error.message}")
            wipeStorage()
            throw BiometricVaultException("INVALIDATED", "biometric key is unusable", error)
        }

        return Verification(cipher, ciphertext, verifier)
    }

    /**
     * 在 `onAuthenticationSucceeded` 里调用：解密、常量时间比对 SHA-256(token)。
     * 成功后不回传 token；tag 篡改 / verifier 不匹配 → 清状态并抛 `DECRYPT_FAILED` / `VERIFIER_MISMATCH`。
     */
    @Synchronized
    fun completeVerification(verification: Verification, cipherFromCallback: Cipher?) {
        val cipher = cipherFromCallback ?: verification.cipher
        val plaintext =
            try {
                // 同录入：AAD 在认证通过后才喂给 cipher（auth-per-use 约束）。
                cipher.updateAAD(AAD)
                cipher.doFinal(verification.ciphertext)
            } catch (error: UserNotAuthenticatedException) {
                throw BiometricVaultException(
                    "NOT_UNLOCKED",
                    "biometric authentication was not bound to the cipher",
                    error,
                )
            } catch (error: AEADBadTagException) {
                wipeStorage()
                throw BiometricVaultException(
                    "DECRYPT_FAILED",
                    "biometric vault authentication failed",
                    error,
                )
            } catch (error: Exception) {
                Log.w(LOG_TAG, "completeVerification doFinal failed: ${error.javaClass.simpleName}: ${error.message}")
                wipeStorage()
                throw BiometricVaultException(
                    "DECRYPT_FAILED",
                    "biometric vault could not be decrypted",
                    error,
                )
            }

        try {
            val actual = MessageDigest.getInstance("SHA-256").digest(plaintext)
            if (!MessageDigest.isEqual(actual, verification.verifier)) {
                wipeStorage()
                throw BiometricVaultException(
                    "VERIFIER_MISMATCH",
                    "biometric unlock token did not match its verifier",
                )
            }
        } finally {
            Arrays.fill(plaintext, 0)
        }
    }

    /** 关闭 / 清空：清 prefs + 删 alias（best effort，幂等）。返回 key 是否删成功。 */
    @Synchronized
    fun disable(): Boolean {
        var cleared = false
        try {
            cleared = prefs.edit().clear().commit()
        } catch (_: Throwable) {
            // 继续尝试删 key。
        }
        val keyDeleted = deleteKey()
        return cleared && keyDeleted
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }

    private fun loadKeyOrNull(): SecretKey? =
        try {
            (keyStore().getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
        } catch (_: Throwable) {
            null
        }

    private fun generateKey(): SecretKey {
        val builder =
            KeyGenParameterSpec
                .Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_BITS)
                .setRandomizedEncryptionRequired(true)
                .setUserAuthenticationRequired(true)
                // 新录入 / 移除生物识别会让本 key 永久失效（auth-per-use 下生效）= 安全特性。
                .setInvalidatedByBiometricEnrollment(true)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // 0 = 每次使用都要用户认证（auth-per-use），且仅允许 BIOMETRIC_STRONG（Class 3）。
            builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        } else {
            @Suppress("DEPRECATION")
            builder.setUserAuthenticationValidityDurationSeconds(-1)
        }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        generator.init(builder.build())
        return generator.generateKey()
    }

    private fun wipeStorage() {
        try {
            prefs.edit().clear().commit()
        } catch (_: Throwable) {
            // 清 prefs 失败也要继续删 alias。
        }
        deleteKey()
    }

    private fun deleteKey(): Boolean =
        try {
            val store = keyStore()
            if (store.containsAlias(KEY_ALIAS)) {
                store.deleteEntry(KEY_ALIAS)
            }
            true
        } catch (_: Throwable) {
            false
        }
}

class BiometricVaultException(
    val reason: String,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)
