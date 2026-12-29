package com.odk.shell

import android.Manifest
import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.odk.shell.link.LinkConfigReader
import com.odk.shell.link.PersonalAgentLink
import dev.mygo.PluginHost
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID

/** MyGo owns the Activity and the native desk. This application owns only Android operations. */
class DeskApplication : Application(), Application.ActivityLifecycleCallbacks {
    private lateinit var plugin: DeskPlugin
    private var foreground: Activity? = null

    override fun onCreate() {
        super.onCreate()
        val main = Handler(Looper.getMainLooper())
        plugin = DeskPlugin(
            open = ::openLink,
            networkAllowed = {
                Build.VERSION.SDK_INT < 37 || PluginHost.hasPermissions(arrayOf(Manifest.permission.ACCESS_LOCAL_NETWORK))
            },
            requestNetwork = { done ->
                if (Build.VERSION.SDK_INT >= 37) {
                    PluginHost.requestPermissions(arrayOf(Manifest.permission.ACCESS_LOCAL_NETWORK)) { done() }
                }
            },
            publish = { PluginHost.emit("odk", "status", it) },
            settings = ::openSettings,
            post = { main.post(it) },
        )
        PluginHost.register("odk", plugin)
        PluginHost.onIntent = { intent ->
            plugin.home(intent.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_HOME))
        }
        registerActivityLifecycleCallbacks(this)
    }

    private fun openLink(update: (JSONObject, Boolean) -> Unit): PersonalAgentLink? {
        val file = File(filesDir, "odk-link.json")
        val config = try {
            if (!file.isFile || file.length() > 65536) return null
            LinkConfigReader.read(file.readText())
        } catch (_: IOException) {
            null
        } ?: return null
        val machine = "android-" + Build.MODEL.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
        return PersonalAgentLink(config, machine, UUID.randomUUID().toString(), update, {})
    }

    private fun openSettings(): Boolean {
        val activity = foreground ?: return false
        for (action in listOf(Settings.ACTION_HOME_SETTINGS, Settings.ACTION_SETTINGS)) {
            try {
                activity.startActivity(Intent(action))
                return true
            } catch (_: ActivityNotFoundException) {
                continue
            } catch (_: SecurityException) {
                continue
            }
        }
        return false
    }

    override fun onActivityResumed(activity: Activity) {
        foreground = activity
        plugin.start()
    }

    override fun onActivityStopped(activity: Activity) {
        if (foreground !== activity) return
        foreground = null
        plugin.stop()
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
