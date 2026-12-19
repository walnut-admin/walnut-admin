package com.walnut.mobile

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * Capacitor app-local 插件：把 [SecureStore] 暴露给 web 内核。
 *
 * 所有调用在单线程 executor 上串行执行（Keystore / prefs 写不并发）。
 * 协议版本见 `PROTOCOL_VERSION`；TS 侧不匹配会按 unavailable 处理。
 * 只 reject 错误码，不打印任何值。
 */
@CapacitorPlugin(name = "WalnutSecureStorage")
class WalnutSecureStoragePlugin : Plugin() {
    companion object {
        const val PROTOCOL_VERSION = 1
    }

    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private val store: SecureStore by lazy { SecureStore(context) }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        executor.execute {
            try {
                call.resolve(
                    JSObject()
                        .put("available", store.isAvailable())
                        .put("protocolVersion", PROTOCOL_VERSION),
                )
            } catch (_: Throwable) {
                // 可用性探测本身失败 = 不可用；不 reject，让 TS 侧走 unavailable。
                call.resolve(
                    JSObject()
                        .put("available", false)
                        .put("protocolVersion", PROTOCOL_VERSION),
                )
            }
        }
    }

    @PluginMethod
    fun selfTest(call: PluginCall) {
        executor.execute {
            call.resolve(JSObject().put("ok", store.selfTest()))
        }
    }

    @PluginMethod
    fun get(call: PluginCall) {
        val key = call.getString("key")
        if (key.isNullOrEmpty()) {
            call.reject("missing key", SecureStoreException.CODE_INVALID_ARGS)
            return
        }
        // 可选：storage-sdk 记录 v2 的规范 AAD；缺省时 SecureStore 用 key 名（旧记录兼容）。
        val aad = call.getString("aad")

        executor.execute {
            try {
                call.resolve(JSObject().put("value", store.get(key, aad) ?: JSONObject.NULL))
            } catch (error: SecureStoreException) {
                call.reject(error.message, error.code, error)
            } catch (error: Exception) {
                call.reject(
                    "secure value could not be read",
                    SecureStoreException.CODE_STORAGE_FAILED,
                    error,
                )
            }
        }
    }

    @PluginMethod
    fun set(call: PluginCall) {
        val key = call.getString("key")
        val value = call.getString("value")
        if (key.isNullOrEmpty() || value == null) {
            call.reject("missing key or value", SecureStoreException.CODE_INVALID_ARGS)
            return
        }
        val aad = call.getString("aad")

        executor.execute {
            try {
                store.set(key, value, aad)
                call.resolve(JSObject())
            } catch (error: SecureStoreException) {
                call.reject(error.message, error.code, error)
            } catch (error: Exception) {
                call.reject(
                    "secure value could not be written",
                    SecureStoreException.CODE_STORAGE_FAILED,
                    error,
                )
            }
        }
    }

    @PluginMethod
    fun remove(call: PluginCall) {
        val key = call.getString("key")
        if (key.isNullOrEmpty()) {
            call.reject("missing key", SecureStoreException.CODE_INVALID_ARGS)
            return
        }

        executor.execute {
            try {
                store.remove(key)
                call.resolve(JSObject())
            } catch (error: SecureStoreException) {
                call.reject(error.message, error.code, error)
            } catch (error: Exception) {
                call.reject(
                    "secure value could not be removed",
                    SecureStoreException.CODE_STORAGE_FAILED,
                    error,
                )
            }
        }
    }

    /**
     * 显式清空安全存储（全部 prefs + Keystore alias）。`get` 解密失败不再自动触发；
     * 只提供此方法给调用方在明确重置 / 用户主动登出清库时使用。
     */
    @PluginMethod
    fun clear(call: PluginCall) {
        executor.execute {
            try {
                store.clear()
                call.resolve(JSObject())
            } catch (error: Exception) {
                call.reject(
                    "secure store could not be cleared",
                    SecureStoreException.CODE_STORAGE_FAILED,
                    error,
                )
            }
        }
    }

    override fun handleOnDestroy() {
        executor.shutdown()
        super.handleOnDestroy()
    }
}
