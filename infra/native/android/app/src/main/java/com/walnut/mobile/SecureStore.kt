package com.walnut.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Android Keystore 支撑的 AES-256-GCM 小值存储。
 *
 * - Key 驻留 AndroidKeyStore（不可导出），不做用户认证 / StrongBox 绑定；
 * - 12 字节随机 IV、128 bit tag；AAD 默认是 key 名（旧 `walnut_secure_store_v1` 记录），
 *   新记录由 JS adapter 传入 storage-sdk 记录 v2 的规范 AAD（namespace + recordKey + kid +
 *   version + alg + exp），密文挪到别的 key 名下 / 改 AAD 元数据必然解密失败；
 * - 密文格式 `v1:` + Base64(iv || ciphertext || tag)；
 * - 解密失败：抛 `E_DECRYPT_FAILED`（fail-closed，不返回半截值），**不清理任何记录**；
 *   旧 v1 记录（AAD = key 名）会被新 JS 先按 v2 AAD 读一次而失败，调用方需要用旧 AAD
 *   重试迁移；单条损坏也不得连带清空其它值。只有显式调用 `clear()` 才清 prefs + 删 alias；
 * - 写入用 `commit()`，失败抛 `E_STORAGE_FAILED`；
 * - 不打印任何值 / 密文。
 */
class SecureStore(private val context: Context) {
    companion object {
        const val PREFS_NAME = "walnut_secure_store"
        const val KEY_ALIAS = "walnut_secure_store_v1"
        const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        const val CIPHERTEXT_PREFIX = "v1:"

        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val KEY_BITS = 256
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128
        private val PROBE_AAD = "__walnut_self_check__".toByteArray(Charsets.UTF_8)
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val random = SecureRandom()

    /** Keystore 可用且能完成一次真实 encrypt/decrypt 往返（不写 prefs）。 */
    @Synchronized
    fun isAvailable(): Boolean =
        try {
            val key = ensureKey()
            val probe = "probe".toByteArray(Charsets.UTF_8)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            cipher.updateAAD(PROBE_AAD)
            val iv = cipher.iv
            val encrypted = cipher.doFinal(probe)

            val decryptor = Cipher.getInstance(TRANSFORMATION)
            decryptor.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            decryptor.updateAAD(PROBE_AAD)
            MessageDigest.isEqual(probe, decryptor.doFinal(encrypted))
        } catch (_: Throwable) {
            false
        }

    /** JCE 的 AES-GCM 自检（内存 key，不碰 Keystore / 磁盘）。 */
    @Synchronized
    fun selfTest(): Boolean =
        try {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES)
            generator.init(KEY_BITS)
            val key: SecretKey = generator.generateKey()
            val plaintext = "walnut-secure-store-self-test".toByteArray(Charsets.UTF_8)
            val iv = ByteArray(IV_BYTES).also(random::nextBytes)
            val aad = "selftest".toByteArray(Charsets.UTF_8)

            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            cipher.updateAAD(aad)
            val encrypted = cipher.doFinal(plaintext)

            val decryptor = Cipher.getInstance(TRANSFORMATION)
            decryptor.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            decryptor.updateAAD(aad)
            MessageDigest.isEqual(plaintext, decryptor.doFinal(encrypted))
        } catch (_: Throwable) {
            false
        }

    /**
     * 缺 key 返回 null；解密失败（AAD 不匹配 / 密文损坏 / 版本不符）抛 `E_DECRYPT_FAILED`，
     * 但**不清理** prefs / Keystore alias —— 调用方可能需要用另一套 AAD（旧 v1 = key 名）
     * 重试或保留其它 key 的值。需要清空时显式调用 [clear]。
     * `aad` 为空时沿用旧口径 AAD = key 名（v1 记录 / 旧 JS 兼容）；非空时用调用方给的
     * storage-sdk 记录 v2 规范 AAD（UTF-8 字节）。
     */
    @Synchronized
    fun get(key: String, aad: String? = null): String? {
        val encoded = prefs.getString(key, null) ?: return null
        val aadBytes = (aad ?: key).toByteArray(Charsets.UTF_8)

        return try {
            String(decrypt(encoded, aadBytes), Charsets.UTF_8)
        } catch (error: Exception) {
            throw SecureStoreException(
                SecureStoreException.CODE_DECRYPT_FAILED,
                "secure value could not be decrypted",
                error,
            )
        }
    }

