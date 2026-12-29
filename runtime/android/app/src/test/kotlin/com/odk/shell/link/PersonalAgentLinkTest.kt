package com.odk.shell.link

import com.odk.shell.fixtureJson
import org.json.JSONObject
import org.junit.Assert.assertEquals
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The phone's own refusal, which no desk can be asked about: a phone without the
 * control credential never presents a turn, and it says so instead of claiming a
 * delivery nobody confirmed.
 */
class PersonalAgentLinkTest {
    private val fixture = fixtureJson("personal-agent-v1.json")

    private fun link(config: LinkConfig): PersonalAgentLink = PersonalAgentLink(
        config,
        fixture.getJSONObject("read").getJSONObject("hello").getString("machine"),
        fixture.getJSONObject("read").getJSONObject("hello").getString("sessionId"),
        { _, _ -> },
        { },
    )

    @Test
    fun aPhoneWithoutAControlCredentialRefusesItsOwnTurn() {
        val link = link(LinkConfig(host = "127.0.0.1", port = 9, reportToken = "report-token", controlCredential = null))
        try {
            val outcome = link.submit("Summarise the desk")
            assertFalse(outcome.accepted)
            assertTrue(outcome.reason!!.contains("control credential"))
        } finally {
            link.stop()
        }
    }

    @Test
    fun aPhoneWithoutALinkReportsUnavailableRatherThanADelivery() {
        val link = link(LinkConfig(host = "127.0.0.1", port = 9, reportToken = "report-token", controlCredential = "control-secret"))
        try {
            val frame = link.currentFrame()
            assertTrue(frame.getString("state") == "unavailable")
            assertTrue(frame.getString("message").isNotEmpty())
        } finally {
            link.stop()
        }
    }
    @Test
    fun aRefusedHandshakeKeepsItsReasonWithoutAPendingOwnerTurn() {
        val server = java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        server.soTimeout = 2000
        val thread = Thread {
            server.accept().use { socket ->
                socket.soTimeout = 2000
                socket.getInputStream().bufferedReader(Charsets.UTF_8).readLine()
                socket.getOutputStream().write("{\"v\":1,\"type\":\"error\",\"reason\":\"token refused\"}\n".toByteArray(Charsets.UTF_8))
                socket.getOutputStream().flush()
            }
        }.apply { isDaemon = true; start() }
        val dropped = java.util.concurrent.ArrayBlockingQueue<String>(1)
        val link = PersonalAgentLink(LinkConfig("127.0.0.1", server.localPort, "wrong-report-token", null), "phone", "read-session", { _, _ -> }, { state ->
            if (state is LinkState.Dropped) dropped.offer(state.reason)
        })
        try {
            link.start()
            org.junit.Assert.assertEquals("token refused", dropped.poll(2, java.util.concurrent.TimeUnit.SECONDS))
        } finally { link.stop(); server.close(); thread.join(2000) }
    }

