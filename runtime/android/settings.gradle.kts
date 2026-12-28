pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "open-deskos-android"
// Go verifies the Shell module checksum and selects the host from the same source as the UI.
val myGoDir = providers.exec {
    workingDir(file("../shell"))
    environment("GOWORK", "off")
    commandLine("go", "list", "-mod=readonly", "-f", "{{.Dir}}", "github.com/egoist/mygo")
}.standardOutput.asText.get().trim()

include(":app", ":mygo")
// Gradle 9 requires a writable project directory. The module cache is read-only.
val hostSource = file(myGoDir).resolve("internal/mobile/android/mygo")
val host = file(".gradle/host/${file(myGoDir).name}")
hostSource.copyRecursively(host, overwrite = true)
project(":mygo").projectDir = host
