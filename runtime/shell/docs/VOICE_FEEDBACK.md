# Voice feedback contract

The Personal Agent owns recording, transcription, execution and response. [PERSONAL_AGENT_DEPLOYMENT](PERSONAL_AGENT_DEPLOYMENT.md) owns host configuration. [Personal Agent README](../../../integrations/personal-agent/README.md) owns coordination and Hosted Pi operations.

## MIC and navigation

| State | MIC result |
| --- | --- |
| Idle, error, or unavailable | Request recording once |
| Recording | Submit recording |
| Starting, sending, transcribing, or thinking | No operation |
| Pending control receipt | No operation |

The resident panel displays voice state, input, replies, and recovery. Personal Agent has no popup, modal, command menu, or floating configuration form.
The native desk sends MIC requests through the private desktop service channel.
The service rejects busy states and duplicate pending toggles.
Only the matching rejection can release a pending input.
A linked Android display accepts text and has no microphone permission.
Status changes do not capture focus, make Apps inert, or block navigation. Back and Escape retain normal App behavior.
The inline composer provides Send and Cancel during recording. Escape cancels recording only when no foreground App owns that key.

An accepted operation retains its pending guard until its receipt settles. A failed operation permits an explicit retry.
Reconnection never replays MIC. Status queries and explicit transitions remain immediate.

## Recording

- Listening shows one microphone icon and one status line. A line below measures input amplitude; it is not speech probability or progress.
- Recording has no duration deadline. Manual MIC submits. Local WebRTC/libfvad WASM submits after about 1.2 seconds of classified silent audio after speech. Count audio frames, not callback gaps.
- Silence before speech keeps Listening active. Do not submit an empty turn.
- Speech onset requires three consecutive voiced frames with RMS amplitude of at least 0.003. Startup impulses do not arm submission.
- Windows cancels recordings without confirmed speech before upload. This includes manual submission and the display recording bound.
- Stream audio to disk. Refuse uploads above 25,000,000 bytes with an explicit error. Do not truncate speech or store unbounded audio in memory.
- Provider transcription keeps its existing 45-second timeout. This differs from the recording lifetime.

## Transcript and streaming

Show normalized input above Working before execution output. Use literal text and a neutral microphone icon beside the first line. Keep the accessible name `Spoken input`; do not add a visible You label.

Show actual public assistant text as it arrives. Exclude thinking, tool arguments and raw results. Keep successful messages from the current request with blank-line separators. A discarded retry removes only its failed attempt's partial text; it must preserve successful earlier messages. Do not reuse a prior request as fallback.

Completion retains the input and reply in the conversation. A new request uses a separate conversation turn. Failure keeps input and explicit recovery text. Aborted, failed or exhausted overflow recovery is failure even if the SDK prompt promise resolves. A final `length` outcome without successful recovery cannot claim completion.

Follow new text only when the reader is already at the bottom. Preserve a manual reading position. Identical snapshots retain the reply view and scroll state. Background updates preserve focus and the current App.

Replies use safe Markdown headings, lists, quotes, code and tables. Disable raw HTML and executable URLs. Links show labels/addresses as inert text. Images show alt text without loading assets. Preserve theme/type/geometry contracts.

## Status protocol

| Field/bound | Contract |
| --- | --- |
| `transcript` | Plain string, at most 4096 UTF-16 code units, with an explicit truncation notice |
| `message` | At most 16384 code units, with an explicit truncation notice |
| Frame | At most 131072 UTF-8 bytes, including worst-case JSON escaping |
| Publication | Coalesce streaming to about 10 Hz; publish transitions and final state immediately |

While thinking, `message` holds accumulated public text. Idle holds the completed response. Error holds safe recovery text. Validate types and bounds in the client. Reject callbacks for finished or replaced requests. Clear transcripts on new recording and shutdown. Remove timers and SDK subscriptions on every outcome.

## Language and provider contract

Keep the original characters and punctuation after transcript validation.
Trim only surrounding whitespace. Use the same text for the display and agent.
The agent follows the language of the owner.

The default language setting is `auto`.
Use a two-letter or three-letter lowercase code for an explicit language.
`ODK_PERSONAL_AGENT_STT_PROMPT` accepts up to 1024 UTF-16 code units of optional context.
The resident sends no example when this setting is empty or absent.

- Standard OpenAI-style recognition sends multipart audio. Omit language for `auto`.
- The known loopback whisper.cpp `/inference` endpoint requires explicit `auto`; omission selects its English default. Send `translate=false` only to that local contract.
- Aliyun/Qwen ASR sends inline WAV as `data:audio/wav;x-pcm-16bit;base64,…`. Context is a system message; omit it if empty. Explicit language supplies a hint; `auto` enables language identification. Keep inverse text normalization off so product digits are not rewritten.

Declare the provider; never infer it from a URL. A wrong credential, missing audio or wrong DirectShow device reports failure without an invented transcript. [ADR-0030](ARCHITECTURE.md#adr-0030) records the provider decision.

## Verification and limits

Use the service and recorder tests for shutdown, backpressure, disk failure, voice detection and manual submission.
Check transcript ordering, streaming and frame limits on the private socket.
Use MyGo tests for input guards, inline controls, Markdown, focus and scrolling.

Run these checks from `runtime/shell/`.

```sh
node --test tests/personal-agent-client.test.js tests/voice-stream-integration.test.js tests/system-channel-plugins.test.js
go test ./internal/agentui ./internal/desk ./internal/mobile
```

The [Personal Agent](../../../integrations/personal-agent/README.md) owns the resident and relay tests.
Fixtures cannot establish acoustic accuracy, recognition quality or hardware performance.
Get separate authorization for live capture, provider calls and deployment.
Check physical MIC, Remote, touch and accessibility announcements on the target host.