    @Test
    fun onlyTheFirstValidFrameRestartsTheRetrySchedule() {
        val ready = """{"v":1,"type":"personal-agent-ready"}"""
        val frames = LinkedBlockingQueue<String>()
        val dropped = LinkedBlockingQueue<String>()
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            server.soTimeout = 3500
            val link = PersonalAgentLink(LinkConfig("127.0.0.1", server.localPort, "report", null), "phone", "session",
                { frame, _ -> if (frame.optString("state") == "idle") frames.add(frame.getString("message")) },
                { if (it is LinkState.Dropped) dropped.add(it.reason) })
            fun reply(vararg lines: String): Long {
                val start = System.nanoTime()
                server.accept().use { socket ->
                    socket.soTimeout = 2000
                    check(socket.getInputStream().bufferedReader().readLine() != null)
                    socket.getOutputStream().write(lines.joinToString("\n", postfix = "\n").toByteArray())
                }
                check(dropped.poll(2, TimeUnit.SECONDS) != null)
                return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)
            }
            try {
                link.start()
                reply("""{"v":1,"type":"error","reason":"token refused"}""")
                assertTrue(reply(ready) >= 900)
                assertTrue(reply(ready,
                    """{"v":1,"type":"personal-agent","frame":{"state":"idle","message":"first"}}""",
                    """{"v":1,"type":"personal-agent","frame":{"state":"idle","message":"next"}}""") >= 1800)
                assertEquals(listOf("first", "next"), frames.toList())
                // Without a reset the next connection would take four seconds.
                reply(ready)
            } finally { link.stop() }
        }
    }

    @Test
    fun aReadyRecordAndPartialFrameCannotKeepTheHandshakeAlive() {
        val states = LinkedBlockingQueue<LinkState>()
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            server.soTimeout = 2000
            val link = PersonalAgentLink(LinkConfig("127.0.0.1", server.localPort, "report", "control"), "phone", "session",
                { _, _ -> }, { states.add(it) })
            try {
                link.start()
                server.accept().use { socket ->
                    socket.soTimeout = 2000
                    socket.getInputStream().bufferedReader().readLine()
                    socket.getOutputStream().write("{\"v\":1,\"type\":\"personal-agent-ready\"}\n".toByteArray())
                    assertEquals(LinkState.Connecting, states.poll())
                    assertNull(states.poll(3, TimeUnit.SECONDS))
                    assertEquals("Personal Agent link unavailable", link.submit("draft").reason)
                    socket.getOutputStream().write('{'.code)
                    assertTrue(states.poll(4, TimeUnit.SECONDS) is LinkState.Dropped)
                    assertEquals(-1, socket.getInputStream().read())
                }
            } finally { link.stop() }
            assertNull(states.poll(1200, TimeUnit.MILLISECONDS))
        }
    }

    @Test
    fun anInvalidFrameCannotMarkTheLinkLive() {
        val states = LinkedBlockingQueue<LinkState>()
        withDesk({ socket ->
            socket.getInputStream().bufferedReader().readLine()
            socket.getOutputStream().write("{\"v\":1,\"type\":\"personal-agent\",\"frame\":{\"state\":\"bad\"}}\n".toByteArray())
        }) { port ->
            val link = PersonalAgentLink(LinkConfig("127.0.0.1", port, "report", null), "phone", "session",
                { _, _ -> }, { states.add(it) })
            try {
                link.start()
                assertEquals(LinkState.Connecting, states.poll(2, TimeUnit.SECONDS))
                assertTrue(states.poll(2, TimeUnit.SECONDS) is LinkState.Dropped)
            } finally { link.stop() }
        }
    }

    @Test
    fun lateNamedErrorsDoNotDropAHealthyReadConnection() {
        withDesk({ socket ->
            val reader = socket.getInputStream().bufferedReader(Charsets.UTF_8)
            reader.readLine()
            val writer = socket.getOutputStream().bufferedWriter(Charsets.UTF_8)
            writer.write("{\"v\":1,\"type\":\"error\",\"requestId\":\"old-turn\",\"reason\":\"old refusal\"}\n")
            writer.write("{\"v\":1,\"type\":\"personal-agent\",\"frame\":{\"state\":\"idle\",\"message\":\"still live\"}}\n")
            writer.flush()
            while (reader.readLine() != null) { }
        }) { port ->
            val live = java.util.concurrent.CountDownLatch(1)
            val dropped = java.util.concurrent.atomic.AtomicBoolean(false)
            val link = PersonalAgentLink(LinkConfig("127.0.0.1", port, "report", null), "phone", "session", { frame, _ ->
                if (frame.optString("message") == "still live") live.countDown()
            }, { if (it is LinkState.Dropped) dropped.set(true) })
            try { link.start(); assertTrue(live.await(2, java.util.concurrent.TimeUnit.SECONDS)); assertFalse(dropped.get()) }
            finally { link.stop() }
        }
    }

    @Test
    fun anActiveMatchingErrorRefusesOnlyItsPendingOwnerTurn() {
        val credential = fixture.getJSONObject("control").getString("credential")
        withDesk({ socket ->
            val reader = socket.getInputStream().bufferedReader(Charsets.UTF_8)
            reader.readLine()
            val writer = socket.getOutputStream().bufferedWriter(Charsets.UTF_8)
            writer.write("{\"v\":1,\"type\":\"personal-agent\",\"frame\":{\"state\":\"idle\",\"message\":\"ready\"}}\n"); writer.flush()
            val raw = reader.readLine()
            val first = org.json.JSONObject(raw)
            val digest = PersonalAgentProtocol.frameDigest(raw.toByteArray(Charsets.UTF_8))
            val nonce = "a".repeat(64)
            val challenge = org.json.JSONObject().put("v", 2).put("type", "challenge").put("requestId", first.getString("requestId"))
                .put("domain", PersonalAgentProtocol.CONTROL_DOMAIN).put("algorithm", "hmac-sha256").put("nonce", nonce).put("firstFrameSHA256", digest)
            writer.write(challenge.toString() + "\n"); writer.flush()
            val submit = org.json.JSONObject(reader.readLine())
            assertTrue(PersonalAgentProtocol.proofMatches(credential, PersonalAgentProtocol.transcript(nonce, digest), submit.getString("proof")))
            val refusal = org.json.JSONObject().put("v", 1).put("type", "error").put("requestId", first.getString("requestId")).put("reason", "control refused\n\u0000")
            writer.write(refusal.toString() + "\n"); writer.flush()
            while (reader.readLine() != null) { }
        }) { port ->
            val ready = java.util.concurrent.CountDownLatch(1)
            val dropped = java.util.concurrent.atomic.AtomicBoolean(false)
            val link = PersonalAgentLink(LinkConfig("127.0.0.1", port, "report", credential), "phone", "session", { _, _ -> ready.countDown() }, { if (it is LinkState.Dropped) dropped.set(true) })
            try {
                link.start(); assertTrue(ready.await(2, java.util.concurrent.TimeUnit.SECONDS))
                val outcome = link.submit("one original owner turn")
                assertFalse(outcome.accepted)
                org.junit.Assert.assertEquals("control refused", outcome.reason)
                assertFalse(dropped.get())
            } finally { link.stop() }
        }
    }

    @Test
    fun onlyAnExplicitReceiptConfirmsAnOwnerTurn() {
        val credential = fixture.getJSONObject("control").getString("credential")
        val text = "  准确的正文\n"
        val ref = JSONObject().put("messageId", "a".repeat(64)).put("sourceKey", "source").put("sourceRevision", "b".repeat(64))
        for (accepted in listOf(true, false, "true", null)) {
            withDesk({ socket ->
                val reader = socket.getInputStream().bufferedReader(Charsets.UTF_8)
                val writer = socket.getOutputStream().bufferedWriter(Charsets.UTF_8)
                val hello = JSONObject(reader.readLine())
                assertEquals("report", hello.getString("token"))
                writer.write("""{"v":1,"type":"personal-agent","frame":{"state":"idle"}}""" + "\n")
                writer.flush()
                val raw = reader.readLine()
                val first = JSONObject(raw)
                val requestId = first.getString("requestId")
                assertEquals(text, first.getString("text"))
                com.odk.shell.assertJsonEquals("reply", ref, first.getJSONObject("replyTo"))
                val digest = PersonalAgentProtocol.frameDigest(raw.toByteArray(Charsets.UTF_8))
                val nonce = "f".repeat(64)
                val challenge = JSONObject().put("v", 2).put("type", "challenge").put("requestId", requestId)
                    .put("domain", PersonalAgentProtocol.CONTROL_DOMAIN).put("algorithm", "hmac-sha256")
                    .put("nonce", nonce).put("firstFrameSHA256", digest)
                writer.write(challenge.toString() + "\n")
                writer.flush()
                val submit = JSONObject(reader.readLine())
                assertEquals(requestId, submit.getString("requestId"))
                val transcript = PersonalAgentProtocol.transcript(nonce, digest)
                assertTrue(PersonalAgentProtocol.proofMatches(credential, transcript, submit.getString("proof")))
                if (accepted != null) {
                    val receipt = JSONObject().put("v", 1).put("type", "personal-agent-receipt")
                        .put("requestId", requestId).put("accepted", accepted)
                    writer.write(receipt.toString() + "\n")
                    writer.flush()
                }
            }) { port ->
                val ready = CountDownLatch(1)
                val link = PersonalAgentLink(LinkConfig("127.0.0.1", port, "report", credential),
                    "phone", "session", { _, _ -> ready.countDown() }, {})
                try {
                    link.start()
                    assertTrue(ready.await(2, TimeUnit.SECONDS))
                    val receipt = link.submit(text, ref)
                    assertEquals(accepted == true, receipt.accepted)
                    assertEquals(accepted !is Boolean, receipt.uncertain)
                } finally {
                    link.stop()
                }
            }
        }
    }

    private fun withDesk(script: (java.net.Socket) -> Unit, check: (Int) -> Unit) {
        val server = java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        server.soTimeout = 2000
        val failure = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
        val worker = Thread {
            try { server.accept().use { socket -> socket.soTimeout = 3000; script(socket) } }
            catch (error: Throwable) { failure.set(error) }
        }.apply { isDaemon = true; start() }
        try { check(server.localPort) }
        finally { server.close(); worker.join(3500) }
        failure.get()?.let { throw AssertionError("The isolated test desk failed", it) }
        assertFalse(worker.isAlive)
    }

}
