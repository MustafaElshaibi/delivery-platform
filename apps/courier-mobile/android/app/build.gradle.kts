import java.util.Base64

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Firebase settings (T-MOBILE-013, ADR-0051): the same --dart-define values the Dart code reads,
// written as the string resources the Firebase SDK uses when Android starts the process for a
// message. No google-services.json and no Gradle plugin. Without all four, nothing is written.
val dartDefines: Map<String, String> =
    (project.findProperty("dart-defines") as String?)
        ?.split(",")
        ?.map { String(Base64.getDecoder().decode(it)) }
        ?.associate { it.substringBefore("=") to it.substringAfter("=", "") }
        ?: emptyMap()
val firebaseSettings =
    mapOf(
        "google_api_key" to "FIREBASE_API_KEY",
        "google_app_id" to "FIREBASE_APP_ID",
        "gcm_defaultSenderId" to "FIREBASE_SENDER_ID",
        "project_id" to "FIREBASE_PROJECT_ID",
    ).mapValues { dartDefines[it.value].orEmpty() }

android {
    namespace = "com.deliveryplatform.placeholder.dp_courier"
    // flutter_local_notifications 23 and androidx.core 1.19 need API 37 to compile against.
    // Only the compile SDK changes; targetSdk (runtime behaviour) and minSdk stay Flutter's.
    compileSdk = 37
    ndkVersion = flutter.ndkVersion

    buildFeatures {
        resValues = true
    }

    compileOptions {
        // flutter_local_notifications (offer alerts) needs core library desugaring.
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.deliveryplatform.placeholder.dp_courier"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        if (firebaseSettings.values.all { it.isNotEmpty() }) {
            firebaseSettings.forEach { (name, value) -> resValue("string", name, value) }
        }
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

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
}
