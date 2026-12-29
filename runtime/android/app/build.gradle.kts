import org.gradle.process.ExecOperations
import javax.inject.Inject
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

val shellRoot = rootProject.layout.projectDirectory.dir("../shell")

abstract class BuildDesk @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:Internal abstract val root: DirectoryProperty
    @get:Input abstract val ndkHome: Property<String>
    @get:OutputDirectory abstract val libraries: DirectoryProperty

    @TaskAction
    fun build() {
        val prebuilt = File(ndkHome.get(), "toolchains/llvm/prebuilt")
        val bin = prebuilt.listFiles()?.singleOrNull { it.isDirectory }?.resolve("bin")
            ?: error("Android NDK missing at $prebuilt. Set ANDROID_NDK_HOME.")
        val targets = listOf(
            Triple("arm64-v8a", "arm64", "aarch64-linux-android"),
            Triple("x86_64", "amd64", "x86_64-linux-android"),
        )
        for ((abi, arch, triple) in targets) {
            val driver = "${triple}26-clang" + if (File.separatorChar == '\\') ".cmd" else ""
            val compiler = bin.resolve(driver)
            check(compiler.isFile) { "Android NDK compiler missing at $compiler" }
            val output = libraries.file("$abi/libmygoapp.so").get().asFile
            output.parentFile.mkdirs()
            exec.exec {
                workingDir(root)
                environment("GOOS", "android")
                environment("GOARCH", arch)
                environment("GOWORK", "off")
                environment("CGO_ENABLED", "1")
                environment("CC", "\"$compiler\"")
                environment("CGO_LDFLAGS", "-Wl,-z,max-page-size=16384")
                commandLine(
                    "go", "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-buildmode=c-shared",
                    "-tags=mygo_noinspector,mygo_nodownload",
                    "-ldflags=-s -w -X github.com/egoist/mygo.production=1 -X runtime.godebugDefault=madvdontneed=1",
                    "-o", output, "./cmd/odk-shell",
                )
            }
            output.parentFile.resolve("libmygoapp.h").delete()
        }
    }
}

val buildDesk = tasks.register<BuildDesk>("buildDesk") {
    root.set(shellRoot)
    inputs.files(shellRoot.file("go.mod"), shellRoot.file("go.sum"),
        shellRoot.dir("assets"), shellRoot.dir("cmd"), shellRoot.dir("internal"))
        .withPathSensitivity(PathSensitivity.RELATIVE)
    ndkHome.set(androidComponents.sdkComponents.ndkDirectory.map { it.asFile.path })
    libraries.set(layout.buildDirectory.dir("generated/shell"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.jniLibs?.addGeneratedSourceDirectory(buildDesk, BuildDesk::libraries)
        val notices = tasks.register<Sync>("sync${variant.name.replaceFirstChar { it.uppercase() }}DeskNotices") {
            from(shellRoot.dir("assets")) {
                include("**/*LICENSE*.txt", "**/*NOTICE*.md")
                into("notices")
            }
        }
        variant.sources.assets?.addGeneratedSourceDirectory(notices) { it.destinationDirectory }
    }
}

android {
    ndkVersion = "30.0.16248370"
    ndkPath = providers.environmentVariable("ANDROID_NDK_HOME").orNull?.takeIf { it.isNotBlank() }
    namespace = "com.odk.shell"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.odk.shell"
        minSdk = 26
        targetSdk = 37
        versionCode = 3
        versionName = "0.1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets {
        getByName("test") {
            // The contract fixture stays where the desk keeps it, so both ends
            // answer to one file instead of two copies.
            resources.directories.add(shellRoot.dir("tests/fixtures").asFile.absolutePath)
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(project(":mygo"))
    testImplementation(libs.junit)
    testImplementation(libs.org.json)
}
