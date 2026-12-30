Feature: Resident push-to-talk coding agent
  Scenario: The shared bridge port selects local transcription
    Given the resident uses the OpenAI provider without an explicit transcription URL
    When ODK_STT_PORT is 01784
    Then the resident uses http://127.0.0.1:1784/inference without a credential
    When the operator supplies an explicit transcription URL
    Then the resident uses that URL

  Scenario: Select local transcription after a cloud or vocabulary migration
    Given legacy voice settings specify a cloud provider, URL, language and prompt
    When the operator selects the shared port, the openai provider and automatic language detection
    And the current URL and prompt settings are explicitly empty
    Then the resident selects the local bridge with no vocabulary or cloud credential

  Scenario: An invalid bridge port disables voice only
    Given ODK_STT_PORT is empty, malformed, below 1 or above 65535
    When the resident starts
    Then it reports ODK_STT_PORT and selects no transcription endpoint
    And the Personal Agent remains available for text

  Scenario: An explicit transcription URL cannot select port zero
    Given ODK_PERSONAL_AGENT_STT_URL specifies port 0
    When the resident starts
    Then it reports ODK_PERSONAL_AGENT_STT_URL and selects no transcription endpoint

  Scenario: Verify a generated voice sample with a local transcription service
    Given the operator sets ODK_PERSONAL_AGENT_STT_URL to a loopback /inference endpoint
    When the resident runs the live voice check
    Then the resident sends the generated WAV to that endpoint without credentials
    And the check requires the transcript, the data read and the answer from the selected Pi model
    And no microphone or Jev classifier participates
    When the operator specifies an invalid or remote URL
    Then the check fails without sending audio to another provider
    When the operator omits the URL
    Then the check keeps the Aliyun transcription service

  Scenario: A typed follow-up after restart retains a spoken turn
    Given the resident transcribes a spoken request and returns a reply
    When the owner restarts the resident and types another request
    Then each request passes through tool selection and the assistant once
    And the second model request includes the original transcript and the first reply
    And the host does not repeat transcription or store the recording with the conversation

  Scenario: A recognition error and the downstream result have separate checks
    Given the local service transcribes the requested sensor with a homophone
    And the resident reads the correct sensor and reports its value
    When the live voice check grades the completed turn
    Then the transcript and the overall case fail
    And the report retains the tool, data link, provider and answer checks
    And the report contains no transcript or answer text

  Scenario: Speech and typed messages share one foreground turn
    Given the resident accepts a typed message or reserves the microphone
    When processing succeeds or fails after recording cleanup
    Then one foreground turn releases the recommendation watch
    And a late callback cannot release a newer turn
    And a failed cleanup prevents another capture until the host releases the device

  Scenario: The speech provider returns several transcript fragments
    Given a recording is within the upload limit
    When the declared provider returns message fragments or a list of sentences
    Then all fragments reach the same user turn in order
    And the resident preserves Chinese word boundaries and spaces between English sentences
    And a malformed or cancelled result cannot start a turn

  Scenario: A speech provider returns only part of a command
    Given a transcript contains valid text and a fragment with missing or null text
    When the resident reads the fragments
    Then it reports a transcription failure without sending the remaining words to the assistant
    And a provider that reports a truncated or failed choice cannot start a turn
    But a complete transcript can contain empty text fragments or omit the finish reason

  Scenario: A speech provider stops responding
    Given a standalone client has no other active event source
    When the transport never responds or the response body stops sending data
    Then the deadline cancels the provider request and any pending body
    And the caller receives a safe error without waiting for the provider

  Scenario: Every transcription has its own private Durable task
    Given the host has bounded a recording for the declared local or cloud service
    When the host transcribes the recording or the provider fails
    Then Pi starts one task and closes its memory store without a retry
    And the task records no audio, transcript, credential, path, or provider message
    And it creates no conversation entries or model submissions
    And both transports reject an invalid service URL before they read the recording

  Scenario: A capture startup impulse does not become a spoken turn
    Given microphone startup produces one loud frame and low-energy classifier hangover
    When classified silence follows before confirmed speech
    Then listening remains active without submitting audio
    And speech starts only after three consecutive voiced frames above the noise floor
    And all audio remains in the recording, including the first speech frames

  Scenario: A display never uploads unconfirmed speech
    Given a recording contains no confirmed speech
    When the owner submits it or the display reaches its recording bound
    Then the display cancels its lease without audio upload or transcription
    And speech confirmation includes samples drained during stop

  Scenario: A Windows display shows its measured microphone level
    Given the central service has reserved a recording turn for the display
    When the display recorder measures audio amplitude
    Then local status subscribers receive its finite bounded level
    And ending recording resets the level to zero
    And a disconnected or retired recorder cannot change the level

  Scenario: A display records only after the central service reserves its turn
    Given local and display microphones share one central owner turn
    When a display requests recording through its authenticated connection
    Then the service synchronously reserves one connection-bound recording lease
    And the display starts capture only after its matching start receipt
    And another display or local typed turn cannot acquire that turn
    And any owner's stop action requests the recording source to finish without awaiting uploaded audio

  Scenario: Central transcription requires a complete bounded recording
    Given an accepted display recording lease
    When its ordered audio chunks and final frame arrive
    Then only a complete PCM16 WAV at 16000 Hz with one channel reaches transcription
    And audio stays within sixty seconds and each base64 chunk within 2048 characters
    And transcription and inference run only on the central service
    And invalid audio, expired leases and pre-handoff disconnects cancel without transcription or inference
    And temporary recordings are private and removed after use

  Scenario: Display reconnects never replay a spoken turn
    Given a lost start receipt or a disconnected recording source
    When a late receipt or an old lease arrives
    Then no new recording or upload starts from that receipt
    And an old connection cannot cancel another connection's recording
    And an admitted central turn continues after handoff without automatic resubmission

  Scenario: Toggle records then submits speech once
    Given an idle resident agent and an available recorder
    When toggle starts recording and toggle stops recording
    Then status progresses through recording, transcribing, thinking and idle
    And the transcript is submitted once and temporary audio is removed
    And the final Markdown agent response is published up to 16384 characters without truncating shorter replies
    And replies beyond the bound carry a visible truncation notice inside that bound
    And the Pi adapter preserves full Markdown text for the service to bound once
    And resident instructions allow Markdown replies

  Scenario: Only the current Durable submission supplies assistant text
    Given a resident conversation contains previous requests
    When a voice request receives committed tool rounds and a live draft
    Then snapshots separate successful assistant messages with blank lines
    And snapshots exclude reasoning, tool arguments, tool results and previous replies
    And a replacement draft removes only the failed or truncated attempt
    And the final response contains all successful assistant messages
    And the host removes the subscription after success or failure
    And a late event cannot change another request

  Scenario: A failed or incomplete answer cannot become a successful voice reply
    Given a voice transcript and a completed tool round
    When a provider stops because of a length limit, a failure or cancellation
    Then the resident discards the incomplete text
    And the service retains the transcript and reports an error without provider details
    And the same rule applies after an earlier attempt failed
    And maintenance cannot change a completed answer

  Scenario: A short owner stream can publish a draft before the default Pi interval
    Given the first text is available for less than 100 milliseconds
    When the owner stops the reply on its first visible draft
    Then the provider receives cancellation before its normal completion
    And the next request receives no text from the cancelled reply

  Scenario: A display can stop a short text or voice reply
    Given Durable has published the first partial reply for a stoppable turn
    When the display receives the first visible text on the next event loop turn
    Then the owner can stop the stream before the next 100 millisecond update
    And the service suppresses queued updates after a stop or delivery acknowledgement
    And the live check records only timings and token counts for stream diagnostics
    And a normal provider completion cannot satisfy the cancellation check

  Scenario: Transcribed input and coalesced live replies
    Given transcription has returned recognized plain text
    When the Durable submission starts and remains pending
    Then thinking immediately publishes the transcript before prompting
    And transcript is bounded to 4096 UTF-16 code units with a visible truncation notice
    And only the display transcript is truncated, not the submitted request
    And pending visible reply snapshots are bounded to 16384 code units
    And updates coalesce to at most one per 100 milliseconds without repeating identical snapshots
    And completion immediately flushes the authoritative final reply as idle
    And main forwards the streaming callback to the Durable adapter
    And pending timers and late callbacks cannot update a finished request, new recording or shutdown
    And failures retain the transcript but replace partial output with safe recovery text
    And a new request or shutdown clears both transcript and response

  Scenario: Busy input and failed capture
    Given transcription is in progress
    When toggle is received
    Then no second recording starts
    And a failed recorder or provider produces a safe error and permits retry
    And cleanup failure is contained without an unhandled rejection

  Scenario: Unlimited listening and shutdown
    Given a recording is active without speech
    When more than 30 seconds pass
    Then recording remains active without a duration deadline
    When the service shuts down repeatedly
    Then all recording resources are removed once and no prompt starts

  Scenario: Local WebRTC speech endpoint
    Given signed 16-bit mono 16000 Hz microphone PCM is streamed to a WAV file with backpressure
    When local WebRTC VAD detects speech followed by 60 consecutive silent 20 ms frames
    Then capture stops and submits once after approximately 1.2 seconds of silence
    And silence before speech never submits
    And speech restarts the consecutive silence count
    And a manual MIC toggle still stops capture
    And stopping drains queued disk writes before finalizing the WAV header
    And the WAV header describes the final streamed audio without retaining the recording in memory

  Scenario: Measured microphone level
    Given microphone capture is active
    When five 20 ms PCM frames arrive
    Then recording status publishes measured RMS level between zero and one
    And levels reset to zero outside recording
    And late callbacks from old captures cannot update a new recording

  Scenario: Capture failures release resources
    Given capture startup, process execution or WAV writing fails
    When capture is cleaned up repeatedly or shut down
    Then the process terminates and all temporary files and VAD allocations are released once
    And no unhandled rejection occurs
    And shutdown during capture startup or stop never starts transcription

  Scenario: Real local WebRTC classifier
    Given the pinned local WebRTC WASM VAD is initialized at 16000 Hz
    When complete silent 20 ms frames are classified
    Then WebRTC returns non-speech locally without any provider
    And incomplete frames are rejected and disposal is idempotent

  Scenario: Private bounded control transport
    Given the resident service is listening on a private Unix socket
    When a client sends a version one status or toggle command
    Then it receives a version one status
    And malformed or oversized commands never start recording
    And a 131072-byte status frame budget accommodates maximally escaped 16384-character replies and 4096-character transcripts together in less than 123000 bytes

  Scenario: Unconfigured service remains reachable
    Given credentials or a writable checkout are not configured
    When a status command arrives
    Then the service reports a configuration error without exiting
    And toggle does not capture audio until configuration is valid

  Scenario: Voice consumes the shared Open DeskOS workspace
    Given ODK_WORKSPACE specifies the system writable checkout
    And transcription credentials are not configured
    When the resident service starts
    Then configuration advances to the transcription credential requirement
    And a bot-specific workspace variable is not used as a fallback

  Scenario: Bounded cloud transcription
    Given a WAV recording and a credential file
    When cloud transcription is requested
    Then multipart WAV audio is sent with bearer authentication
    And WAV uploads through 25000000 bytes are accepted even when longer than 62 seconds
    And audio above 25000000 bytes is rejected explicitly before upload
    And status explains the upload limit without exposing provider details
    And oversized responses and empty transcripts are rejected
    And provider errors never reveal credentials or response bodies

  Scenario: Device-local loopback transcription
    Given a device-local speech service on the loopback interface and a credential file
    When the resident service starts with its plain HTTP loopback URL
    Then the loopback URL is accepted for transcription
    And plain HTTP URLs outside loopback are rejected before any request

  Scenario: Persistent coordination and extensible capabilities
    Given a configured checkout and trusted local capability modules
    When the resident Pi session starts
    Then it resumes its own durable session with readonly inspection tools and the widget skill
    And generic source mutation and shell tools are not available to the coordinator
    And Hosted Pi list and control tools use the bounded task JSON protocol
    And delegated coding instructions require tests before staged activation and forbid editing active releases

  Scenario: Manage resident user applications through the shell lifecycle
    Given the shell application control socket is available
    When the agent lists, installs, rolls back or removes an application by ID
    Then each lifecycle request uses the bounded version one JSONL protocol
    And install drafts follow the ODK_WORKSPACE/apps/<id> manifest contract and are verified by the system tool
    And application UI runs in a strict scripts-only sandbox without network or parent access

  Scenario: Deliver to live sessions on the configured SSH host
    Given an operator-configured SSH host and absolute session-control executable
    When a session capability runs
    Then SSH uses batch authentication, strict host key checks and a bounded connection timeout
    And only the fixed executable is sent as the remote command with JSON on stdin
    And invalid hosts or executable paths are rejected before spawning
    And an uncertain send failure explicitly forbids automatic retry to avoid duplicate delivery

  Scenario: A restart removes only private recorder directories before voice admission
    Given a previous process left local or remote temporary audio in the private capture directory
    When the resident opens its channel
    Then it removes only recorder-owned private directories before admitting a new recording
    And it preserves unrelated entries and refuses symbolic links
    And missing Agent configuration cannot grant a remote recording lease

  Scenario: A second display requests voice during Pi sign-in
    Given another connection holds a Pi configuration request
    When a display submits a microphone toggle with a request identifier
    Then only the requesting display receives a refusal with that identifier
    And the resident keeps its current answer and starts no recording
    And the display accepts new input after the configuration closes

  Scenario: An approval competes with another display
    Given an authenticated display submits a proposal decision with a request identifier
    When a different display holds a Pi login or an active turn
    Then the resident refuses the decision before dispatch and identifies its request
    And a later admission does not assert completion of the operation

  Scenario: The active suggestion holds voice admission
    Given the Personal Agent processes a suggestion response while its public state remains idle
    When another display requests voice
    Then the resident returns a busy refusal to that display without starting a recording
