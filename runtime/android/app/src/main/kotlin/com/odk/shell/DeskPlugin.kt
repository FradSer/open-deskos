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

/** One foreground link. All state except the blocking submit runs on the Android UI thread. */
internal class DeskPlugin(
    private val open: ((JSONObject, Boolean) -> Unit) -> AgentLink?,
    private val publish: (JSONObject) -> Unit,
    private val settings: () -> Boolean,
    private val post: (() -> Unit) -> Unit,
    private val worker: Executor = Executors.newSingleThreadExecutor(),
) : MyGoPlugin {
    @Volatile private var link: AgentLink? = null
    private var pending: PluginReply? = null
    private var epoch = 0L
    private var revision = 1L
    private var home = false
    private var development = false
    private var frame = unavailable()

    fun start() {
        if (link != null) return
        val owner = ++epoch
        link = open { value, dev ->
            post {
                if (owner == epoch) {
                    frame = value
                    development = dev
                    changed()
                }
            }
        }
        link?.start()
    }

    fun stop() {
        ++epoch
        val previous = link
        link = null
        previous?.stop()
        pending?.success(outcome(false, uncertain = true))
        pending = null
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
        pending = reply
        worker.execute {
            if (link !== owner) return@execute
            val result = try {
                owner.submit(text, ref)
            } catch (_: Exception) {
                SubmitOutcome(false, null, uncertain = true)
            }
            post {
                if (pending === reply) {
                    pending = null
                    reply.success(outcome(result.accepted, result.uncertain))
                }
            }
        }
    }
}
