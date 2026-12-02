plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.mvacaporale.livetranslate"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.mvacaporale.livetranslate"
        minSdk = 30
        targetSdk = 36
        // CI stamps each build with the run number so every release is a newer version.
        versionCode = System.getenv("APP_VERSION_CODE")?.toInt() ?: 1
        versionName = "1.0." + (System.getenv("APP_VERSION_CODE") ?: "0")
        buildConfigField("String", "WEB_URL", "\"https://hindi-live-translator-mauve.vercel.app\"")
    }

    signingConfigs {
        // Committed on purpose (not a secret): every CI and local build is signed with the same
        // key, so a new APK installs over the old one without uninstalling.
        getByName("debug") {
            storeFile = file("debug.keystore")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
}
