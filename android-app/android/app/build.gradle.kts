import qfremote.build.AppArtifactPolicy
import qfremote.build.SessionEnginePolicy
import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// QFRemote 专属签名：key.properties 存在时用发布签名（CI 从仓库 Secret 写入）。
// 政策（2026-11-16 站长终局拍板）：Release 构建强制正式签名，签名不完整即
// 构建失败；任何环境变量都不能绕过（已废止的调试签名环境变量旁路
// 已彻底删除）。Debug 签名只允许 debug 构建类型（flutter build apk
// --debug），绝不允许出现在 release 产物上。
val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("key.properties")
if (keystorePropertiesFile.exists()) {
    FileInputStream(keystorePropertiesFile).use { keystoreProperties.load(it) }
}

val releaseSigningComplete = keystorePropertiesFile.exists() &&
    listOf("keyAlias", "keyPassword", "storeFile", "storePassword").all {
        !keystoreProperties.getProperty(it).isNullOrBlank()
    } && rootProject.file("app").resolve(keystoreProperties.getProperty("storeFile", "")).isFile

// The official release workflow is the only signing-input route. Reject the
// alternate AGP injected signing inputs; do not resolve or log their values.
if (listOf("store.file", "store.password", "key.alias", "key.password",
           "store.type", "v1-enabled", "v2-enabled").any {
        providers.gradleProperty("android.injected.signing.$it").isPresent
    }) {
    throw GradleException("Injected Android signing properties are not accepted.")
}

// Explicit CI-only debug candidate. Keep the ordinary application ID,
// release signing and distributable packaging policy unchanged.
val qfrQfcoreLab = providers.gradleProperty("qfr-qfcore-lab").orNull == "true"

android {
    namespace = "com.qfremote.android"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_11.toString()
    }

    defaultConfig {
        applicationId = "com.qfremote.android"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        create("release") {
            keyAlias = keystoreProperties["keyAlias"] as String?
            keyPassword = keystoreProperties["keyPassword"] as String?
            storeFile = (keystoreProperties["storeFile"] as String?)?.let { file(it) }
            storePassword = keystoreProperties["storePassword"] as String?
        }
    }

    buildTypes {
        if (qfrQfcoreLab) {
            getByName("debug") {
                applicationIdSuffix = ".qfcorelab"
                versionNameSuffix = "-qfcorelab"
            }
        }
        release {
            // No fallback: only the release configuration may be selected.
            signingConfig = signingConfigs.getByName("release")
        }
        create("unsigned") {
            initWith(getByName("release"))
            signingConfig = null
            matchingFallbacks.clear()
            matchingFallbacks.add("release")
        }
    }
}

// Enforce the actual AGP variant, before its output tasks exist. A build
// with incomplete credentials cannot produce a release APK or bundle, even
// when invoked via an aggregate, a mixed graph or a task abbreviation.
// Flutter 3.47.8 uses this same project property in FlutterPlugin.kt.
// Only debug can display the local unavailable screen. Neither release nor
// unsigned is a channel for shipping a disconnected product candidate.
val sessionDefines = providers.gradleProperty("dart-defines").orNull
val sessionPackagingAllowed = SessionEnginePolicy.permitsPackaging(sessionDefines)
val qfrIdentityCandidate = providers.gradleProperty("qfr-qfcore-identity-candidate").orNull == "true"
if (qfrIdentityCandidate && (keystorePropertiesFile.exists() || qfrQfcoreLab)) {
    throw GradleException("QFCore identity candidate requires an isolated unsigned build.")
}
// Stage A isolated signed candidate (parent-approved 2026-12-31, artifact
// only; stage B distribution NOT approved). Default off. Mutually exclusive
// with the identity candidate and the lab; incomplete signing is an error,
// never a downgrade to an unsigned or debug-signed package.
val qfrSignedCandidate = providers.gradleProperty("qfr-signed-candidate").orNull == "true"
if (qfrSignedCandidate && (qfrIdentityCandidate || qfrQfcoreLab)) {
    throw GradleException("Signed candidate is mutually exclusive with identity candidate and lab.")
}
if (qfrSignedCandidate && !releaseSigningComplete) {
    throw GradleException("Signed candidate requires complete release signing.")
}

androidComponents {
    beforeVariants(selector().all()) { v ->
        val type = v.buildType
        if (type == null) {
            v.enable = false
        } else {
            val declared = android.buildTypes.getByName(type)
            val allowedVariant = if (qfrSignedCandidate) {
                SessionEnginePolicy.permitsSignedCandidate(
                    sessionDefines, true, releaseSigningComplete, qfrQfcoreLab, type
                )
            } else if (qfrIdentityCandidate) {
                SessionEnginePolicy.permitsIdentityCandidate(
                    sessionDefines, true, keystorePropertiesFile.exists(), qfrQfcoreLab, type
                )
            } else {
                type == "debug" || sessionPackagingAllowed
            }
            v.enable = v.enable && allowedVariant &&
                AppArtifactPolicy.enabled(
                    v.name, type, v.productFlavors.isNotEmpty(), declared.isDebuggable,
                    declared.signingConfig?.name, releaseSigningComplete)
        }
    }
}
// A generic packaging command must not appear to build a complete product
// when the release variant is disabled. An explicitly requested release
// task cannot exist without its enabled variant.
gradle.taskGraph.whenReady {
    val aggregateAllowed = if (qfrSignedCandidate) {
        releaseSigningComplete && SessionEnginePolicy.permitsSignedCandidate(
            sessionDefines, true, releaseSigningComplete, qfrQfcoreLab, "release")
    } else {
        releaseSigningComplete && sessionPackagingAllowed
    }
    if (!aggregateAllowed && allTasks.any {
            it.project.path == project.path && AppArtifactPolicy.aggregate(it.name)
        }) {
        throw GradleException("Release signing or session configuration unavailable; aggregate packaging refused.")
    }
}


// Flutter 3.47.8 copies the app's shrinker setting to newly created library
// variants. A library must deliver its registered entry point to the final
// app shrinker, which has the complete graph. Only these locked plugins'
// unsigned intermediates change; release, debug and application R8 do not.
val unsignedPluginModules = setOf(
    ":flutter_inappwebview_android", ":flutter_secure_storage", ":open_filex",
    ":package_info_plus", ":path_provider_android", ":shared_preferences_android",
    ":sqlite3_flutter_libs", ":url_launcher_android"
)
rootProject.subprojects.filter { it.path in unsignedPluginModules }.forEach { library ->
    library.pluginManager.withPlugin("com.android.library") {
        val components = library.extensions.getByType(
            com.android.build.api.variant.LibraryAndroidComponentsExtension::class.java)
        components.finalizeDsl { dsl ->
            dsl.buildTypes.getByName("unsigned").isMinifyEnabled = false
        }
    }
}

flutter {
    source = "../.."
}
