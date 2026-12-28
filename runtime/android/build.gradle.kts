plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.android) apply false
}

// Keep the staged library outputs under the Android build tree.
project(":mygo").layout.buildDirectory.set(layout.buildDirectory.dir("mygo"))
