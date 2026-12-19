# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Capacitor 通过反射调用 @PluginMethod 方法；插件类与 SecureStore 是 app-local，
# 显式 keep 住，避免 release minify 后插件方法被裁掉。
-keep class com.walnut.mobile.WalnutSecureStoragePlugin { *; }
-keep class com.walnut.mobile.SecureStore { *; }
-keep class com.walnut.mobile.SecureStoreException { *; }

# 指纹解锁（app-local 插件）：Capacitor 反射调用方法；BiometricPrompt 的回调经 AndroidX 转发。
-keep class com.walnut.mobile.WalnutBiometricPlugin { *; }
-keep class com.walnut.mobile.BiometricVault { *; }
-keep class com.walnut.mobile.BiometricVaultException { *; }
-keep class com.walnut.mobile.BiometricPromptException { *; }
