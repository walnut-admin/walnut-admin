package com.walnut.mobile

import android.content.Context
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import org.junit.After
import org.junit.Assert.assertEquals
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
        assertEquals("v1:", rawValue()!!.substring(0, 3))

        store.remove("WALNUT_TEST")
        assertNull(store.get("WALNUT_TEST"))
    }

    @Test
    fun missingKeyReturnsNull() {
        assertNull(store.get("WALNUT_MISSING"))
    }

    @Test
    fun aadBindsCiphertextToKeyName() {
        store.set("SESSION", "session-secret")
        val ciphertext = rawValue()!!

        // 把 SESSION 的密文挪到另一个 key 名下：AAD 不匹配必须解密失败。
        prefs().edit().putString("SIGN_CREDENTIALS", ciphertext).commit()

        val error = assertThrows(SecureStoreException::class.java) {
            store.get("SIGN_CREDENTIALS")
        }
        assertEquals(SecureStoreException.CODE_DECRYPT_FAILED, error.code)
        // 解密失败会清掉整个安全存储（含 key alias）。
        assertNull(store.get("SESSION"))
        assertNull(rawValue())
    }

    @Test
    fun tamperedCiphertextFailsClosedAndClearsStore() {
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
        assertNull(rawValue())

        // 清掉 alias 后仍可重新生成 key 并写入（不永久砖化）。
        store.set("SESSION", "fresh")
        assertEquals("fresh", store.get("SESSION"))
    }

    private fun prefs() = context.getSharedPreferences(SecureStore.PREFS_NAME, Context.MODE_PRIVATE)

    private fun rawValue(): String? = prefs().getString("SESSION", null)
}
