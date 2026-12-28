package com.odk.shell

import com.odk.shell.link.AgentLink
import com.odk.shell.link.SubmitOutcome
import dev.mygo.PluginFailure
import dev.mygo.PluginReply
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executor

class DeskPluginTest {
    private class Link(val update: (JSONObject, Boolean) -> Unit) : AgentLink {
        var active = false
        val submitted = mutableListOf<Pair<String, JSONObject?>>()
        override fun start() { active = true }
        override fun stop() { active = false }
        override fun submit(text: String, replyTo: JSONObject?): SubmitOutcome {
            check(active)
            submitted.add(text to replyTo)
            return SubmitOutcome(true, null)
        }
    }

    private class Reply : PluginReply {
        var failure: String? = null
        var value: JSONObject? = null
        override fun success(result: Any?) {
            check(value == null && failure == null)
            value = result as JSONObject
        }
        override fun failure(error: PluginFailure) {
            check(value == null && failure == null)
            failure = error.code
        }
    }

    private val links = mutableListOf<Link>()
    private val published = mutableListOf<JSONObject>()
    private val tasks = mutableListOf<Runnable>()
    private var settings = 0
    private val plugin = DeskPlugin(
        open = { Link(it).also { link -> links.add(link) } },
        publish = { published.add(it) },
        settings = { ++settings; true },
        post = { it() },
        worker = Executor { tasks.add(it) },
    )

    private fun call(method: String, args: JSONObject = JSONObject()) =
        Reply().also { plugin.call(method, args, it) }

    @Test fun registrationHasNoAuthorityWithoutAHomeIntentOrActiveLink() {
        assertEquals("unavailable", call("status").value!!.getJSONObject("frame").getString("state"))
        assertEquals("refused", call("sendText", JSONObject().put("text", "hello")).value!!.getString("delivery"))
        assertNotNull(call("homeSettings").failure)
        plugin.home(true)
        assertTrue(call("status").value!!.getBoolean("home"))
        assertNull(call("homeSettings").failure)
        plugin.home(false)
        assertNotNull(call("homeSettings").failure)
        assertEquals(1, settings)
        assertTrue(links.isEmpty())
    }

    @Test fun anOldLinkCannotPublishIntoTheNewForegroundActivity() {
        plugin.start()
        plugin.start()
        val first = links.single()
        first.update(JSONObject().put("state", "idle"), true)
        assertTrue(published.last().getBoolean("development"))
        plugin.stop()
        assertFalse(first.active)
        plugin.start()
        links.last().update(JSONObject().put("state", "thinking"), false)
        val latest = published.last()
        first.update(JSONObject().put("state", "recording"), true)
        assertSame(latest, published.last())
        val current = call("status").value!!
        assertEquals(latest.getLong("revision"), current.getLong("revision"))
        assertEquals("thinking", current.getJSONObject("frame").getString("state"))
        assertFalse(current.getBoolean("development"))
    }

    @Test fun theNativeBoundaryUsesExactTextAndOneReplyReference() {
        plugin.start()
        val text = "  原始文本\n"
        val ref = JSONObject().put("messageId", "a".repeat(64)).put("sourceKey", "source").put("sourceRevision", "b".repeat(64))
        val args = JSONObject().put("text", text).put("replyTo", ref)
        val first = call("sendText", args)
        assertNull(first.value)
        assertEquals("refused", call("sendText", args).value!!.getString("delivery"))
        tasks.single().run()
        assertEquals(text to ref, links.single().submitted.single())
        assertTrue(first.value!!.getBoolean("accepted"))
        assertFalse(first.value!!.has("proof"))
    }

    @Test fun malformedOrUnrecognizedCommandsNeverReachTheTransport() {
        plugin.start()
        for (name in listOf("toggle", "proposalCommand", "submit", "sendText")) {
            assertNotNull(call(name).failure)
        }
        for (args in listOf(JSONObject().put("text", 7), JSONObject().put("text", "x").put("extra", true),
                JSONObject().put("text", "x").put("replyTo", "ref"), JSONObject().put("text", "x").put("replyTo", JSONObject()))) {
            assertNotNull(call("sendText", args).failure)
        }
        assertTrue(tasks.isEmpty())
    }

    @Test fun aStoppedSessionCannotReplayPendingWorkOrConfirmDelivery() {
        plugin.start()
        val old = call("sendText", JSONObject().put("text", "pending"))
        plugin.stop()
        plugin.start()
        tasks.single().run()
        assertFalse(old.value!!.getBoolean("accepted"))
        assertEquals("uncertain", old.value!!.getString("delivery"))
        assertTrue(links.all { it.submitted.isEmpty() })
    }
}
