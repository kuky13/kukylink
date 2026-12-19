import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing comes from outside the repository:
//   KL_KEYSTORE=/home/kuky/kukylink-release-keys/android.jks
//   KL_KEYSTORE_PASS_FILE=/home/kuky/kukylink-release-keys/android.pass   (one line, mode 600)
val ksPath: String? = System.getenv("KL_KEYSTORE")
val ksPass: String? = System.getenv("KL_KEYSTORE_PASS_FILE")?.let { File(it).readText().trim() }

android {
    namespace = "solutions.kuky.kukylink"
    compileSdk = 35
    defaultConfig {
        applicationId = "solutions.kuky.kukylink"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "0.3.1"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    }
    signingConfigs {
        if (ksPath != null && ksPass != null) {
            create("release") {
                storeFile = file(ksPath)
                storePassword = ksPass
                keyAlias = "kukylink"
                keyPassword = ksPass
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; aidl = true; buildConfig = true }
    packaging { jniLibs { useLegacyPackaging = false } }
}

dependencies {
    implementation("dev.rikka.shizuku:api:13.1.5")
    implementation("dev.rikka.shizuku:provider:13.1.5")
    val bom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(bom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    // EasyDex (phone desktop on compatible Galaxy phones)
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
}
