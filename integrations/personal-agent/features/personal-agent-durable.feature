Feature: Personal Agent uses the current Pi Durable Harness
  Scenario: Resident tests own their files on each host
    Given a temporary resident uses a private owner document and a child database
    When the test starts and closes the resident on Windows or Unix
    Then the document has the required host permissions
    And the resident releases its database and journal locks before the test removes its directory
    And the journal directory still exists when the test verifies release of the writer lock

  Scenario: Repeated owner questions cannot hide a prior reply
    Given many owner statements match a search and one prior assistant reply also matches
    When the result limit allows more than one statement
    Then the best owner statement keeps priority
    And the results also include the matching reply with its original speaker

  Scenario: A verified note change replaces earlier tool evidence in the same request
    Given the owner requests an exact change to a named note
    When the model reads the old value and then updates or forgets the note
    Then the model receives the verified operation receipt without the earlier tool exchange
    And the final step has no tools or old note text
    And the same conditions apply when Code Mode combines the read and write

  Scenario: A concurrent correction takes priority over an older note command
    Given the model has received the owner's current notes
    When a different writer changes the target before the model requests the write
    Then the resident rejects the superseded edit or deletion
    And the other writer's current note remains intact
    And the conflict notice contains no prior note text or tool output

  Scenario: A concurrent write reaches storage before a note command
    Given the resident has checked the target revision or confirmed its absence
    When a different writer saves the target before the database applies the command
    Then the database rejects the older creation, update or deletion
    And the final model step receives only the conflict receipt without tools or note values

  Scenario: A rejected note command cannot appear successful
    Given storage rejected the command because another writer changed the note
    When the model claims that the command succeeded
    Then the owner receives the conflict notice once
    And a later turn cannot read the false confirmation from the conversation

  Scenario: A private answer ends before validation
    Given a private answer contains a withdrawn note or a false confirmation
    When the provider stops early
    Then the turn fails without a visible answer
    And the journal, later turns and reopened sessions exclude the unfinished answer
    And an unfinished answer in an older journal stays outside the next request and compaction

  Scenario: A note withdrawal stops a pending inventory read
    Given the current inventory includes a named note
    When a different writer removes it while the model requests a search
    Then the host stops the request before another model step can quote the note
    And the display receives no intermediate answer with the old value

  Scenario: Tool selection mistakes an example for a note command
    Given the owner has named notes and a private Markdown file
    When the model selects only a write tool for a quoted command
    Then the host excludes both stores and earlier turns from the request
    And the model cannot change a note
    And a separate authorized read can still use both sources

  Scenario: An explicit notebook read has one inventory per request
    Given the model sees the initial notebook even when it is empty
    When another writer adds a note before a full read or a search
    Then the resident stops that request without disclosing the new note
    And the next request can read the new note

  Scenario: A private tool round cannot become a public reply
    Given the current request uses a note, a lesson, a Markdown preference or conversation history
    When the model quotes a private value in a draft or an ordinary tool call
    Then only the validated final reply can reach the display
    And the next request and compaction exclude the tool exchange after restart
    When the owner withdraws the evidence during the final model call
    Then the agent discards the unverified answer

  Scenario: A reset falls outside the journal window during a history request
    Given the oldest visible event is a reset and the selected sources are newer
    When the current request moves that reset outside the window
    Then the same sources remain available without reading more pages
    And a new reset still invalidates the request

  Scenario: Cancellation interrupts a large history lookup
    Given the authorized conversation contains many long original statements
    When the owner cancels while SAG2 builds the lookup index
    Then the resident stops before it sends a preview
    And a later request can search its own sources

  Scenario: Cancellation cannot truncate a local project edit
    Given a Pi execution target contains a local project file
    When the owner cancels before Pi opens the file for writing
    Then the original file remains intact
    When the owner cancels after Pi starts replacing its contents
    Then the file contains the complete replacement

  Scenario: Delegation keeps the agreed step budget for a continuation
    Given the parent can assign 10 to 500 steps with a default of 100
    When the parent resumes an inactive assignment
    Then the new turn uses its saved step limit unless the parent supplies a new one
    And a steer cannot change the step limit
    And changing the limit alone cannot start the same assignment twice in one turn

  Scenario: A delegated bot reserves its last step for the report
    Given a child can use ten model steps for an assignment
    When the child has completed eight tool rounds
    Then the next request includes the new steering input and one budget reminder
    And the last request retains the tool definitions but forbids tool calls
    And a tool call on the last step has no effect
    And the next assignment starts with a fresh budget and no previous reminders

  Scenario: Durable compacts the active assignment before its report
    Given the current request has separate saved and active context
    And an earlier private tool result must stay outside the assignment
    When Pi replaces the saved request with a compaction summary during a tool round
    Then only the active submission can restore its request beside that summary
    And pending steering and the remaining step budget still apply
    And the journal and later requests exclude the temporary context
    And a similar message or a different submission cannot authorize restoration

  Scenario: An unchanged package reference appears once in the current model history
    Given the host supplies the same package list across two turns or a restart
    When the resident prepares another model request
    Then the model sees the list once and receives the complete new owner request
    And a changed list appears at the turn that changed it
    And removal of an earlier turn restores the first remaining copy
    And private notes stay outside saved context

  Scenario: The current tool list includes the Pi executor
    Given Pi can run Code Mode and the host selected the tools for this turn
    When the host sends the current request
    Then the request lists the active executor and the selected tools together
    And this list cannot restore a capability from an earlier turn

  Scenario: A private tool selection is never an assistant reply
    Given a provider emits an internal tool selection and its reasoning as text
    When the selection is the complete answer without a tool call
    Then the draft and committed answer exclude the selection
    And a provider that changes a previous partial object cannot add the selection to the journal
    And the turn stops without repeating a tool
    And ordinary JSON results and Markdown keep their content

  Scenario: Alma owns the thread from preparation to the last reply
    Given a request has claimed a thread before it starts model selection
    When a second request or a late completion arrives for that thread
    Then the second request cannot take the claim
    And a late completion cannot remove the current generation
    And preparation failure releases only its own claim
    And a different thread can generate independently

  Scenario: One owner input keeps one submission
    Given the model asks the owner for clarification
    When the host finishes the response
    Then the host does not submit a corrective prompt
    And the original submission keeps its scheduler request ID
    And a completed attempt cannot publish a later draft

  Scenario: Only the exact note command can enable a change
    Given the selector requests the note reader, writer and eraser
    When a message quotes or embeds a note command
    Then the provider can read notes but cannot request an update or deletion
    And a complete update command enables only the writer and reader
    And a complete deletion command enables only the eraser and reader

  Scenario: Stop the current owner generation and its background work
    Given the owner has a running delegation and a new text or voice request
    When the owner stops the displayed turn during preparation or generation
    Then the resident stops its current request and the thread's active delegations once
    And the current provider receives cancellation before the stop action returns
    And Durable records the cancellation before it handles a competing provider completion
    And late messages and partial replies cannot become a completed response
    And the next turn cannot start until cleanup ends
    And an old turn ID cannot stop the new turn

  Scenario: Closing the owner stops the active response before child cleanup
    Given a resident with subagents is waiting for an owner response
    When shutdown and the provider's final response occur in the same turn
    Then shutdown immediately signals the provider and rejects new prompts
    And a new resident cannot read the late response from the previous conversation

  Scenario: A delegation error cannot reverse an owner stop
    Given the owner can stop the current generation
    When the resident accepts the stop and a delegation fails to record its cancellation
    Then the stop stays accepted and the display withdraws the control
    And the resident reports the cleanup failure without disclosing task data

  Scenario: A completed generation has no stop authority
    Given a request that has finished before its asynchronous cleanup
    When a delayed stop arrives during cleanup
    Then the resident keeps the completed answer and its delegations
    And the display has already removed the stop control and any queued draft
    And the next request waits for cleanup
    And a service shutdown does not act as a user stop

  Scenario: Cancellation belongs to the adapter that holds the claim
    Given two adapters share one resident session
    When the first adapter stops or closes after the second adapter takes the claim
    Then the second adapter keeps its generation and can publish its answer
    And a repeated stop or close does not reach the resident twice

  Scenario: Cancellation and final cleanup cannot publish into the next generation
    Given a resident turn streams a partial reply
    When the owner cancels the generation and the provider returns another delta
    Then the delta does not reach the display
    And a new prompt waits for the owner to submit it after cleanup

  Scenario: The model repeats an unchanged tool call or a reasoning passage
    Given a Personal Agent or Hosted Pi generation runs on Durable
    When the same tool completes twenty times with the same arguments and result
    Then the runtime stops before another model or tool call
    And changing output or a new turn starts a fresh count
    When streaming reasoning repeats the same passage beyond the Alma limit
    Then the runtime closes that stream without a tool call or an answer
    When a tool input repeats one short unit over the Alma input window
    Then the runtime stops the stream before that tool can run

  Scenario: A provider reuses a tool call ID
    Given the provider uses the same call ID for separate tool executions
    When twenty consecutive executions have the same name, arguments and result
    Then the guard stops the turn before the next request
    And the guard counts each Pi Durable tool task only once

  Scenario: Private reasoning stays with its original tool call
    Given the provider reuses a call ID in several private tool rounds
    When Pi sends the next request
    Then each tool result follows its original arguments and reasoning
    And a round without reasoning cannot inherit reasoning from another round
    And the journal, public reply and later turns exclude the private reasoning

  Scenario: Production construction uses the Durable Harness
    Given either resident profile and an operator-configured model
    When a user request enters the default Personal Agent runtime
    Then Pi Durable executes the model and reviewed capability calls
    And public response snapshots contain only assistant text committed by Durable
    And the transcript persists separately from legacy Coding Agent sessions

  Scenario: Updated runtimes keep existing personal conversations
    Given the host has a private conversation from the previous Pi Durable version
    When the host opens it with the current Harness and restarts again
    Then it can read the same conversation and continue without duplicate messages
    And it cannot execute an earlier instruction or recover obsolete tool authority

  Scenario: One execution API serves all resident turns
    Given a configured model and a set of reviewed capabilities
    When the resident creates an owner, bot, background, judgment, or verification session
    Then it uses the current Harness and its registered tools with explicit access
    And a read-only generator has no coding tools or execution environment
    And a generator receives only host instructions and its explicit capabilities
    And a generator cannot load a workspace, extension, or saved session
    And closing a generator releases its storage and execution resources

  Scenario: A greeting uses the identity for the active conversation
    Given a model provider can have its own product name
    When the owner greets the Personal Agent or asks for its name
    Then the main prompt uses the Open DeskOS Personal Agent name only when asked
    And a delegated agent retains its assigned profile

  Scenario: The Pi provider receives only the current conversation and permitted tools
    Given a native Pi model with a local streaming endpoint
    When the owner, a direct bot, a room, a condition-based suggestion, and Hosted Pi send requests
    Then each request has the configured client identity and model
    And the coordinator and direct bot advertise Code Mode and their own active tools
    And the room and condition-based requests contain no tools or private owner history
    And Hosted Pi has its project tools without the owner conversation
    And every model adapter retains the original provider for methods and property reads
    And a model option for one request cannot change another adapter
    When a condition-based request is cancelled before it starts
    Then it makes no provider request and cannot publish a result
    When the model sends a sentence index array instead of OpenUI
    Then the host rejects it after one format correction
    When Pi configuration holds the model selection
    Then a reply draft cannot start generation
    And an active draft keeps the current model selection until it finishes

  Scenario: One host owns the model runtime
    Given the owner and saved bots share one authenticated model runtime
    When a bot completes its turn
    Then the owner can still use the same model runtime
    And closing the owner releases that runtime after the workers close

  Scenario: The operator selects the model and thinking level
    Given a saved model selection and an available provider catalog
    When Durable starts a conversation
    Then the session uses the operator selection and a supported thinking level
    And it does not start another agent to resolve those settings

  Scenario: First Durable startup retains the legacy conversation context
    Given an existing Coding Agent conversation and an empty Durable conversation
    When the resident starts with Pi Durable
    Then it imports the canonical legacy model context once
    And it retains compaction summaries without restoring old system instructions or tool authority
    And unresolved historical tool calls have an error result and never execute
    And it leaves the legacy files unchanged
    And an existing Durable conversation takes precedence over legacy context

  Scenario: Stream text for the submitting turn
    Given two generations in one request have the same text and an intervening tool call
    When Durable commits each generation
    Then the owner sees both parts once in order
    And the next request cannot publish either part again
    And a buffered connector publishes only its verified final answer

  Scenario: Magpie Hy4 can compact a long resident conversation
    Given an existing Personal Agent conversation and the Magpie Hy4 model
    When Pi Durable requests a context summary
    Then the request disables reasoning and lets the provider size the summary
    And the ordinary conversation keeps its selected thinking level

  Scenario: Proactive generation runs independently of owner conversation history
    Given owner goals and current timestamped observations
    When the monitor requests advice or a home briefing without an owner message
    Then an isolated Durable conversation generates the response
    And that conversation has no tools, Skills, memory or execution environment
    And closing the generator releases its Harness

  Scenario: An old run cannot borrow a new owner's intent
    Given an unfinished run from a previous process
    When a new owner request selects a capability
    Then tool admission checks the active run's persisted request identity
    And calls from the old run cannot use the new request's selection or confirmation

  Scenario: Private storage refuses linked transcript files
    Given a storage file linked to a file outside the private directory
    When the runtime opens that directory
    Then it refuses the linked file before private reads or writes
    And the external file remains unchanged

  Scenario: One process owns each durable storage directory
    Given a runtime that owns a durable storage directory
    When another process opens the same directory
    Then the second writer is refused
    And closing the first runtime releases its ownership

  Scenario: A resident conversation survives a host process restart
    Given a private durable state directory and a configured model
    When the runtime closes and opens the same directory
    Then the conversation keeps its identity and committed transcript
    And repeating a request ID does not create another submission

  Scenario: Reviewed capabilities execute through Durable Code Mode
    Given an explicitly registered capability with a structured result
    When Code Mode calls the capability through the Durable tool pipeline
    Then argument validation and the existing capability guard run
    And the script receives the declared structured result
    And auxiliary model tools remain unavailable

  Scenario: An interrupted mutation is not replayed
    Given a side-effecting capability with an uncommitted result
    When the runtime closes during execution and opens its storage again
    Then Durable reports an interrupted result
    And the capability does not repeat its side effect

  Scenario: Local execution uses the Pi environment implementation
    Given an explicit local project and an owned Pi environment connection
    When an environment-backed tool reads a file
    Then it returns the file from that project
    And closing the runtime closes its owned connection

  Scenario: Coordinator file search uses the Pi environment file inventory
    Given an explicit local project with ignored and nested files
    When the coordinator searches for files through Code Mode
    Then Pi env supplies the file inventory through its daemon
    And the search preserves basename and full-path glob behavior
    And an incomplete inventory cannot certify that a file is absent

  Scenario: Remote execution retains host ownership
    Given an explicitly configured remote connection and project
    When the host constructs an execution environment
    Then Pi env supplies the remote file and process operations
    And conversation storage and provider credentials remain on the Shell Host
    And construction does not accept host keys or install a remote service

  Scenario: Remote execution uses authenticated SSH without accepting host keys
    Given the loopback SSH fixture uses the pinned AsyncSSH release with generated client and host keys
    And its SSH configuration requests forwarding of a client-only environment value
    When Durable reads through an explicitly connected RemoteExecutionEnv
    Then the real SSH transport returns the selected target's file and process results
    And provider-only environment values and conversation storage stay on the client
    And unknown or changed host keys refuse the connection before daemon execution

  Scenario: Recovery does not restore transient authorization
    Given a coordinator capability admitted during an owner turn
    When the host restarts without that turn's selection and confirmation
    Then an unfinished model run cannot authorize another action
    And the host cancels unfinished input before a provider sees a new request
    And existing capability guards refuse the action

  Scenario: Memory projection must finish before provider access
    Given the owner asks a question that needs a private memory check
    When the projection fails before the model request
    Then the host calls no provider for this input
    And the next input needs its own successful check

  Scenario: Keep tool selection private during a real tool call
    Given the provider sends a tool call with private selection JSON
    When Pi executes the selected tool and generates the final response
    Then no snapshot, persisted message or follow-up request contains that JSON
    And normal progress text can still reach the owner

  Scenario: Cancel a nonresponsive provider
    Given generation is waiting for a stream event or a terminal result
    When the owner cancels and the provider ignores the signal
    Then the resident releases the turn without waiting for the provider
    And the next owner turn starts without late responses from the cancelled turn

  Scenario: Resume an owner thread after removal of workflow instructions
    Given an earlier journal contains host instructions and an owner request
    When a new turn uses a different tool selection
    Then the model sees earlier owner input without the earlier host instructions
    And the journal preserves the original data and exact owner text

  Scenario: An extra text part contains a partial selection
    Given a provider sends public text before a private selection
    When the next text part contains an incomplete selection
    Then the resident holds that part until it can validate the response
    And the completed answer keeps the public text

  Scenario: Tool data from a private turn cannot enter later model requests
    Given the owner asks the bot to count saved notes and the tool returns private text
    When the owner deletes the note and starts an unrelated turn after restart
    Then the new request keeps the displayed answer and excludes the earlier private tool exchange
    And the current turn can still use tool results before it ends
    And the resident does not change the stored journal

  Scenario: Withdrawal stops a handoff before the child starts
    Given the parent received a private note for the current turn
    When the owner withdraws the note while the parent generates a delegation
    Then neither a direct call nor Code Mode can pass that text to a child
    And the host creates no task for that delegation

  Scenario: A summary cannot restore earlier private tools
    Given Pi selects a range with a private tool exchange for compaction
    When the summary model reads the source
    Then it receives the visible conversation without private calls or results
    And a failed summary cannot fall back to the unfiltered range

  Scenario: Code Mode returns a private result from an installed connector
    Given a connector returns a private tool result during an owner request
    When Pi runs the call inside a script and the owner starts another turn
    Then only the first request receives the result
    And later requests retain the public answer without the script or the tool output

  Scenario: Public connector results remain available
    Given all connector calls in a script return public results
    When the owner continues the conversation
    Then the model retains the script result
    And a script with any private result stays in the original turn

  Scenario: The live unavailable case tests a blocked database path
    Given the synthetic resident cannot open its SAG2 file
    When the model selects a notebook read
    Then the resident grants no notebook tool
    And the model reports that the note is unavailable

  Scenario: An unavailable memory store cannot answer for the model
    Given the saved note store is unavailable and the bot has a previous conversation
    When the model selects a saved note operation
    Then Pi receives the new request and the unavailable state in one isolated turn
    And Pi cannot read or change the disabled store
    And the bot displays the model response in the owner's language
    And the next tool selection has no copy of the private request

  Scenario: An unavailable note store does not hide authorized conversation history
    Given the owner has a completed exchange in Durable and the note store is unavailable
    When the owner asks for a detail from that conversation
    Then only the personal owner session can search the original exchange
    And the request cannot use the unavailable note store
    And a session without a journal reader cannot offer history search

  Scenario: The initial history search fails after tool selection
    Given the resident selected conversation history for a question
    When Durable cannot return the current conversation
    Then the model receives the question and the unavailable state without tools
    And a new owner question can search again

  Scenario: Live verification uses the same configured model as Pi
    Given a model uses environment references for the provider key and request headers
    When the host prepares the isolated live check
    Then Pi resolves only the configured values before the worker receives the request
    And missing references stop the check without starting a provider call
    And the host never runs commands from the verification configuration

  Scenario: Resident and proactive checks use an isolated Data Link
    Given a temporary desk on Unix or Windows
    When the live checks start the Shell Data Link
    Then they use a private Unix socket or a unique Windows named pipe
    And Windows refuses an incorrect token before the synthetic registry receives a request
    And each check uses only its temporary channel file and application endpoint
    And the Data Link refuses new requests after cleanup

  Scenario: Live verification records the result of the owner turn
    Given a temporary desk has synthetic readings, applications and a generated speech sample
    When the operator enables live verification
    Then the resident submits text and transcribed speech to Pi Durable
    And each tool check requires a host receipt and a matching result
    And the report excludes private prompts, provider output and credentials
    And the temporary desk cannot access an owner channel or a real microphone

  Scenario: A guessed value cannot replace a successful sensor read
    Given the temporary desk exposes only the plant soil reading
    When the model reads an unknown identifier but replies with the expected percentage
    Then the voice and completion checks must reject that read
    And quoting a null result cannot make the completion check pass
    And the measured percentage must match a whole number in the reply

  Scenario: Live speech verification isolates local recognition context
    Given the operator supplies a recognition prompt for a loopback transcription server
    When the resident verifies the synthetic sample
    Then it sends that prompt unchanged only to the selected local server
    And an empty prompt adds no vocabulary
    And an oversized prompt fails without exposing its content
    And the cloud verification case never receives the local prompt

  Scenario: Live speech verification respects the local bridge port
    Given the operator sets a bridge port for the resident
    When the operator runs the synthetic voice check
    Then the check uses the same loopback address as the resident
    And an explicit local URL takes precedence over a valid port
    And an invalid port stops the check before any cloud request
    And both speech transports reject port zero before reading a recording

  Scenario: A deletion receipt distinguishes an absent note from a removed note
    Given an owner saves a named note
    When the owner forgets it twice in separate turns
    Then the first receipt confirms that the note existed and the store removed it
    And the second receipt reports that no note existed
    And neither receipt includes the private value

  Scenario: A named memory command keeps the owner's exact fields
    Given the owner supplies a name and text separated by a colon
    When Pi reads the memory tool schema
    Then it can copy the name and text into separate fields
    And the host refuses a category that the model inferred

  Scenario: A requested visualization can omit its introductory text
    Given the reply has complete source lines for every reading
    When the model omits the optional lead in a widget
    Then the host accepts the bound values with an empty lead
    And the host rejects a changed value

  Scenario: Pi timing metadata cannot reset Alma's repeated call check
    Given Pi adds a wall time header to a script result
    When twenty consecutive executions differ only in the elapsed time
    Then the host stops the turn
    But changing text in the actual output still counts as progress

  Scenario: Code Mode ignores unused arguments
    Given Pi executes only the code field of a script call
    When twenty consecutive calls change unused fields but execute the same code with the same result
    Then the guard stops the turn before the next request

  Scenario: A failed tool reports its error through Pi diagnostics
    Given the same tool call fails without output
    When the error message changes on each attempt
    Then the guard allows the next request
    But twenty identical errors stop the turn

  Scenario: Old entries cannot authorize tool analysis
    Given the latest owner entry lacks a recognized analysis scope
    When the resident reads context for a new turn
    Then no data from that exchange enters tool analysis

  Scenario: Live verification separates file access from an independent check
    Given the operator selects a synthetic checkout and a synthetic desk
    When a live coding turn reads a test file
    Then Pi receives only that file through the read tool
    And a separate completion check requires evidence from the desk
    And plan mode never opens a model, recording, or checkout

  Scenario: Memory retrieval retains the full Alma analysis deadline
    Given the notes and experience stores need time to start
    When retrieval exceeds the query rewrite budget
    Then the host accepts results within the 30 second retrieval deadline
    And an empty scope returns no evidence

  Scenario: A cancelled history search returns no private evidence
    Given Durable is reading a conversation
    When the owner cancels the request before the read completes
    Then the model receives no result from that read
    And another request can read the same conversation

  Scenario: Each request retrieves reference material once
    Given the model makes several tool calls for one request
    When the host supplies notes and an experience index to the model
    Then each continuation uses the same pre-turn retrieval
    And explicit note operations still read the current store

  Scenario: The Personal Agent owns the complete chat instructions
    Given the resident builds both a chat and an isolated child
    When Pi loads the Personal Agent instructions
    Then the exported chat prompt includes the display instructions
    And the child prompt excludes display tools

  Scenario: The final reply follows the last tool call
    Given a model describes its plan before two tool calls
    When the model returns an answer after the last call
    Then the final snapshot and completion checker receive only that answer
    And the initial description is available only when no final text follows the tools
    And failed attempts and tool results never supply answer text

  Scenario: A Pi response includes progress and a final answer in one generation
    Given Pi marks one text part as commentary and a later part as the final answer
    When the resident displays, saves and verifies the reply
    Then the final reply excludes the marked progress
    And all final text stays intact even when the model repeats a value
    And a missing or unknown phase cannot erase unmarked text

  Scenario: A final generation replaces all progress from earlier tool messages
    Given a tool message contains visible text after its tool call
    When the model returns a separate final generation
    Then the resident shows only the new answer in the final snapshot
    And the evaluation cannot assemble a valid answer from two incomplete generations

  Scenario: Public history evaluation uses the resident reader
    Given a public question has dated evidence and an answer key
    When the operator selects a Pi model to answer the question
    Then an isolated Durable turn receives the question and the resident evidence projection
    And only the bounded history search tool is available
    And the answer key and unrelated owner data never enter generation
    And the requested answer format follows the dated question when the reader uses no JSON Schema
    And an unavailable model fails before generation

  Scenario: A history turn reserves a final answer after the search budget ends
    Given a resident or an evaluation has the dated history preview
    When the model uses both follow-up searches in one round or consumes the remaining bytes
    Then the next generation receives the available evidence and no tools
    And that generation sees each retrieved fact once without the previous tool requests or scripts
    And the model must give a final answer or identify missing facts
    And a provider that requests another tool cannot start a new search or generation
    And the next owner question has a separate search budget

  Scenario: Concurrent history searches share the same evidence limit
    Given the preview and the first result leave less than two bytes in the 32 KiB budget
    When a second search that started concurrently finishes
    Then the reader rejects that search because even an empty array exceeds the budget
    And the final answer can still use the preview and the first result

  Scenario: Both history readers retain the same checks in the final request
    Given the resident and the evaluation need several dated facts for a total
    When each reader uses its last permitted search
    Then its final request retains the instructions to check each value and separate completed actions from plans
    And only the earlier requests tell the model to search for missing facts
    And the answer key stays outside the evaluation request

  Scenario: Complete retrieval does not establish a complete answer
    Given the reader has retrieved every reference source
    When the provider reports a normal stop midway through the final answer
    Then the evaluation reports an incomplete answer and exits with a failure
    And the report keeps the retrieval counts without the partial reply or private evidence
    And the scorer does not compare that fragment with the reference

  Scenario: The history evaluation requires one nonempty answer string
    Given the model can return a number or a description
    When the evaluator requests a final JSON object
    Then the instructions require a single answer field with a nonempty string even for numbers
    And the evaluator rejects duplicate answer fields even when the last value matches the reference
    And an invalid final reply gets a fixed format category without its text or field names
    And the evaluator does not retry or score the invalid reply

  Scenario: A history answer cannot contain a second answer object
    Given the system requests one flat answer
    And a reader with an active JSON Schema omits the extra format example from the question
    When the entire answer string contains another JSON object with only the answer field
    Then the evaluator reports nested_answer without extracting, scoring or publishing the enclosed value
    And it sends no further request
    And ordinary answers can contain numbers, quotation marks, braces and examples of JSON

  Scenario: The evaluation separates stream completion from answer quality
    Given a model can search history before it answers
    When the reader receives an interrupted stream, a token limit or a tool boundary
    Then the report identifies the cause without publishing tool arguments or provider errors
    And an intermediate tool message cannot supply the answer
    When the model returns a complete answer after the search
    Then the scorer reports an exact reference match or asks for review of different wording

  Scenario: Rank bounded passages from authorized conversation turns
    Given the current Durable conversation contains completed exchanges
    When the owner asks about an earlier event
    Then SAG2 ranks adjacent statements from one dated source in the same session
    And the results exclude an unrelated turn even when it follows immediately
    And each passage has at most eight statements and 1100 characters
    And each result retains its exact words, source, role and observation date
    And the reader excludes tool output, private turns, note commands and sensitive content
    And the reader can find text near the end of a long statement

  Scenario: The benchmark and the resident apply the same source size limit
    Given a dated session contains several owner and assistant exchanges
    When one exchange exceeds 32 KiB in UTF-8
    Then the reader excludes both statements from that exchange
    And the remaining eligible exchanges stay searchable

  Scenario: Repeated time phrases must not hide a matching event
    Given many owner statements mention the same week
    And one authorized statement describes the requested event
    When the owner asks where the event took place last week
    Then a matching event takes priority over statements that only match the time phrase
    And a time-only search can still return those statements
    And a withdrawn match cannot be disclosed through a follow-up search

  Scenario: Time qualifiers distinguish otherwise similar events
    Given many owner statements mention one destination
    When the owner asks about a visit to that destination last week
    Then the reader prefers a statement that matches both the destination and the time

  Scenario: Repeated matches can obscure the rest of an exchange
    Given one source occupies several places in a full preview
    When a leading owner statement has a matching reply or a related measurement in the same source
    Then the preview can replace a repeated match with the supporting statement
    And the preview retains all represented sources, the best owner and assistant matches and the byte limit
    And withdrawal of the supporting statement invalidates the preview

  Scenario: A supporting reply starts in a separate passage
    Given an owner statement and its reply cannot fit in the same passage
    When the preview repeats identical text from that source and the reply addresses the question
    Then the reader can identify the reply by its message position in the same source
    And it only replaces an identical copy to include this reply

  Scenario: Historical answers follow the requested role and current value
    Given a similar event has another role or the owner later corrected a fact
    When the reader checks the preview and the final evidence
    Then it must not substitute an answer for a different role
    And it uses the latest explicit correction of the same fact
    And it omits unrequested estimates of dates

  Scenario: A request for advice can show an interest
    Given an owner mentioned a past activity and asked about a new one in the same message
    When the reader uses this history to give advice
    Then it distinguishes questions and intentions from completed actions
    And it uses the message date for an activity only if the evidence links them

  Scenario: A total must agree with its supporting values
    Given the history contains repeated amounts and a value for a different period
    When the reader reports a total or compares two periods
    Then it matches the requested scope before it applies a later value
    And it recalculates the result from the distinct components it lists
    And it avoids claims of absence based only on excerpts

  Scenario: A count depends on an uncertain change of state
    Given the history mentions a previous state and an event at a later date
    When the reader cannot tell if the later event ended that state
    Then it checks the affected item while a search remains available
    And it requires evidence of a change before it excludes the item
    And a later observation date cannot make an approximate duration exact

  Scenario: Distinguish a repeated description from a second event
    Given dated statements describe an action and a later update to the same action
    When the owner asks for a count
    Then the reader compares the participants, objects, dates and state before counting
    And it reports uncertainty if it cannot establish whether the events are distinct

  Scenario: Repeated history queries can reveal unread statements
    Given the preview or an earlier search showed matches for a query
    When the reader repeats that query with different spacing or letter case
    Then the next results exclude previously shown statements and their duplicate context
    And the original relevance order applies to the remaining matches
    And each search uses the same count, byte and withdrawal limits

  Scenario: Follow a reference in conversation memory
    Given the preview names another record without the requested detail
    When the reader inspects the history search tool
    Then the tool explains how to search the current conversation by the record name
    And the reference alone does not establish the contents of that record

  Scenario: Oversized matches cannot hide a shorter statement on the first search
    Given the first five matches exceed the bytes left after the preview
    When the reader searches with the default result limit
    Then the reader gets the next authorized match that fits
    And withdrawing that match invalidates the evidence

  Scenario: An earlier match reduces the bytes available to the rest of the search
    Given the first match leaves room for a short statement
    And the next four matches would each fit only in an empty response
    When the reader asks for five results
    Then it receives the first match and the next short statement in one search
    And both fit the original byte limit

  Scenario: An unread statement exceeds the remaining byte limit
    Given a search showed one statement and the next match exceeds the remaining byte limit
    When the reader repeats that search with a one-result limit
    Then the reader gets the next unread match that fits the remaining bytes

  Scenario: A different query can find earlier quotes and an exhausted result set can be verified
    Given two queries can match the same statement
    When the reader submits the second query for the first time
    Then the reader gets the original ranking even if a result is already visible
    And a repeated query with no unread matches can return the original evidence for verification

  Scenario: The reader can plan its remaining history searches
    Given the owner requests a fact that the initial preview omits
    When the reader checks the evidence before and after a search
    Then the reader sees the remaining search count on each request
    And it can request up to 16 results for a broad question and continue past earlier matches
    And it can use a term from a related passage for a different search
    And the final report cannot request another search

  Scenario: Limit the evidence from each history request
    Given the conversation has more than 16 relevant statements
    When the model receives the first preview
    Then the preview has at most 16 statements and 31 KiB
    And each of two follow-up searches returns at most 4 KiB
    And the reader charges all role labels and separators to the shared 32 KiB limit

  Scenario: Recheck each source before displaying it again
    Given the model has a history preview or a search result
    When the resident removes or changes the source or resets the conversation
    Then the old request cannot disclose that evidence again
    And a new request can search only the latest authorized statements

  Scenario: A pending history search cannot cross into a later request
    Given the previous request has a pending history search
    When that request ends before the journal read returns
    Then the old search cannot disclose a result to the new request

  Scenario: Evaluate the same history reader with public sessions
    Given a public dataset contains dated sessions and reference answers
    When the operator selects a question without an answer model
    Then the reader ranks original statements locally without a model request
    And it uses reference labels only to measure source coverage after retrieval
    And it verifies note replacement, deletion and restart in a separate temporary store

  Scenario: Each owner submission uses the current local clock
    Given the resident can remain open across a change of date
    When a new voice or text request reaches the model
    Then the current request carries one Alma reminder with the local date, time, weekday and UTC offset
    And later requests do not inherit the previous reminder
    And the journal and tool analysis retain the original request

  Scenario: An owner requests a literal answer after a tool call
    Given the owner specifies an exact output format
    When the resident instructions reach the model
    Then the model receives the concise Alma response instructions and the format constraint
    And the host never rewrites the returned value to satisfy that constraint

  Scenario: A history answer schema applies only to the selected Pi model
    Given the operator sets ODK_PI_JSON_SCHEMA_MODEL to an exact provider and model ID
    When that model answers a single question with openai-completions or openai-responses
    Then the provider receives the history_answer schema with only a required string answer
    And the report includes jsonSchema set to true
    And the model can still search the permitted history without seeing the reference answer or labels
    And an invalid answer stays unscored without another generation
    And no schema or report flag applies to other models, other APIs or the default evaluation

  Scenario: Compare initial retrieval with the evidence obtained by follow-up search
    Given the initial history preview omits a reference session
    When a completed search returns a labeled statement from that session
    Then the evaluation keeps the initial counts and reports the cumulative counts separately
    And the search result cannot change the reference answer or establish a correct answer

  Scenario: Only the original labeled message can earn a statement hit
    Given the same speaker repeats a short phrase in a longer labeled message
    And the labeled exchange exceeds the source size limit
    When the reader retrieves the shorter phrase and searches again
    Then the session counts as retrieved and the labeled message does not
    And the model cannot see message indices or answer labels

  Scenario: Labeled coverage counts each reference session once
    Given one reference session has two messages with answer labels
    When the preview contains only one of those messages
    Then the question counts once toward completeLabelRecall
    And a later search for the second labeled message does not increase the session count

  Scenario: Replay a public question bank without an answer model
    Given a public dataset contains questions with and without matching statements
    When the operator runs the local evaluation for all questions
    Then the report counts every question, including those with no initial evidence
    And a question without reference sessions cannot count as a retrieval success or a fully labeled question
    And the report shows retrieval latency and coverage of reference sessions and labeled reference sessions
    And the evaluation sends no provider request and reports no answer text
    And a single question with no matches reports zero coverage
    And the evaluation rejects duplicate question identifiers

  Scenario: Limit public history to the time of each question
    Given a public question has sessions before, at and after its timestamp
    When the operator uses --as-of-question for one question or the full bank
    Then the preview and follow-up searches use only sessions at or before the question
    And the evaluator preserves original session numbers and all reference sessions and labels for scoring
    And the report counts excluded sessions and reference sessions and summarizes affected questions
    And a question with only later sessions keeps its original denominators and scores zero hits
    And the default replay still uses all sessions and its existing report format

  Scenario: A time limit requires valid dates throughout the selected sample
    Given a selected question or session has an invalid or missing timestamp
    When the operator uses --as-of-question
    Then the evaluation stops before it reports results or sends a model request
