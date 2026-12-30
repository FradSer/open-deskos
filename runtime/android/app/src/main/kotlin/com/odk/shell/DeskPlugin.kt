package com.odk.shell

import com.odk.shell.link.AgentLink
import com.odk.shell.link.PersonalAgentFrame
import com.odk.shell.link.PersonalAgentProtocol
import com.odk.shell.link.SubmitOutcome
import dev.mygo.MyGoPlugin
import dev.mygo.PluginFailure
import dev.mygo.PluginReply
import org.json.JSONObject
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** The Android UI thread owns the foreground link and its replies. */
internal class DeskPlugin(
    private val open: ((JSONObject, Boolean) -> Unit) -> AgentLink?,
    private val networkAllowed: () -> Boolean,
    private val requestNetwork: (() -> Unit) -> Unit,
    private val publish: (JSONObject) -> Unit,
    private val settings: () -> Boolean,
    private val post: (() -> Unit) -> Unit,
    private val worker: Executor = Executors.newSingleThreadExecutor(),
) : MyGoPlugin {
    private class Pending(val reply: PluginReply) {
        // Either stop cancels the queued turn or the worker takes it for submission.
        private val queued = AtomicBoolean(true)
        fun take() = queued.getAndSet(false)
    }

    private var link: AgentLink? = null
    private var requesting = false
    private var pending: Pending? = null
    private var epoch = 0L
    private var revision = 1L
    private var home = false
    private var development = false
    private var frame = unavailable()

    fun start() {
        val allowed = networkAllowed()
        if (link != null) {
            if (allowed) return
            stop()
        }
        requesting = false
        val owner = ++epoch
        val candidate = open { value, dev ->
            post {
                if (owner == epoch && link != null) {
                    frame = value
                    development = dev
                    changed()
                }
            }
        }
        // Reading the configuration is local. Only start() opens a socket.
        val needsNetwork = candidate != null && !allowed
        if (needsNetwork != frame.optBoolean("needsLocalNetwork")) {
            frame = unavailable()
            if (needsNetwork) frame.put("needsLocalNetwork", true)
            changed()
        }
        if (allowed) {
            link = candidate
            link?.start()
        }
    }

    fun stop() {
        ++epoch
        requesting = false
        val request = pending
        pending = null
        val cancelled = request?.take() == true
        val previous = link
        link = null
        previous?.stop()
        request?.reply?.success(outcome(false, uncertain = !cancelled))
        development = false
        frame = unavailable()
        changed()
    }

    fun home(show: Boolean) {
        if (home == show) return
        home = show
        changed()
    }

    private fun unavailable() = PersonalAgentFrame.unavailable("Personal Agent link unavailable")

    private fun snapshot() = JSONObject().put("revision", revision).put("home", home)
        .put("development", development).put("frame", frame)

    private fun changed() {
        ++revision
        publish(snapshot())
    }

    private fun outcome(accepted: Boolean, uncertain: Boolean = false): JSONObject {
        val delivery = when {
            accepted -> "accepted"
            uncertain -> "uncertain"
            else -> "refused"
        }
        return JSONObject().put("accepted", accepted).put("delivery", delivery)
    }

    override fun call(method: String, args: JSONObject, reply: PluginReply) {
        when {
            method == "status" && args.length() == 0 -> reply.success(snapshot())
            method == "requestNetwork" && args.length() == 0 && link == null && frame.optBoolean("needsLocalNetwork") -> {
                if (!requesting) {
                    requesting = true
                    val owner = epoch
                    requestNetwork {
                        if (owner == epoch) start()
                    }
                }
                reply.success(snapshot())
            }
            method == "homeSettings" && args.length() == 0 && home -> {
                if (settings()) reply.success(JSONObject())
                else reply.failure(PluginFailure("Unavailable"))
            }
            method == "sendText" -> send(args, reply)
            else -> reply.failure(PluginFailure("Unsupported"))
        }
    }

    private fun send(args: JSONObject, reply: PluginReply) {
        val text = args.opt("text") as? String
        val ref = args.optJSONObject("replyTo")
        if (text == null || args.length() != (if (ref == null) 1 else 2) ||
            (ref != null && !PersonalAgentProtocol.validReplyTo(ref))) {
            reply.failure(PluginFailure("InvalidRequest"))
            return
        }
        val owner = link
        if (owner == null || pending != null) {
            reply.success(outcome(false))
            return
        }
        val request = Pending(reply)
        pending = request
        worker.execute {
            if (!request.take()) return@execute
            val result = try {
                owner.submit(text, ref)
            } catch (_: Exception) {
                SubmitOutcome(false, null, uncertain = true)
            }
            post {
                if (pending === request) {
                    pending = null
                    reply.success(outcome(result.accepted, result.uncertain))
                }
            }
        }
    }
}