    @Synchronized
    fun set(key: String, value: String, aad: String? = null) {
        val aadBytes = (aad ?: key).toByteArray(Charsets.UTF_8)
        val encoded =
            try {
                encrypt(value.toByteArray(Charsets.UTF_8), aadBytes)
            } catch (error: Exception) {
                throw SecureStoreException(
                    SecureStoreException.CODE_STORAGE_FAILED,
                    "secure value could not be encrypted",
                    error,
                )
            }

        if (!prefs.edit().putString(key, encoded).commit()) {
            throw SecureStoreException(
                SecureStoreException.CODE_STORAGE_FAILED,
                "secure value could not be persisted",
                null,
            )
        }
    }

    @Synchronized
    fun remove(key: String) {
        if (!prefs.edit().remove(key).commit()) {
            throw SecureStoreException(
                SecureStoreException.CODE_STORAGE_FAILED,
                "secure value could not be removed",
                null,
            )
        }
    }

    private fun encrypt(plaintext: ByteArray, aad: ByteArray): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, ensureKey())
        cipher.updateAAD(aad)

        val iv = cipher.iv
        require(iv.size == IV_BYTES) { "unexpected GCM IV length" }
        val ciphertext = cipher.doFinal(plaintext)

        // Cipher.doFinal 已把 GCM tag 追加在密文尾部。
        val combined = ByteArray(iv.size + ciphertext.size)
        System.arraycopy(iv, 0, combined, 0, iv.size)
        System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)

        return CIPHERTEXT_PREFIX + Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String, aad: ByteArray): ByteArray {
        require(encoded.startsWith(CIPHERTEXT_PREFIX)) { "unsupported secure value version" }
        val combined = Base64.decode(encoded.removePrefix(CIPHERTEXT_PREFIX), Base64.NO_WRAP)
        require(combined.size > IV_BYTES) { "secure value is truncated" }

        val iv = combined.copyOfRange(0, IV_BYTES)
        val ciphertext = combined.copyOfRange(IV_BYTES, combined.size)

        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, ensureKey(), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aad)
        return cipher.doFinal(ciphertext)
    }

    private fun ensureKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let {
            return it.secretKey
        }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        generator.init(
            KeyGenParameterSpec
                .Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(KEY_BITS)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    /**
     * 显式收口：清空全部安全存储值并删除 alias（下次写入会生成新 key）。
     * 只在调用方明确要求重置安全存储时调用；`get` 失败不会自动触发。
     */
    @Synchronized
    fun clear() {
        try {
            prefs.edit().clear().commit()
        } catch (_: Exception) {
            // 清 prefs 失败也要继续删 alias。
        }

        try {
            val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            if (keyStore.containsAlias(KEY_ALIAS)) {
                keyStore.deleteEntry(KEY_ALIAS)
            }
        } catch (_: Exception) {
            // alias 删除失败不阻断显式清理返回；后续写入仍会使用旧 alias。
        }
    }
}

class SecureStoreException(
    val code: String,
    message: String,
    cause: Throwable?,
) : Exception(message, cause) {
    companion object {
        const val CODE_UNAVAILABLE = "E_UNAVAILABLE"
        const val CODE_DECRYPT_FAILED = "E_DECRYPT_FAILED"
        const val CODE_STORAGE_FAILED = "E_STORAGE_FAILED"
        const val CODE_INVALID_ARGS = "E_INVALID_ARGS"
    }
}
