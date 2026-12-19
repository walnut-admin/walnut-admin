package com.walnut.mobile

import android.content.Context
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Android Keystore 实现的行为测试（需模拟器 / 真机）：
 * `pnpm --filter @walnut/mobile-app exec gradlew ...` 不在此文件范围内，
 * 由 `./gradlew connectedDebugAndroidTest` 或 Android Studio 执行。
 */
@RunWith(AndroidJUnit4::class)
class SecureStoreTest {
    private lateinit var context: Context
    private lateinit var store: SecureStore

    @Before
    fun setUp() {
        context = InstrumentationRegistry.getInstrumentation().targetContext
        resetStore()
        store = SecureStore(context)
    }

    @After
    fun tearDown() {
        resetStore()
    }

    private fun resetStore() {
        context
            .getSharedPreferences(SecureStore.PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        val keyStore = KeyStore.getInstance(SecureStore.KEYSTORE_PROVIDER).apply { load(null) }
        if (keyStore.containsAlias(SecureStore.KEY_ALIAS)) {
            keyStore.deleteEntry(SecureStore.KEY_ALIAS)
        }
    }

    @Test
    fun isAvailableAndSelfTestPassOnDevice() {
        assertTrue(store.isAvailable())
        assertTrue(store.selfTest())
    }

    @Test
    fun setGetRemoveRoundTrip() {
        store.set("WALNUT_TEST", "value-1")

        assertEquals("value-1", store.get("WALNUT_TEST"))
        assertEquals("v1:", rawValue("WALNUT_TEST")!!.substring(0, 3))

        store.remove("WALNUT_TEST")
        assertNull(store.get("WALNUT_TEST"))
    }

    @Test
    fun missingKeyReturnsNull() {
        assertNull(store.get("WALNUT_MISSING"))
    }

    @Test
    fun aadMismatchFailsWithoutClearingOtherRecords() {
        store.set("SESSION", "session-secret")
        val ciphertext = rawValue()!!

        // 把 SESSION 的密文挪到另一个 key 名下：AAD 不匹配必须解密失败。
        prefs().edit().putString("TEST_OTHER_SECRET", ciphertext).commit()

        val error = assertThrows(SecureStoreException::class.java) {
            store.get("TEST_OTHER_SECRET")
        }
        assertEquals(SecureStoreException.CODE_DECRYPT_FAILED, error.code)

        // 失败不再连带清空：原 SESSION 仍可读，另一 key 的错配密文仍在（只失败该 key）。
        assertEquals("session-secret", store.get("SESSION"))
        assertNotNull(rawValue())
        assertThrows(SecureStoreException::class.java) { store.get("TEST_OTHER_SECRET") }

        // 只有显式 clear() 才清空全部 prefs + alias。
        store.clear()
        assertNull(store.get("SESSION"))
        assertNull(rawValue())
        assertNull(prefs().getString("TEST_OTHER_SECRET", null))
    }

    @Test
    fun legacyKeyNameAadReadableAndV2AadFailureDoesNotWipe() {
        val key = "WALNUT_MOBILE_APP_SESSION"
        val v2Aad =
            """["walnut-storage-record-v2","walnut-mobile.secure-store","$key","k1-android-keystore",2,"AES-256-GCM",null]"""
        store.set(key, "legacy-value")

        // 新 JS 先按 v2 AAD 读旧记录：明确失败，但不清理记录。
        val mismatch = assertThrows(SecureStoreException::class.java) {
            store.get(key, v2Aad)
        }
        assertEquals(SecureStoreException.CODE_DECRYPT_FAILED, mismatch.code)
        assertNotNull(prefs().getString(key, null))

        // 旧 AAD（key 名）仍可读 → JS 可回退解密并回写 v2 AAD。
        assertEquals("legacy-value", store.get(key))

        // 回写 v2 AAD 后：旧 AAD 失败也不清空，新 AAD 可读。
        store.set(key, "v2-value", v2Aad)
        val legacyMismatch = assertThrows(SecureStoreException::class.java) {
            store.get(key)
        }
        assertEquals(SecureStoreException.CODE_DECRYPT_FAILED, legacyMismatch.code)
        assertEquals("v2-value", store.get(key, v2Aad))
    }

    @Test
    fun tamperedCiphertextFailsClosedAndCanBeOverwrittenWithoutClear() {
        store.set("SESSION", "session-secret")
        val ciphertext = rawValue()!!

        val bytes = Base64.decode(ciphertext.removePrefix("v1:"), Base64.NO_WRAP)
        bytes[bytes.size - 1] = (bytes[bytes.size - 1].toInt() xor 0x01).toByte()
        val tampered = "v1:" + Base64.encodeToString(bytes, Base64.NO_WRAP)
        prefs().edit().putString("SESSION", tampered).commit()

        val error = assertThrows(SecureStoreException::class.java) {
            store.get("SESSION")
        }
        assertEquals(SecureStoreException.CODE_DECRYPT_FAILED, error.code)

        // 默认不清空：损坏值保留，alias 仍可用；下一次 set 可覆盖该 key。
        assertEquals(tampered, rawValue())
        store.set("SESSION", "fresh")
        assertEquals("fresh", store.get("SESSION"))

        // 显式 clear 后仍可重新生成 key 并写入（不永久砖化）。
        store.clear()
        assertNull(rawValue())
        store.set("SESSION", "fresh-after-clear")
        assertEquals("fresh-after-clear", store.get("SESSION"))
    }

    private fun prefs() = context.getSharedPreferences(SecureStore.PREFS_NAME, Context.MODE_PRIVATE)

    private fun rawValue(key: String = "SESSION"): String? = prefs().getString(key, null)
}
