import org.gradle.process.ExecOperations
import javax.inject.Inject
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

val shellRoot = rootProject.layout.projectDirectory.dir("../shell")

// Match the NDK and page size that MyGo uses for Android c-shared builds.
val deskNdk = "28.2.13676358"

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
    ndkHome.set(providers.environmentVariable("ANDROID_NDK_HOME")
        .orElse(androidComponents.sdkComponents.sdkDirectory.map { it.dir("ndk/$deskNdk").asFile.path }))
    libraries.set(layout.buildDirectory.dir("generated/shell"))
}

val noticeDir = layout.buildDirectory.dir("generated/deskNotices")
val deskNotices = tasks.register<Sync>("deskNotices") {
    from(shellRoot.dir("assets")) {
        include("**/*LICENSE*.txt", "**/*NOTICE*.md")
        into("notices")
    }
    into(noticeDir)
}
tasks.named("preBuild") { dependsOn(deskNotices) }

androidComponents {
    onVariants { variant ->
        variant.sources.jniLibs?.addGeneratedSourceDirectory(buildDesk, BuildDesk::libraries)
    }
}

android {
    ndkVersion = deskNdk
    namespace = "com.odk.shell"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.odk.shell"
        minSdk = 26
        targetSdk = 36
        versionCode = 2
        versionName = "0.1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets {
        getByName("main").assets.srcDir(noticeDir)
        getByName("test") {
            // The contract fixture stays where the desk keeps it, so both ends
            // answer to one file instead of two copies.
            resources.srcDir(shellRoot.dir("tests/fixtures"))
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
