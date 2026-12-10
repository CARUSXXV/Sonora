plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "com.sonora.sonora"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.sonora.sonora"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = maxOf(flutter.minSdkVersion, 21)
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    buildTypes {
        release {
            // TODO: Add your own signing config for the release build.
            // Signing with the debug keys for now, so `flutter run --release` works.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

tasks.configureEach {
    if (name == "assembleRelease") {
        doLast {
            val releaseApk = layout.buildDirectory.file("outputs/apk/release/app-release.apk").get().asFile
            if (!releaseApk.exists()) return@doLast

            val mobileRoot = rootProject.projectDir.parentFile
            val newestDir = File(mobileRoot, "releases/newest").apply { mkdirs() }
            val historyDir = File(mobileRoot, "build/app/outputs/flutter-apk/history").apply { mkdirs() }

            // 1. Actualizar siempre la versión más reciente
            val newestApk = File(newestDir, "sonora-latest.apk")
            releaseApk.copyTo(newestApk, overwrite = true)

            // 2. Guardar en historial con timestamp y mantener máximo 3 APKs
            val timestamp = System.currentTimeMillis()
            val version = project.findProperty("versionName")?.toString() ?: "1.0.0"
            val historyApk = File(historyDir, "sonora-v$version-$timestamp.apk")
            releaseApk.copyTo(historyApk, overwrite = true)

            val allHistory = historyDir.listFiles { f -> f.isFile && f.extension == "apk" }
                ?.sortedByDescending { it.lastModified() }
                ?: emptyList()
            allHistory.drop(3).forEach { it.delete() }

            println("Sonora APK -> newest: ${newestApk.absolutePath}")
            println("Sonora APK -> history (${minOf(allHistory.size, 3)}/3): ${historyApk.name}")
        }
    }
}
