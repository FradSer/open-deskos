Feature: One resident gateway for remote coding agents
  Scenario: Observe native work without changing agent configuration
    Given a native process holds its session history open for writing
    When the gateway verifies the process birth and the file identity
    Then native turn events distinguish working and idle sessions
    And a completed turn does not mean that the native process exited
    And read-only file handles never establish a live session
    And saved histories remain readable without being counted as unconfirmed live work
    And unavailable process inspection leaves current activity explicitly incomplete

  Scenario: A partial native record preserves a verified turn
    Given a verified native writer has reported a working turn
    When it appends a record larger than the bounded history window
    Then the same process and file binding retains that turn state
    And a completed native turn still becomes idle
    And a new process birth never inherits that retained state

  Scenario: Every provider uses the same session interface
    Given Pi, Codex, and Claude have native session histories on the Mac
    When DeskOS requests the gateway session inventory and message history
    Then all providers use the same bounded session and event contracts
    And session identity includes the provider and native identity
    And a readable history does not grant control of a running terminal

  Scenario: Native history contains only the conversation and its tool records
    Given the native transcript contains agent instructions, a skill, a summary, or an approval review
    When the gateway reads the history and builds the session preview
    Then the goal contains only the owner's input
    And the answer excludes internal notes, memory citations, and approval verdicts
    And Codex event notifications cannot create or repeat conversation messages
    And a compaction cannot turn private notes into a completed answer

  Scenario: Each native turn owns its completion
    Given a session contains several turns
    When the provider ends a turn
    Then completion applies only to the answer in that turn
    And interrupted work and late items cannot complete another turn
    And Claude sidechains, summaries, and local command output cannot start a turn

  Scenario: Explicit Codex boundaries control the observed turn
    Given Codex has started a turn and written a final answer
    When the turn has no completion or interruption event
    Then it still runs
    When the turn ends and a background tool writes its result
    Then the late result cannot restart that turn

  Scenario: The active Codex turn uses the same public text as saved history
    Given Codex sends a partial citation, a review verdict, or an event for a previous turn
    When the gateway publishes live updates
    Then only the current turn can publish a reply or a request for input
    And the live reply excludes the same internal text as saved history

  Scenario: A session keeps its native display name
    Given Codex, Pi, and Claude have saved session names
    When the gateway reads their sessions and their native metadata
    Then each session exposes its owner's native display name
    And a Claude custom title takes precedence over an automatic title
    And later renames follow the same session identity
    And Pi sessions created by the gateway also expose their native names
    And all native files remain read-only to the gateway

  Scenario: An owner replies through a native agent connection
    Given the gateway owns a live native session connection
    When the owner submits a message for the displayed session revision
    Then the provider receives one native turn request
    And acceptance remains distinct from a completed response
    And the response retains the original native session identity
    When the owner cancels that turn
    Then only that session's current native turn is interrupted

  Scenario: A retry never repeats a native mutation
    Given a reply has a stable mutation identity
    When the same request arrives again or its receipt is lost
    Then the gateway returns the known receipt or an unknown outcome
    And it never submits the same mutation twice
    And changed content, stale revisions, and ambiguous sessions are refused
    When the owner starts a distinct turn after interrupted work
    Then its completion identifies the new mutation without completing or replaying the earlier one

  Scenario: The task client and the native client can read the same receipt
    Given a client submitted an operation with a stable mutation ID
    When another client sends the same fields in a different JSON object order
    Then the gateway returns the original receipt without a second operation
    And responses keep their array order and original values
    And previously saved receipts remain valid for their original requests

  Scenario: The local task client passes a file to the gateway helper
    Given the client writes one request to a private file
    When the helper reads the file on standard input
    Then it forwards the request once and returns the matching response
    And it exits normally without closing the inherited file descriptor

  Scenario: The gateway resolves a requested project on the host
    Given a project alias and a separate sibling directory
    When the client lists sessions or checks the session through the alias
    Then the gateway returns the resolved project without changing the session path
    And history and accepted prompt receipts preserve the same binding
    And the gateway refuses status through the sibling directory

  Scenario: A pending first receipt occupies one native session slot
    Given the gateway has two slots and one connected session awaits its first prompt receipt
    When the owner starts two more sessions
    Then the gateway accepts the second session and refuses the third
    When the second connection closes
    Then its late events cannot change its history or state
    And the owner can use the free slot

  Scenario: The owner ends a session before its native connection opens
    Given an initial prompt is waiting for the native connection
    When the owner ends that session during startup
    Then the gateway aborts the connection and discards the pending prompt
    And a late ready event or startup failure cannot change the ended session
    And the gateway closes a native connection that arrives after the end

  Scenario: A connection fails before the first delivery
    Given a native session has an initial prompt and startup fails
    When the owner resumes it without a new prompt
    Then the gateway does not send the earlier prompt

  Scenario: A follow-up starts a new Pi run during settlement
    Given the owner sends a follow-up while Pi still has an active turn
    When the first turn settles before Pi acknowledges a new run
    Then the new run uses the follow-up identity immediately
    And both turns retain their own answers and completion events in arrival order
    And a refused follow-up cannot restore a turn that already settled
    But a queued follow-up keeps the active turn identity
    And the history binds the queued message to that turn after settlement

  Scenario: A fresh owner turn does not inherit stale execution data
    Given an earlier native prompt was refused or cancelled
    When the owner sends another instruction to the idle native connection
    Then its response identifies the new mutation
    And an earlier partial draft does not appear after that new response

  Scenario: A native refusal ends only the attempted delivery
    Given a native Pi connection is idle
    When Pi refuses the prompt before starting a turn
    Then the gateway retains the refusal in history without an active turn
    And the next accepted turn clears the refusal from status
    But refusing a second message during an active turn preserves its original identity

  Scenario: A new completion subscriber observes only new terminal events
    Given Pi completed a turn before a desk subscribed
    When the owner starts another turn on the same connection
    Then the desk receives only the new completion
    And a pending message or a native error cannot republish the earlier completion

  Scenario: A project alias identifies the same native session
    Given a project directory has an absolute symbolic link
    And another project has the same name with a suffix
    When the desk starts a session and subscribes through the link
    Then it can list the session, read its history and send a follow-up through the link
    And the subscription receives only the matching project completion
    And the other project cannot select that session for a follow-up

  Scenario: Existing agent configuration remains unchanged
    Given the gateway reads the existing agent roots
    When it discovers history or starts and resumes a native agent
    Then the gateway writes only its own state directory
    And no agent configuration is installed, replaced, or edited
    And native agents may append their own session records
    And no provider plugin is installed in an agent root

  Scenario: Claude uses an explicitly configured API without a terminal login
    Given gateway settings select a Claude API endpoint and an existing credential reference
    When the resident gateway opens a native Claude SDK connection
    Then only that connection receives the selected API credential and endpoint
    And a configured model applies without changing the original Claude settings
    And inherited OAuth and cloud-provider selectors do not override the selected API
    And credentials never enter gateway settings, task records, or diagnostic messages
    And an unavailable credential refuses startup before the native process starts
    And a private environment source exposes only its selected credential variable

  Scenario: The gateway survives a DeskOS disconnection
    Given a native agent turn is running on the Mac
    When a DeskOS client disconnects and reconnects
    Then the Mac session remains alive
    And the client resumes from the gateway's durable event position
    And reconnecting does not resubmit the owner message

  Scenario: Claude recovery preserves each completed answer
    Given the gateway retains an earlier Claude answer
    When it resumes that native session and receives another answer
    Then the new answer has its own journal message identity
    And both original answers remain in their original history order
    And the latest answer remains after its matching owner instruction

  Scenario: Another native protocol joins the same gateway
    Given a configured ACP provider exposes its native protocol
    When its adapter registers with the gateway
    Then it uses the same session, message, cancellation, and event interfaces
    And DeskOS requires no provider-specific reply path

  Scenario: An ACP turn preserves its actual stop reason
    Given an ACP agent stops at a limit or refuses the request
    When the native prompt response arrives
    Then the gateway retains the partial answer without claiming successful completion
    And only an end_turn response completes the turn successfully
    And a cancellation request does not replace a different native stop reason

  Scenario: A prompt settles during the ACP cancellation write
    Given an ACP prompt has produced a draft
    When its provider responds before the cancellation write returns
    Then the native receipt determines the outcome
    And cancellation cannot change the settled session back to running
    And a cancelled prompt leaves no draft in history

  Scenario: The first ACP tool packet already has a result
    Given a prompt has streamed text without a message identity
    When a tool call arrives with a completed or failed status
    Then the gateway records the preceding text, one tool call, and one result in order
    And a duplicate tool update cannot repeat the call or result
    And the next text starts a separate answer

  Scenario: An ACP prompt owns its answer and permission requests
    Given an ACP prompt contains several assistant messages
    When the provider ends the prompt and sends more records in the same frame
    Then only the last answer has the terminal stop reason
    And late text and permission requests cannot enter the session
    And the same boundary applies to a rejected prompt

  Scenario: The gateway loses an ACP prompt receipt
    Given the provider has not confirmed the end of its prompt
    When the prompt deadline expires
    Then the gateway closes that connection before it accepts another prompt
    And it does not turn the unknown outcome into a successful answer

  Scenario: An ACP provider ignores cancellation
    Given the owner stops a prompt but its provider does not respond
    When the cancellation grace period expires
    Then the gateway closes only that provider connection
    And the original prompt has one cancelled outcome
    And a completed prompt cannot close a later turn

  Scenario: An additional provider keeps its configuration read-only
    Given a provider declares its original configuration paths
    When the gateway starts that native agent
    Then the operating system refuses writes to those paths
    And the gateway refuses a private state directory inside any declared agent path

  Scenario: Native ACP storage remains private to the gateway
    Given a configured ACP provider needs a writable database, data, state, or cache path
    When the gateway starts the native process
    Then those declared storage paths resolve below its private native directory
    And the agent's home, configuration path, model, and permissions are not overridden

  Scenario: ACP recovery preserves completed history
    Given the gateway already retains completed answers for an interrupted native session
    When the native agent replays history while loading that same session
    Then replayed chunks do not replace completed journal messages with partial drafts
    And the next owner reply streams and completes under its own message identity

  Scenario: One Mac gateway reports all providers to each desk
    Given the gateway reads the existing desk connection settings
    And an older Pi reporter still reports one native session
    When the gateway publishes that session and a streaming message snapshot
    Then DeskOS keeps one session for that provider and native identity
    And later snapshots update the message instead of repeating it
    And unknown process state remains unknown
    And the report channel grants no control authority

  Scenario: A completed Pi reply carries its persisted message identity
    Given the Gateway reads the original Pi session and its own journal
    When both histories identify the same completed reply
    Then the journal reply retains its event ID and also identifies the persisted Pi message
    And repeated reply text does not identify a match on its own

  Scenario: A cancelled native approval is absent from current requests
    Given a live native turn is waiting for a tool approval
    When the provider withdraws that approval before the turn ends
    Then the Gateway snapshot no longer lists the request
    And the snapshot still identifies the live turn

  Scenario: Pi ends a run before the native session settles
    Given the gateway admitted a prompt through Pi RPC
    When an agent run ends and Pi continues with a retry or follow-up
    Then the gateway keeps the same owner turn open until Pi reports settlement
    And only the last complete assistant answer with a native stop can finish the turn
    And an input handled without a run does not claim an assistant answer

  Scenario: Incomplete Pi work never becomes a successful answer
    Given Pi streamed a draft or ended an earlier assistant message
    When Pi reaches a limit, reports an error, aborts, or leaves a tool call unanswered
    Then the gateway preserves the native reason and never promotes the draft
    And a failure without visible text invalidates an earlier answer in the same turn
    And a later owner turn can finish independently

  Scenario: History and reporting preserve native Pi completion evidence
    Given Pi saved a partial answer or an unresolved tool call
    When the gateway reads native history or reopens an older journal
    Then a later synthetic stop cannot override the original native reason
    And only completed replies receive a persisted reply identity
    And a desk receives no successful stop for a draft
    And the original history and journal stay unchanged

  Scenario: A native Pi tool result has no text
    Given Pi returns a tool result with a call identity and no visible text
    When the gateway publishes the history to the desk
    Then the desk can pair the result with the original tool call
    And the result contains only its native role, identity, and available error flag
    And the gateway does not include private details or image data

  Scenario: A live Pi check uses an isolated native gateway
    Given the operator explicitly enables a synthetic test in an empty project
    When the gateway starts Pi and sends one follow-up
    Then both turns use one native session
    And the reported history matches each completed turn
    And the test uses no existing conversation, external tool or host service
