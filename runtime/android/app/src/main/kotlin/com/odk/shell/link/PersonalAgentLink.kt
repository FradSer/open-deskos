package com.odk.shell.link

import org.json.JSONObject
import java.io.FilterInputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

sealed class LinkState {
    data object Connecting : LinkState()
    data class Live(val development: Boolean) : LinkState()
    data class Dropped(val reason: String) : LinkState()
}

data class SubmitOutcome(val accepted: Boolean, val reason: String?, val uncertain: Boolean = false)

interface AgentLink {
    fun start()
    fun stop()
    fun submit(text: String, replyTo: JSONObject? = null): SubmitOutcome
}

/**
 * The one outbound link the phone holds to its desk.
 *
 * The desk generates the content; this client only carries the frames, and it
 * reports an honest unavailable state the moment the link drops. A dropped link
 * reconnects with a growing wait and cannot lose the newest frame it already has.
 */
class PersonalAgentLink(
    private val config: LinkConfig,
    private val machine: String,
    private val sessionId: String,
    private val onFrame: (JSONObject, Boolean) -> Unit,
    private val onState: (LinkState) -> Unit,
) : AgentLink {
    private class PendingSubmit(val requestId: String, val firstFrameSHA256: String) {
        val challenge = CountDownLatch(1)
        val receipt = CountDownLatch(1)
        @Volatile var nonce: String? = null
        @Volatile var accepted: Boolean? = null
        @Volatile var reason: String? = null
    }

    private val running = AtomicBoolean(false)
    private var worker: Thread? = null
    @Volatile private var socket: Socket? = null
    @Volatile private var output: OutputStream? = null
    private var attempt = 0
    @Volatile private var frame: JSONObject = PersonalAgentFrame.unavailable(NO_LINK)
    @Volatile private var development = false
    @Volatile private var pendingSubmit: PendingSubmit? = null
    private val submitLock = Any()

    fun currentFrame(): JSONObject = frame

    fun isDevelopment(): Boolean = development

    override fun start() {
        if (!running.compareAndSet(false, true)) return
        worker = Thread({ loop() }, "odk-personal-agent-link").apply {
            isDaemon = true
            start()
        }
    }

    override fun stop() {
        running.set(false)
        worker?.interrupt()
        closeSocket()
        failPending("The link was closed")
    }

    /** One owner turn at a time, answered by the desk's own generator. */
    override fun submit(text: String, replyTo: JSONObject?): SubmitOutcome {
        if (text.trim().isEmpty() || text.toByteArray(Charsets.UTF_8).size > 16 * 1024 || Regex("[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]").containsMatchIn(text)) return SubmitOutcome(false, "Invalid owner text")
        if (replyTo != null && !PersonalAgentProtocol.validReplyTo(replyTo)) return SubmitOutcome(false, "Invalid reply reference")
        val credential = config.controlCredential ?: return SubmitOutcome(false, NO_CONTROL)
        val requestId = "request-" + java.util.UUID.randomUUID().toString()
        val firstFrame = PersonalAgentProtocol.controlHello(machine, sessionId, requestId, text, replyTo)
        val request = PendingSubmit(requestId, PersonalAgentProtocol.frameDigest(firstFrame.toByteArray(Charsets.UTF_8)))
        synchronized(submitLock) {
            if (pendingSubmit != null) return SubmitOutcome(false, "A turn is already in flight")
            pendingSubmit = request
        }
        try {
            if (!writeLine(firstFrame)) return SubmitOutcome(false, NO_LINK)
            if (!request.challenge.await(CHALLENGE_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                return SubmitOutcome(false, request.reason ?: "The desk did not open a challenge")
            }
            val nonce = request.nonce ?: return SubmitOutcome(false, request.reason ?: "The desk did not open a challenge")
            val proof = PersonalAgentProtocol.proof(credential, PersonalAgentProtocol.transcript(nonce, request.firstFrameSHA256))
            if (!writeLine(PersonalAgentProtocol.submit(request.requestId, proof))) return SubmitOutcome(false, NO_LINK, uncertain = true)
            if (!request.receipt.await(RECEIPT_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                return SubmitOutcome(false, "The desk did not confirm the turn", uncertain = true)
            }
            return SubmitOutcome(request.accepted == true, request.reason, uncertain = request.accepted == null)
        } catch (_: InterruptedException) {
            return SubmitOutcome(false, "The turn was cancelled", uncertain = true)
        } finally {
            synchronized(submitLock) { pendingSubmit = null }
        }
    }

    private fun loop() {
        while (running.get()) {
            try {
                onState(LinkState.Connecting)
                val connection = Socket()
                socket = connection
                if (!running.get()) return
                connection.connect(InetSocketAddress(config.host, config.port), CONNECT_TIMEOUT_MS)
                if (!running.get()) return
                val hello = PersonalAgentProtocol.hello(machine, sessionId, config.reportToken)
                check(writeLine(hello, connection.outputStream)) { NO_LINK }
                val reader = frameReader(connection)
                while (running.get()) {
                    val line = reader.readLine() ?: break
                    if (line.isNotBlank()) handle(line, connection)
                }
                if (running.get()) throw IllegalStateException("The desk closed the link")
            } catch (error: Exception) {
                if (!running.get()) return
                development = false
                frame = PersonalAgentFrame.unavailable(NO_LINK)
                onFrame(frame, false)
                onState(LinkState.Dropped(error.message ?: "The link failed"))
                failPending("The link dropped before the desk answered")
            } finally {
                closeSocket()
            }
            if (!running.get()) return
            try {
                Thread.sleep(LinkBackoff.delayMs(attempt++))
            } catch (_: InterruptedException) {
                return
            }
        }
    }

    private fun frameReader(connection: Socket): BoundedLineReader {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(CONNECT_TIMEOUT_MS.toLong())
        // Apply the remaining budget on each buffer refill. Partial records must not extend the handshake.
        return BoundedLineReader(object : FilterInputStream(connection.inputStream) {
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (output == null) {
                    val remaining = deadline - System.nanoTime()
                    check(remaining > 0) { "No initial desk frame" }
                    connection.soTimeout = TimeUnit.NANOSECONDS.toMillis(remaining).toInt().coerceAtLeast(1)
                }
                return super.read(buffer, offset, length)
            }
        })
    }

    private fun handle(line: String, connection: Socket) {
        val record = try { JSONObject(line) } catch (_: Exception) { return }
        // Another protocol version is refused through the drop path, so the phone
        // states the reason and reconnects with its growing wait.
        PersonalAgentProtocol.versionRefusal(record)?.let { reason -> throw IllegalStateException(reason) }
        when (record.optString("type")) {
            PersonalAgentProtocol.READY -> Unit
            PersonalAgentProtocol.FRAME -> {
                val next = PersonalAgentFrame.project(record.optJSONObject("frame")) { error(it) }
                // A ready record alone carries no desk state. Publish the sender only with the first valid frame.
                if (output == null) {
                    connection.soTimeout = 0
                    output = connection.outputStream
                    attempt = 0
                }
                development = record.optBoolean("development", false)
                frame = next
                onFrame(frame, development)
                onState(LinkState.Live(development))
            }
            PersonalAgentProtocol.CHALLENGE -> {
                pendingSubmit?.let { request ->
                    if (record.optString("requestId") != request.requestId) return@let
                    if (record.optString("firstFrameSHA256") != request.firstFrameSHA256 ||
                        record.optString("domain") != PersonalAgentProtocol.CONTROL_DOMAIN ||
                        record.optString("algorithm") != "hmac-sha256" ||
                        !Regex("[a-f0-9]{64}").matches(record.optString("nonce"))) {
                        request.reason = "The desk challenge did not match the original command"
                    } else request.nonce = record.getString("nonce")
                    request.challenge.countDown()
                }
            }
            PersonalAgentProtocol.RECEIPT -> {
                pendingSubmit?.let { request ->
                    if (record.optString("requestId") == request.requestId) {
                        request.accepted = PersonalAgentProtocol.acceptedOf(record)
                        request.receipt.countDown()
                    }
                }
            }
            PersonalAgentProtocol.ERROR -> {
                val named = record.optString("requestId")
                val reason = PersonalAgentProtocol.refusalReason(record) ?: "The desk refused the turn"
                val request = pendingSubmit
                if (request == null) {
                    if (named.isNotEmpty()) return // A late result belongs only to its old request.
                    throw IllegalStateException(reason)
                }
                if (named.isNotEmpty() && named != request.requestId) return
                request.reason = reason
                // After submission, only a receipt can establish delivery.
                request.challenge.countDown()
                request.receipt.countDown()
            }
        }
    }

    private fun failPending(reason: String) {
        val request = pendingSubmit ?: return
        if (request.reason == null) request.reason = reason
        request.challenge.countDown()
        request.receipt.countDown()
    }

    private fun writeLine(record: String, stream: OutputStream? = output): Boolean {
        if (stream == null) return false
        return try {
            synchronized(this) { stream.write((record + "\n").toByteArray(Charsets.UTF_8)); stream.flush() }
            true
        } catch (_: Exception) {
            closeSocket()
            false
        }
    }

    private fun closeSocket() {
        try { socket?.close() } catch (_: Exception) { }
        socket = null
        output = null
    }

    private companion object {
        const val CONNECT_TIMEOUT_MS = 5000
        const val CHALLENGE_TIMEOUT_MS = 5000L
        const val RECEIPT_TIMEOUT_MS = 15000L
        const val NO_LINK = "Personal Agent link unavailable"
        const val NO_CONTROL = "This phone holds no control credential"
    }
}
