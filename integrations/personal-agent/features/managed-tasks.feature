Feature: Durable per-host Hosted Pi sessions
  Scenario: Receipt survives client disconnect and identical retries
    Given a configured development root and private session store
    When a start request is accepted and its client disconnects
    Then its receipt is durable before the coding job starts
    And an identical session ID retry returns the existing session
    And a different payload with that ID is rejected

  Scenario: A recovered launch keeps its original task identity
    Given an accepted launch has no task record after restart
    When another mutation requests the same task identity
    Then the host refuses the new mutation without starting a worker
    And the original launch stays pending
    And a duplicate receipt cannot report another project's prompt

  Scenario: The End receipt includes worker disposal
    Given an idle worker is closing after an End request
    When the client retries the same mutation during disposal
    Then the receipt stays pending until disposal ends
    And a failed disposal keeps the same failure across restart
    And the host disposes the worker only once

  Scenario: Project and host concurrency are bounded
    Given four independent running projects
    When another session starts
    Then the request is rejected without running another job

  Scenario: Overlapping canonical projects cannot run together
    Given a running session and a symlink alias to its child directory
    When another session requests its parent or child through either path
    Then the request is rejected until the running session stops running
    And unrelated sibling projects may run concurrently

  Scenario: An idle unattached session releases its project
    Given a session that is alive, idle at its prompt, and attached to no Console
    When another session requests an overlapping project
    Then the request is admitted when the host-wide cap allows it
    And the idle session re-acquires the project overlap lock when it resumes
    When another session owns that project
    Then neither a prompt nor a Console attachment can take it back
    And the refused prompt can use its original mutation identity after the owner releases the project

  Scenario: The host validates a launch identity before it records a mutation
    Given a client sends a mutation with an invalid task identity
    When the host rejects the launch and restarts
    Then recovery succeeds and the rejected mutation has no receipt
    And a corrected launch with the same mutation identity can start once

  Scenario: Idle disposal frees the control queue before the worker exits
    Given an idle session expires or the host evicts it for a new launch
    When its worker takes time to exit
    Then the host answers unrelated requests while the worker still owns its project and slot
    And duplicate launches share the pending eviction
    And the host checks the project and capacity again before it admits a new worker

  Scenario: An abandoned session does not consume the host forever
    Given a session that stays idle and unattached beyond the idle bound
    When the bound passes
    Then the session is released without replaying its prompt
    And an operator can also end it explicitly before that
    And the host remains available for other work

  Scenario: Persisted receipts are validated before recovery
    Given persisted receipts in the private session store
    When the service restarts
    Then only complete records with valid IDs, states, not_run verification, absolute projects and ordered ISO dates are trusted
    And prompts are nonempty and at most 64 KiB of UTF-8 and responses are at most 16 KiB of UTF-8
    And records exceeding 80 KiB or containing malformed UTF-8 or invalid fields fail startup
    And malformed records are not rewritten as interrupted or presented as completed sessions
    And valid terminal states and UTF-8 text at the limits survive restart unchanged
    And all records are validated before any pending or running receipt is rewritten

  Scenario: Session lifecycle is separate from turn outcome
    Given a live Hosted Pi whose last turn finished, failed, or was cancelled
    When its status is read
    Then its lifecycle remains live and its activity is idle
    And the last turn outcome does not dispose its identity
    But end or host-restart interruption changes the lifecycle

  Scenario: A session persists across turns
    Given an admitted session whose first turn has settled
    When a further prompt is delivered to that same session
    Then it runs as a further turn in the same identity
    And no new receipt or identity is created

  Scenario: History compaction preserves the current turn outcome
    Given a live original session with a long message history
    When Pi Durable compacts that history during a further prompt
    Then the outcome uses the assistant answer for this submission
    And a normal stop remains finished with its actual response
    But an old assistant message cannot complete a turn without a new reply
    And error, length, and aborted stop reasons do not become finished

  Scenario: A further prompt steers a running turn
    Given a session whose turn is executing
    When a further prompt states a delivery behavior
    Then it steers that running turn rather than starting a second one

  Scenario: A streaming prompt requires a delivery behavior
    Given a session whose turn is executing
    When a prompt arrives without stating a delivery behavior
    Then the request is refused and the running turn is unaffected

  Scenario: The Personal Agent controls a session that already exists
    Given a Hosted Pi recorded on a configured target with a durable task identity
    When the Personal Agent coordinator lists that target's sessions
    Then it receives that session's project, state, lifecycle, activity and goal
    And the list is ordered most recently updated first
    And a project scope is a subtree, so a configured development root lists every session under it
    When it reads that session's history
    Then it receives a bounded page of that session's own events
    And no new identity or receipt is created
    When it sends a further instruction to that idle session
    Then the instruction runs as another turn under the same identity
    But while that turn is executing the same prompt is refused without a delivery behavior
    And ending the session disposes it and releases its slot while its terminal receipt stays readable

  Scenario: Only the list resolves a session from a broader scope
    Given a Hosted Pi launched in a subproject of a configured development root
    When the list is scoped to that root
    Then the session is reported with its own project
    When an identity command reuses the root instead of that project
    Then it is refused as an unknown session
    And a different project identity is refused for the same session

  Scenario: A prompt to an explicitly ended session is refused as ended
    Given a Hosted Pi that the owner explicitly ended
    When a further prompt names that session with its own project
    Then the request is refused stating that the Hosted Pi has ended
    And it is not reported as a malformed prompt
    And no replacement session is created or started

  Scenario: A session whose launch is in flight is refused as starting
    Given an accepted Hosted Pi whose Durable conversation is still opening
    When a prompt, a history read or an attach names that session
    Then it is refused as starting rather than as ended
    And its lifecycle still reports launching
    And a session that then fails to build reports its own failure once

  Scenario: Rejected Console catch-up does not grant control
    Given a Console has attached to an active session
    When a second Console requests a replay that is incomplete or exceeds the catch-up budget
    Then the host rejects the new attachment without sending any replay
    And the first Console keeps its control identity and receives future events
    And the failed attempt cannot change the audit record or the idle timer
    And the replay fits the socket write budget before transmission starts
    When the new connection fails during replay
    Then the original Console keeps its attachment and durable ownership

  Scenario: Repeating an end never rewrites a terminal receipt
    Given a Hosted Pi whose lifecycle is already ended or interrupted
    When it is ended again
    Then the request is accepted and changes nothing
    And its recorded turn outcome, state and ending reason are unchanged

  Scenario: Ending a Console-driven session clears its own record and tells that Console
    Given a Hosted Pi that a Console is driving
    When it is ended
    Then the session is disposed and its slot is released
    And that Console receives a terminal state instead of silence
    And the Hosted Pi record stops naming a Console
    And desk-visible Control Attribution still lives as long as the Console's held connection does

  Scenario: Ending a session whose launch is still in flight settles
    Given an accepted Hosted Pi whose launch has not completed
    When it is ended before its session exists
    Then the request is accepted with a terminal receipt
    And the session built afterwards is disposed rather than left running
    And a build that fails afterwards leaves that terminal receipt unchanged

  Scenario: A reported project resolves for a symlinked development root
    Given a configured target whose development root is a symlink
    When a session under it is listed and its own project is then used as the identity
    Then the project the list reported is accepted without being re-derived by the coordinator
    And a project outside that root is still refused

  Scenario: An unaddressable session is reported instead of steered
    Given a Pi session someone started in a terminal window on the host
    When the Personal Agent coordinator is asked to control it
    Then no task identity resolves to it
    And the coordinator reports it as unaddressable rather than claiming control

  Scenario: An unconfigured target list is reported instead of guessed
    Given a Personal Agent coordinator whose device-local target configuration names no target
    When a request asks to control a session on a host
    Then coding_targets lists no target
    And the coordinator reports that Hosted Pi control needs its device-local configuration
    And it does not guess a host, a project, or a root

  Scenario: Cancelling keeps the session alive
    Given a session with a durable identity
    When a running turn is cancelled
    Then the turn is aborted
    And the session is not disposed and keeps its identity
    And its receipt records a cancellation rather than a success

  Scenario: Ending disposes the session and frees its slot
    Given a session that is alive with a durable receipt
    When it is ended
    Then the session is disposed and its slot is released
    And its terminal receipt remains readable

  Scenario: Real paths restrict admission, not the coding tools
    Given configured roots and a symlink pointing outside them
    When a project outside the roots or under /opt/odk is requested
    Then admission is rejected
    And the service does not claim to sandbox bash

  Scenario: Restart never replays work
    Given a durable running receipt from an earlier process
    When the service restarts
    Then the session is interrupted and the prompt is not replayed
    And its own session log remains readable for a later attach

  Scenario: Hosted Pi capability is the host's tool set
    Given an admitted session
    When its turn requests a commit, a push, an installation, a deployment, or a service restart
    Then the request is not blocked by a capability guardrail
    And the host loads no extensions, skills, or prompt templates
    And admission, the durable receipt, the cap, no automatic retry, and no replay after restart still apply

  Scenario: Completion is not verification
    Given a session whose adapter returns after the full prompt
    When its final stop reason is stop
    Then the session is finished with verification not_run
    And response text is limited to 16 KiB
    But length, error, aborted or missing stop reasons never indicate success

  Scenario: Escaped adapter text fits the complete durable receipt
    Given an accepted session with a 64000 byte ASCII prompt
    When its adapter returns 16000 newlines or escaped control text mixed with Unicode
    Then its terminal receipt including JSON escapes and metadata is at most 80 KiB
    And the response is a well-formed Unicode prefix of at most 16 KiB
    And the original prompt and terminal state survive status and restart
    And the service remains available for another session
    And admission reserves room for terminal and interruption metadata and a generic failure explanation

  Scenario: Malformed Unicode cannot poison recovery
    Given a start request containing an escaped lone surrogate in its prompt
    When admission validates the request
    Then it is rejected without creating a receipt or invoking the adapter
    And a valid session can still run and survive restart
    When a valid session adapter returns lone surrogates
    Then replacement characters normalize its response before persistence
    And its terminal response survives restart unchanged

  Scenario: Recorded sessions remain reachable after their project moves
    Given a running session whose project directory is renamed or deleted
    When status or cancellation uses its submitted or canonical project path
    Then the recorded session remains reachable without filesystem admission
    And a different project identity is rejected

  Scenario: Failed runs explain their outcome safely
    Given an adapter returning an error, length, aborted or missing stop reason with empty text
    When its outcome is recorded
    Then failed or cancelled sessions include a nonempty generic explanation
    And provider error details are not exposed

  Scenario: Cancellation propagates to the coding session
    Given a running session
    When it is cancelled
    Then the adapter receives an aborted signal
    And its project remains occupied until the adapter exits
    And its final state is cancelled

  Scenario: Private bounded request response transport
    Given a private Unix socket and short JSON stdin helper
    When a version 1 correlated request is sent
    Then it receives one bounded correlated response
    And an Attach holds a bounded JSONL connection for further correlated commands and live events
    And invalid, oversized or overdue frames are rejected
    And disconnecting never cancels an accepted session

  Scenario: Mutations reconcile by caller identity
    Given an accepted prompt, cancel, or end mutation
    When its caller repeats the same mutation identity and canonical payload
    Then the recorded result is returned without applying it twice
    But reusing that mutation identity for a different payload is refused

  Scenario: Malformed project text cannot poison session recovery
    Given a real project containing a replacement character
    When a start request uses a lone surrogate instead
    Then the request is rejected before receipt persistence
    And the session service can restart normally
  Scenario: A new owner prompt restores an expired original session
    Given an idle-expired or evicted Hosted Pi with its original private session file
    When a new owner prompt names its exact task and current revision
    Then the host opens that exact session file without creating another task or session
    And its original UUID, file prefix, and prior history remain unchanged
    And only the new prompt runs after its mutation receipt is durable
    And status reports launching while the session opens

  Scenario: Restart recovery requires a new owner prompt
    Given a host-restart interrupted task with its original private session file
    When the daemon restarts without another owner instruction
    Then it replays no prompt and opens no coding session
    When a new owner prompt requests that exact task
    Then it opens the original session and executes only the new instruction

  Scenario: Unsafe or conflicting original sessions cannot resume
    Given an expired task whose original file is missing, unsafe, invalid, or belongs to another project
    When a new prompt requests recovery
    Then the host refuses before receipt admission or provider creation
    And stale revisions, duplicate mutations, occupied projects, and full host capacity cannot launch extra work
    And a failed reopen releases its slot without replacing the original file
    And cancelling an initializer retains its slot and project lock until disposal
    And cancellation, End, or initialization failure before a new turn preserves the previous turn result

  Scenario: Read-only completion subscriptions do not attach a Console
    Given a private Hosted Pi task channel and reviewed project roots
    When a client subscribes to completion hints
    Then the host registers its read-only observer before acknowledging the subscription
    And it sends no prompt, task response text, or progress event
    And a completed turn is persisted before its fixed identity hint is sent
    And the existing Console keeps its exclusive attachment
    And a disconnect removes the observer without mutating task ownership

  Scenario: An idle completion helper exits when its stdout consumer disappears
    Given a completion subscription uses the existing finite stdin-file transport
    When its acknowledged stdout consumer closes without another task completion
    Then a fixed fifteen-second transport heartbeat detects the closed writer
    And the helper aborts its IPC connection and clears its heartbeat timer
    And heartbeats contain no task data and never request inventory or model work
    And this bound does not claim remote exit during a network partition

  Scenario: A Hosted Pi turn has one Durable submission and one history
    Given the task host has a private project and an offline Pi provider
    When an owner prompts a Hosted Pi and later resumes the same task
    Then Pi Durable stores each request identity and answers only the new prompt
    And the Console shows committed entries once in the same order after restart
    And missing or mismatched Durable state cannot start another conversation
    And a mismatched journal receives no project instructions or configuration

  Scenario: Busy delivery and cancellation use the same Durable conversation
    Given an owner has one Hosted Pi generation in progress
    When the owner sends a steer and a follow-up
    Then Pi places the steer in the run and the follow-up after the answer
    And the turn stays busy through the last admitted answer
    When the owner cancels a generation with pending input
    Then no cancelled input runs after another prompt or a restart

  Scenario: Private history survives the migration to Pi Durable
    Given a legacy Hosted Pi session with an active branch and incomplete tool calls
    When an owner prompts the original task twice across restarts
    Then the host imports the active context once without executing previous tools
    And earlier Console positions and the original file prefix remain unchanged
    And only host-observed tool results can establish nested check evidence

  Scenario: Hosted Pi owns its model runtime until the session closes
    Given the host acquired a private provider runtime
    When model selection fails or the owner closes the session
    Then the host disposes the runtime once, after it closes the conversation
    And repeated close requests do not dispose the runtime again

  Scenario: A final steer arrives after the last model boundary
    Given a working Hosted Pi has committed its answer but is still delivering its Console events
    When the same owner sends a steer before the host settles the turn
    Then the worker claims one follow-up for an input that Pi did not place
    And subsequent inputs retain submission order through that claim
    And the original turn reports the last committed answer
    But cancellation or a newer generation prevents this follow-up
    And a later owner turn cannot inherit the steering queue

  Scenario: Stop does not block other tasks
    Given an owner stops a Hosted Pi whose provider takes time to return
    When a second stop or another project's request arrives
    Then the host sends only one cancellation and continues serving other projects
    And the original project stays occupied until its prompt settles
    And cancellation that outlasts the grace only targets that same prompt
    And stopping during the initial launch prevents the first prompt from running

  Scenario: A stale control request cannot stop a newer prompt
    Given a client read the turn ID and revision of the first Hosted Pi prompt
    And the same session now runs a newer prompt
    When the client sends Cancel with the old turn ID or Cancel or End with the old revision
    Then the host rejects the request before writing a mutation receipt or stopping the worker
    And the client can cancel the current prompt with the fresh identifiers
    And replaying that cancellation cannot stop a later prompt

  Scenario: End follows a slow Stop
    Given one Hosted Pi worker is still stopping
    When the owner ends that session
    Then status and requests for another project remain available
    And the same project and worker slot stay reserved until teardown finishes
    And an overlapping End cannot dispose the same session twice
    And no later prompt can enter the ending session

  Scenario: End precedes completion of worker startup
    Given the host has accepted End while a session is opening
    When the initializer returns a worker that takes time to close
    Then the host never delivers the first prompt and closes the worker once
    And the host can start another project before the first worker closes
    And the original project remains reserved until that worker closes

  Scenario: End and the last assistant answer overlap
    Given the worker has settled its prompt while the host records an End request
    When the host closes the session before the queued completion callback
    Then the terminal receipt retains the committed answer, outcome, and turn identifier
    And the host clears the current turn without sending another cancellation
    And a restart returns that same terminal receipt

  Scenario: An owner sends a fresh message immediately after Stop
    Given the stopped Hosted Pi prompt is still draining
    When its owner submits an ordinary new prompt
    Then the host waits up to three seconds for the stopped turn to settle
    And the new turn uses the same live session with a new identity
    And the wait does not block status or another project
    But an old steer, changed revision, ended session or intervening turn cannot inherit the new prompt
    And a prompt that does not settle in time keeps the project lock

  Scenario: An idle sweep must still own the session it observed
    Given an unattached worker has settled two successive prompts
    When the first idle callback runs after the second prompt settles
    Then the worker stays available through its latest idle period
    And an expired or over-cap worker can be parked only while it remains idle

  Scenario: The previous generation ends while a steering receipt is written
    Given the host has validated a steer for a working task
    When the task settles before the host writes the durable mutation receipt
    Then a host that still owns the same idle task starts one follow-up
    And the earlier completion cannot overwrite the new generation
    But an unknown submission error never authorizes another send
    And a stop that reaches the guard after settlement preserves the committed answer

  Scenario: Hosted Pi uses operator instructions and native tool discovery
    Given the operator supplies Pi instructions and the admitted checkout supplies project context
    When the worker prepares a model request
    Then it includes each selected resource once and lets Pi describe the tools
    And the host adds no worker persona, tool preference, batching recipe or command sequence
    And the checkout cannot replace operator settings or system prompts

  Scenario: Operator tool selection applies to command execution
    Given the operator selects only the native read tool
    When a Hosted Pi worker inspects its callable tools
    Then Code Mode cannot restore the disabled shell through a coding check
    And the worker retains its reviewed read access

  Scenario: A command spelling cannot establish what a check proved
    Given the host records a successful command and matching source samples
    When a reviewer cites the command evidence
    Then the reviewer receives the actual receipt without an inferred test category
    And learning receives the same bounded process fact for every command spelling
    And an unsupported tool after the check requires review

  Scenario: Operator Code Mode and retry settings reach the active conversation
    Given the operator selects Code Mode only and configures model retries
    When the provider returns a transient error after a completed tool call
    Then only Code Mode is visible to the model and the script can call the selected tools
    And Pi retries only the failed generation within the operator limit
    And the worker never repeats the user input or completed tool call

  Scenario: A completion subscriber starts independently of resident tools
    Given Hosted Pi has a completion subscription and the resident profile is not available
    When the CLI reads the subscription request
    Then it loads the task configuration and transport without loading resident tools
    And its first acknowledgment requests one inventory update

  Scenario: A real model answers a synthetic Hosted Pi task
    Given the operator explicitly selects the live check in an isolated project
    When the host submits a task and a follow-up
    Then the host reads both answers from the same Pi session
    And the check does not grant shell or write access
