Feature: Personal Agent owns a bounded plugin runtime
  Scenario: Request a strict schema only for a selected provider and model
    Given the host enables JSON Schema for one model on a supported OpenAI API
    When Pi checks completion
    Then Pi requests a closed JSON object with the fields for that operation
    And a provider cannot change the host schema or the schema for another request
    And the host checks literal citations on both the first reply and the correction
    And the payload keeps existing hooks, tools and inference settings
    And the live report records only known strict schema names from the actual request
    And a different model, an unsupported API and ordinary conversation keep their native payloads

  Scenario: Two writers compete for the last active lesson slot
    Given two connections to the same full lesson inventory with one free active slot
    When both connections add or restore a lesson
    Then exactly one change succeeds
    And the inventory stays valid

  Scenario: Conversation does not claim task verification
    Given a turn invokes no tools and completion is enabled
    When the Agent answers without an execution request
    Then completion remains not_run without a verification model request
    And the reply contains no unfinished-task or learning warning

  Scenario: A read-only query verifies evidence without automatic procedural learning
    Given a read-only call retrieves current data or retained task status
    When completion checks the actual source receipts
    Then its result describes the query evidence rather than an external effect
    And automatic procedural learning remains skipped
    And selection alone cannot certify that an operation occurred

  Scenario: A Code Mode script dispatches a tool
    Given Code Mode calls a local change tool or starts a background task
    When the host requests completion or corrects a malformed reply
    Then the example cites the direct result or admission instead of the script
    And only a script that computes a result requires a derivation
    And a script that calculates a result from connector data retains derivation checks
    And no example claims success without an eligible receipt

  Scenario: A parent relays a verified child calculation
    Given the child checked its own calculation and returned a verified result
    When the parent checks the handoff
    Then it compares the answer with the exact result for the assigned task and turn
    And it checks any additional parent calculation separately
    And the child result cannot prove an external effect

  Scenario: A parent returns a verified result in the requested format
    Given the child has checked its calculation
    And the parent has only the verified response for the current task and turn
    When the parent returns the same result without a new calculation
    Then one completion check covers the handoff and the required output format
    And a correction does not request a local derivation for the relay
    And an unsupported new calculation still requires review

  Scenario: A change produces a candidate, a result and a status entry
    Given a readback confirms the same operation as the result
    When the host requests completion or corrects a malformed reply
    Then the host asks for the minimum evidence that proves the change
    And both verification requests ask for the exact item ID when the receipt has one
    And a candidate alone cannot establish completion
    And one false quotation still invalidates a check with other correct quotations

  Scenario: Plugin models receive literal receipt text at the provider boundary
    Given a tool returns JSON with quotes, backslashes, Unicode, and misleading receipt headers
    When completion receives that receipt through the actual SDK
    Then each original receipt text occurs once as literal untrusted data
    And host metadata and retry feedback retain every original value
    And only top-level host format correction supplies retry instructions
    And format correction cannot change schema, evidence, privacy, or authority rules
    And embedded headers cannot create receipt identities or grant authority
    And exact citation checks and the shared two-attempt deadline remain unchanged

  Scenario: Evidence preserves literal tool text for exact citations
    Given a tool or computation returns text with quotes and backslashes
    When completion receives its bounded evidence receipt
    Then fixed labels separate raw text from canonical structured JSON
    And exact citations match the original text without decoding or fuzzy matching
    And successful computation still cannot prove an external action

  Scenario: Explicit owner notes enter current model context after restart
    Given the owner saved a note through the selected memory tool
    When the resident restarts and receives another owner request
    Then the actual Durable model request contains that private note as reference data
    And later updates and deletion change the next request's memory block
    And the confirmation step gets the result without the notebook or earlier tools
    And SAG2 keeps learned experience in a separate scope

  Scenario: Native Pi extensions cannot enter the Personal Agent
    Given an operator selects Personal Agent plugins
    When the resident constructs its runtime
    Then only built-in Open DeskOS plugin identities are accepted
    And no package name, JavaScript path, or Pi extension is loaded

  Scenario: Experience enters a later task as reference data
    Given a completed task produced a verified reusable lesson
    When a later task starts after a process restart
    Then the model receives a bounded index of learned experience
    And a read-only tool retrieves the complete selected entry
    And Code Mode receives declared structured search and read results
    And experience supplies neither current observations nor action authorization

  Scenario: Only the lessons shown to the model affect a reply
    Given an experience query returns lessons for different profiles
    When the resident builds an index, lists a page or reads one lesson
    Then it tracks only the authorized entries in that result
    And an availability check or a cancelled lookup does not track a lesson
    When the operator withdraws an unrelated lesson during generation
    Then the resident can deliver the reply
    But withdrawal of a disclosed lesson still blocks delivery

  Scenario: Procedural learning uses only verified host check facts
    Given an eligible hosted check and a turn with private note context
    When the resident finishes the turn
    Then separate completion inference does not receive private content
    And learning receives only fixed check facts from the verified host receipt
    And learning receives no request, answer, raw tool text, or prior lesson text
    And the resulting experience stores a host receipt locator and a versioned scope

  Scenario: Operators can retire and restore an experience entry
    Given two active experience entries with the same scope
    When the operator replaces one entry with the other by its current revision
    Then automatic context and model tools omit the retired entry
    And the automatic title index is absent from saved conversation entries
    And the operator can inspect and restore the retained record
    And a stale revision cannot overwrite a later decision

  Scenario: Completion receives a separate verification pass
    Given the resident has produced an answer and host-observed tool receipts
    When its completion plugin checks the answer
    Then an isolated zero-tool model checks each requested outcome against cited receipts
    And tool orchestration does not add an unrequested derivation requirement
    And accepted or running work cannot become completed work
    And missing, failed, truncated, or invalid cited evidence requires review
    And verification never replays a mutation
    And a child start or continuation receipt proves only admission

  Scenario: Completed installation retains independent evidence
    Given history reads and an installation have complete successful tool receipts
    And an unrelated Code Mode summary was truncated
    When completion cites the actual installation and catalog receipts
    Then the summary does not invalidate those independent receipts
    But a check cannot cite a truncated receipt or omit a required outcome
    And incomplete running or overflowed receipt inventories still require review

  Scenario: Identical structured output uses one receipt copy
    Given a tool returns identical literal JSON and structured data
    When completion captures the receipt
    Then the literal JSON occurs once without reconstruction
    And distinct structured data remains available

  Scenario: Derived answers retain actual computation evidence
    Given a task supplies data and an applicable method
    When the actual Durable Code Mode executes a calculation
    Then completion receives bounded source and output from that execution
    And a derivation check must compare the input, method, execution, and answer
    And formatting or returning derived output remains part of derivation
    And printed claims cannot prove an external action or downstream completion
    And failed, truncated, cancelled, or stale computation cannot prove success
    And computation output cannot become an independent source for learned facts

  Scenario: Coding inspection produces completion evidence
    Given the coding profile reads or searches the configured checkout
    When the actual Durable inspection tools return
    Then completion receives their bounded host-observed results
    And failed, truncated, or omitted output cannot establish a completed task
    And cancelled inspection cannot supply evidence to a later task

  Scenario: A later query checks a finished Hosted Pi result
    Given a configured Hosted Pi has finished its task
    When the resident checks the original request and complete bounded history
    Then an isolated zero-tool conversation checks the final answer against host coding checks
    And the initial example and the format correction can cite a successful host check
    And a host check never requests the revision of a local write
    And running tasks, changed history, missing checks, and incomplete evidence require review
    And a later source mutation invalidates earlier checks
    And verification never runs a command or replays the task
    And verifier summaries cannot become learned source evidence

  Scenario: Learning uses only a verified completed task
    Given Hosted Pi verification passed with exact successful check citations
    When SAG2 records the verified observation with its source receipt
    Then each lesson carries the source locator for its verified check
    And raw commands, output, summaries, notes, and task paths are absent from learning input
    And ordinary tool receipts cannot declare their own eligibility
    And the host sends only eligible check facts and rejects unsafe results
    And unrelated explicit user notes remain unchanged
    And learning can be disabled without disabling experience retrieval

  Scenario: Cancellation and plugin failure preserve task truth
    Given a completion check or learning pass is in progress
    When the owner cancels or a plugin fails
    Then cancellation prevents subsequent learning writes
    And the final result reports incomplete verification or learning
    And no stale callback can update the following task

  Scenario: Invalid plugin output receives bounded format feedback
    Given a plugin returns invalid structure or unsupported evidence
    When its existing format correction attempt starts
    Then feedback identifies only a fixed host validation category
    And provider error text and private receipt content do not enter feedback
    And one correction shares the original deadline without tool execution

  Scenario: Skills and MCP use DeskOS installation contracts
    Given an owner requests installation of a Skill or MCP server
    When its declarative package passes the system installation checks
    Then the runtime can discover and use its installed revision
    And installation does not enable arbitrary Pi plugins

  Scenario: Installed Skills remain usable after a resident restart
    Given a Skill installed through a named candidate snapshot
    When a later task starts after a resident restart
    Then the model receives the installed package index
    And it reads the installed Skill resources through fixed DeskOS tools
    And source draft changes do not replace the installed content

  Scenario: MCP calls use the discovered installed revision and the current grant
    Given a requested task matches an installed MCP connector
    When the resident discovers and calls its tool through Durable Code Mode
    Then it passes the discovered installed revision and schema-valid arguments
    And a replaced revision requires new discovery before invocation
    And a turn without the selected call tool cannot invoke the connector
    And duplicate mutations share the existing turn-level replay reservation

  Scenario: Temporary and saved agents execute separate tasks
    Given the owner delegates different tasks to child agents
    When a temporary child or a saved identity runs
    Then each child has a separate conversation and explicit capability set
    And temporary children have no durable identity memory or access to saved notes
    And saved identities preserve their identity and experience across restarts
    And a saved bot can read notes only from its own home
    And the owner notebook cannot enter a direct bot or room request
    And a running saved child displays its avatar in the conversation

  Scenario: An empty object cannot replace a tool selection
    Given the provider accepts a completion schema but omits tool names under an array schema
    When the owner requests a saved item after a previous turn
    Then the selector requests a tools array through the Alma prompt without a provider schema
    And the host accepts only an explicit empty tools array as a decision to select no tools
    And a missing tools field cannot authorize a write or a second request

  Scenario: Inspect tool selection without executing an owner request
    Given a synthetic case and the installed capability catalog
    When the operator selects a live tool check
    Then Pi uses the configured model for one private analysis per case
    And the standalone and resident selectors keep the native Pi request when completion uses a schema
    And the report contains only installed names and bounded metadata
    And the runner accepts a valid empty selection and rejects an unavailable analysis
    And a nonempty list without a tool name cannot become a valid empty selection
    And the report distinguishes an unavailable decision from unknown names
    And it never dispatches a tool or starts a conversation
    And plan inspection and invalid case IDs require no credentials or inference

  Scenario: Overview acceptance follows the current Pi configuration
    Given an operator selected a model and a thinking level
    When the live runner checks an isolated Overview generation
    Then the provider receives that selection within its native output limit
    And the model can omit a synthetic source or select no facts
    And displayed facts must bind to current readings and respect owner preferences
    And no tool is available to the generator

  Scenario: Agent acceptance uses the resident tool selector
    Given a delivery core or saved report evaluation without a Jev credential
    When the coordinator receives a synthetic owner request
    Then the current Pi model selects capabilities from the installed catalog
    And analysis shares the request budget with worker and completion generation
    And the report excludes private analysis and unknown tool names
    And no classifier credential enters the isolated runner
    And only a coordinator request can admit the child
    And the host grades actual child receipts and results

  Scenario: Delivery core acceptance checks saved experience after restart
    Given the default live evaluation and isolated synthetic state
    When the real model installs packages and delegates saved and temporary reports
    Then all six core scenarios retain host grading and completion checks
    And the MCP report does not create automatic experience
    And the offline provider calls experience tools only when Pi offers them
    And a restarted saved child retrieves a full seeded experience fixture
    And plan inspection makes no external request and reads no credentials

  Scenario: Restart evidence identifies the seeded procedure
    Given the host seeded a procedure for the saved reporter
    When a successful experience read returns another entry or a different procedure
    Then the host rejects the restart even if both result scores pass

  Scenario: A temporary assignment leaves saved identities unchanged
    Given the request prohibits saved identity creation
    When the coordinator saves an identity and also runs a temporary child
    Then the host rejects the assignment even if the temporary child returns the correct result

  Scenario: Installation still needs the independent completion check
    Given the delivery core has installed the staged MCP connector
    When the completion request stops without a verdict
    Then the runner fails that phase and does not start the saved identity phase
    And the runner keeps the original request and does not repeat the installation

  Scenario: Setup verification cites the active package or identity
    Given the host installed a package or saved a child identity
    When the independent verifier reports success
    Then a passed completion check must cite the successful change or a readback of the same ID and revision
    And a candidate inspection or an admission alone cannot verify setup
    And a stale, failed, or truncated receipt cannot verify setup
    And a citation for another inventory entry cannot verify the requested item
    And changing the verifier instructions does not change how the runner identifies its receipts

  Scenario: A setup citation identifies the item that changed
    Given a receipt has a header and a JSON result for the current package or identity
    When the verifier quotes only the header, a field name or a value shared by several entries
    Then the live worker rejects the setup verdict
    And a quotation of the requested ID or its distinct revision can verify the matching entry

  Scenario: A completion citation identifies a versioned local change
    Given a local write returns the item ID and its revision
    When a passed completion cites only a shared status from the write
    Then the host requests a citation correction without repeating the write
    And the correction does not disclose the ID or version
    And a citation must cover the item ID or at least 12 initial characters of the revision
    And a matching readback can still prove the change
    And an unrelated operation does not add an outcome to the request

  Scenario: A later observation can identify the item in a cited change
    Given an agent cites the status from a local write and quotes a subsequent readback
    When the readback uniquely identifies the same item and revision in the same catalog
    Then the verifier accepts the two citations together
    And an earlier observation, a staged candidate or an ambiguous quote cannot supply the missing proof
    And changing or omitting the check scope does not waive the item requirement
    And only evidence in the same scope can identify the item for another check

  Scenario: A later successful change replaces an earlier version of the same item
    Given the host changes an identity or a package twice in one turn
    When the verifier cites the earlier change or its readback as the current state
    Then it must also identify the final change or a matching later readback in the same scope
    And a removal supersedes an installation
    And restoration of the same version after removal needs its own evidence
    And a failed change, a different item or a different catalog cannot supersede that version
    And an earlier read of the same item cannot prove a later change
    And this rule includes a citation of one field in the earlier version

  Scenario: A calculation uses the original version before a change
    Given the agent calculates a value from a local save or readback
    When a later operation changes or removes that version
    Then the original receipt can supply historical input to the calculation
    And each cited write still needs its item ID, revision prefix or matching readback
    And the calculation still needs a computation receipt
    And the current state needs separate evidence from the latest operation or its readback

  Scenario: The receipt limit hides a later change
    Given two successful local changes have different revisions
    When the second change exceeds the receipt limit
    Then the host cannot approve the earlier version as current
    And the verifier receives no extra bytes or private change metadata
    And a change to another item does not invalidate the first receipt

  Scenario: Delivery core keeps the requested saved identity through restart
    Given the owner requests the reporter identity with the name Reporter and the book avatar
    When the host checks the saved identity and restarts the resident
    Then a different name fails setup even if the verifier passed the save
    And a different identity revision fails the restart before another assignment

  Scenario: Stop the Docker client before a late container can start
    Given the live Docker client is waiting for its image
    When the host reaches the cleanup deadline before Docker creates the container
    Then the host stops the client and requests removal by the original container name
    And no worker starts after cleanup

  Scenario: Targeted verification has a fixed and limited scope
    Given targeted saved-report verification or the task-evaluation compatibility option
    When the runner prepares isolated packages and an identity through host APIs
    Then it checks one real saved report execution and completion
    And the report identifies the setup as a host fixture

  Scenario: The verifier uses a reproducible Node image
    Given a targeted check without a custom image
    When the runner starts Docker
    Then it selects the Node 26 image by digest
    And a core check still uses the isolated local SAG2 database

  Scenario: The isolated runner keeps the selected Pi thinking level
    Given a host default and a model-specific thinking level
    When the owner runs a live check
    Then Pi resolves the selected model's supported level
    And the container receives that level without the rest of the host settings

  Scenario: The live runner rejects retired experiment options
    Given the owner supplies a retired learning mode or continuation option
    When the live runner parses the command
    Then it reports invalid usage before reading credentials or starting a container

  Scenario: A parent response cannot hide an interrupted verification
    Given the child verifier reaches its limit before it returns evidence
    When the parent finishes its reply in the same phase
    Then the failed phase reports the resource limit
    And it does not authorize a retry
    And each verification identifies its request, format correction and presence of visible text without storing the reply

  Scenario: Provider health is a bounded non-mutating diagnostic
    Given an explicit targeted provider-health run with Jev enabled
    When the runner sends fixed synthetic input without tools to each provider
    Then it records one generation request and one Jev judgment without response text
    And the plan and report limit the diagnostic to at most two requests
    And a response other than READY or a choice other than ready fails the corresponding check
    And it claims only provider health and no task or deployment acceptance

  Scenario: A provider cannot change the selected model during live verification
    Given Pi has sampling parameters for a supported generation provider
    When the final payload requests a different model or gives tools to a health probe
    Then the verifier rejects the request before dispatch or budget reservation
    And normal tool calls and independent Jev requests remain available

  Scenario: Check generation and judgment on the same model when Jev is disabled
    Given the operator sets ODK_JEV_PROVIDER to disabled for targeted provider-health
    When the runner checks the fixed response and the synthetic choice
    Then the selected Pi model makes both requests with no tools
    And the worker receives no Jev credential
    And the report identifies model judgment without claiming Jev coverage

  Scenario: External failure policy preserves operation and provider boundaries
    Given a failed operation with its provider and counted request metadata
    When the runner classifies its stop reason
    Then only explicitly temporary HTTP or transport failures permit an explicit targeted retry
    And an operator can use at most one health check and one explicit targeted retry for that provider operation
    And persistent temporary failure requires external-blocked evidence across those reports
    And HTTP 451, configuration, permission, resource, evidence, and quality failures are not retried automatically
    And no complete workflow or mutation is replayed automatically

  Scenario: Live custom models use SDK defaults without inventing billing evidence
    Given a configured custom model omits optional cost rates
    When the live runner prepares that exact model for the SDK
    Then synthetic streaming can account for input and output tokens
    And the provider, model identity, API, endpoint, and explicit behavior remain unchanged
    And the private host relay preserves that model selection
    And default zero rates do not establish actual charges or free service
    And normalization reads no authentication store and makes no network request

  Scenario: Live plugin validation retains the configured bounded timeout
    Given the default plugin timeout is 90000 milliseconds
    When the host explicitly configures a valid plugin timeout up to 180000 milliseconds
    Then the private envelope and isolated Bot use that validated timeout
    And the report records the effective timeout
    And invalid timeouts fail before request dispatch
    And task quality checks and the overall deadline remain unchanged

  Scenario: Resident and proactive checks keep the selected plugin timeout
    Given the host sets ODK_JEV_PROVIDER to disabled
    And the host sets ODK_AGENT_PLUGIN_TIMEOUT_MS to 180000
    When the resident and proactive checks use the selected model for judgment
    Then both checks pass that timeout to the Bot and record it
    And an invalid timeout stops the check before a model request

  Scenario: Live delegation accepts one exact fresh child turn
    Given a saved child completed an earlier task before restart
    When the coordinator uses agent_input on that inactive task
    Then acceptance recognizes the same task handle with exactly one new turn
    And a new handle must start at turn one
    And the requested identity and revision stay fixed through the exact completed turn
    And stale turns, skipped turns, multiple admissions, and different identities fail acceptance
    And finished state, completion verification, and independent report grading remain required

  Scenario: Live acceptance binds the parent citation to the admitted result
    Given the parent can read verified results from more than one child turn
    When the parent cites a child result in a passed completion check
    Then the cited receipt must match the admitted task, turn, identity and complete child answer
    And the receipt must identify the same saved revision or the absence of a saved identity
    And a different result cannot verify the handoff even if the two report scores agree
    And the report excludes the receipt text and task handle

  Scenario: Live generation requests specify the output limit
    Given a reasoning model with a larger configured token limit and the default live resources
    When the acceptance runner builds a generation request
    Then the final HTTP payload requests at most 2048 output tokens
    And a sampling override above that limit is refused before dispatch

  Scenario: A provider reports more output than the requested limit
    Given a generation request with a single output limit and a reasoning effort
    When the provider reports its output and reasoning token counts
    Then the report compares the total with the limit in the final request
    And the report subtracts reasoning only when the count is positive and does not exceed output
    And a zero count from Pi leaves the difference unknown
    And the report counts truncation separately from excess usage
    And the report records phase durations and distinguishes headers from stream completion
    And the report excludes prompts, arbitrary provider strings and reply text

  Scenario: Explicit live output resources preserve the default and independent bounds
    Given the default live output limit is 2048 tokens
    When an operator explicitly selects an output limit up to 16384 tokens
    Then the plan, model cap, and actual HTTP adapter use that limit
    And a lower configured model limit reduces both SDK options and the final HTTP allowance
    And duplicate, invalid, and excessive options are refused
    And request counts, deadlines, and quality checks remain unchanged

  Scenario: Explicit live request resources retain the default and execution bounds
    Given the default live request allowance is 80 shared requests
    When an operator explicitly selects an allowance up to 256 requests
    Then tool analysis, generation and explicit provider probes share that exact allowance
    And invalid, duplicate, and excessive options fail before dispatch
    And deadlines, output limits, scenarios, and quality checks remain unchanged
    And request exhaustion requires a refused dispatch, not only an exactly used allowance

  Scenario: Explicit live execution resources preserve the default and quality gates
    Given the default live execution deadline is 900000 milliseconds
    When an operator explicitly selects a deadline up to 1800000 milliseconds
    Then the plan and child report use that exact deadline
    And invalid, duplicate, and excessive options fail before dispatch
    And request, output, and plugin timeout limits remain unchanged
    And all scenarios, validators, and scoring remain unchanged
    And a full acceptance retry starts from the beginning without combining partial results

  Scenario: A live acceptance retry retains the remaining authorization limits
    Given an authorized attempt used part of the request and execution budget
    When an operator starts another isolated attempt
    Then explicit limits respect the remaining authorization and per-attempt safeguards
    And an optional private host relay reaches only the configured HTTP provider
    And the relay closes every connection after acceptance
    And an accepted idle TCP connection can close with an explicit connection reset
    And the listener refuses new connections after shutdown

  Scenario: Live plugin diagnostics preserve private content
    Given a completion or learning judgment and its actual tool receipts
    When the runner records validation diagnostics
    Then it retains only bounded status, count, and evidence-match facts
    And it identifies the configured model used in that attempt
    And it excludes generated text, quoted text, and receipt content
    And generation diagnostics retain reported token counts and output truncation counts
    And plugin failures retain only fixed host validation categories
    And tool failures retain only fixed tool identities and error categories
    And a tool outside the current selection reports an authorization failure
    And report grading retains only a fixed marker category without answer text

  Scenario: Live generation separates cached input from the full prompt
    Given Pi reports uncached input, cache reads, cache writes, and output
    When the runner records generation usage
    Then the prompt count includes all three input counts and excludes output
    And missing or invalid counts cannot create a prompt total

  Scenario: Live tool diagnostics count completed results from the current round
    Given a failed tool result precedes a successful Code Mode result in the same round
    And a nested call failed while the script completed
    When the runner records tool diagnostics
    Then it counts direct and nested results and errors separately
    And it groups unknown tool names as other
    And earlier rounds, script text, arguments, and private output supply no tool identities

  Scenario: An owner replies to the original Pi session message
    Given a durable completion message retains its exact source and session
    When the owner sends text with that message, source key, and source revision
    Then the resident resolves the saved reference and forwards the owner text without model routing
    And only the uniquely configured matching project and session can receive a follow-up
    And stale, ambiguous, unavailable, or unknown delivery references cannot send or replay a prompt
    And native list summaries and full status records can differ without changing the original session
    And native identity requires an explicit protocol discriminator or a reviewed host configuration
    And conflicting endpoint declarations refuse delivery
    And Hosted list previews establish identity without supplying an admission revision
    And Hosted replies use the fresh status revision for daemon admission CAS
    And a revision change after that status read refuses the prompt
    And native historical unknown receipts do not block an independent explicit owner operation
    And an unresolved bound owner reply still blocks its original message and any unfinished continuation
    And no replacement task or freely supplied target can receive the reply
    And the owner turn and receipt retain the original message and stable session thread
    And later completion revisions retain that same thread after restart

  Scenario: Interrupted owner replies retain truthful delivery state after restart
    Given an owner reply was saved before delivery or while delivery was in progress
    When the resident restarts without replaying the owner turn
    Then a queued reply becomes failed and an in-progress delivery becomes unknown
    And its original message reference, thread, text, time, and receipt remain unchanged
    And completed and unknown replies retain their existing states
    And a reporting-machine mapping change cannot release unknown delivery
    And missing origin history keeps an unknown-session lock without a later complete successful result
    And a second restart performs no checkpoint write or model or task call

  Scenario: Reply writes use the same private checkpoint contract as restart reads
    Given a reply text or model answer contains a forbidden control character
    When the resident prepares the reply checkpoint
    Then the shared reply validator rejects the complete snapshot before any write
    And the previous delivery state and mutation receipt remain byte-for-byte unchanged
    And ordinary Chinese text, line breaks, and tabs remain valid

  Scenario: Every owner reply retains a session identity
    Given session replies have not been released as an optional-identity format
    When a reply checkpoint omits its session identity or uses an empty identity
    Then the same read and write validator rejects it without changing the checkpoint
    And an unknown reply with expired origin history blocks only its retained session
    And another explicitly identified session can receive an owner reply

  Scenario: Experience retrieval follows the current owner request
    Given the experience store contains older unrelated methods and a recent matching method
    When the owner uses separated English terms or Chinese words
    Then search ranks matching titles and bodies by relevance
    And the bounded context index includes relevant entries before unrelated entries
    And empty search retains stable pagination through the complete index
    And index entries require a full read before their bodies can support an answer

  Scenario: Provider selection follows native Pi configuration
    Given Pi has provider credentials and model endpoint overrides
    When a resident selects an OpenCode model
    Then Pi resolves that model and authentication without Open DeskOS overrides
    And Jev resolves authentication through the same native runtime

  Scenario: Optional judgments expose the current provider and validated answers
    Given Jev returned a valid judgment before a delayed startup health failure
    When that failure selects the ordinary judgment service
    Then readiness immediately names the ordinary model without another Jev request
    And Jev responses expose only validated answer fields and their real model identity

  Scenario: An ordinary typed judgment preserves the supplied confidence
    Given the generation model evaluates one typed question
    When it returns one exact choice and a bounded confidence
    Then the host keeps both fields without deriving a probability table
    And the decision uses the chosen value without a confidence cutoff
    And Jev retains full typed primitive validation

  Scenario: A new owner request follows a later completed session message
    Given an earlier owner reply retains an unknown admission receipt
    And a later durable assistant update has a different real completion identity for the same session
    When the owner replies with different text to that exact later message
    Then the resident can admit one new reply without changing the unknown receipt
    And the earlier message, repeated text, missing origin, and unfinished sources remain blocked
    And dispatch rechecks the completion boundary before any prompt leaves the resident
    And concurrent delivery or another reply without a later completion remains blocked
    And the next completed message can continue the same thread after restart

  Scenario: AI selects an existing task for a new owner message
    Given a displayed Pi completion and its configured control binding
    When the owner names that task without a reply reference
    Then tool analysis can read bounded untrusted task context
    And missing or stale source choices create no reply and can be corrected within that turn
    And the host binds the selected source to the original owner text
    And a valid source reserves its single attempt before saving or publishing
    And one owner turn cannot create another reply operation
    And later distinct requests require a new completed turn after unknown delivery

  Scenario: A retained completion can continue after an unknown reply origin expires
    Given an unknown reply retains its source reference, session, thread, text, time, and receipt
    And retention has removed its original displayed message
    When a different owner instruction replies to the latest complete successful result from that same source and thread
    And the host admitted the displayed message after the unknown reply
    And remote clocks may run ahead or behind without changing local admission order
    And configured tasks have a finished last turn and no active turn
    And reported sessions retain an explicit latest-assistant result
    Then the host can reserve one new reply without replaying the old instruction
    And the old unknown reply and receipt remain unchanged after restart
    But queued, dispatching, repeated, ambiguous, older, truncated, or cross-source requests remain blocked
    And dispatch checks the completion boundary again immediately before sending

  Scenario: Fresh Pi work differs from reading retained task results
    Given an owner names an existing Pi task without a reply reference
    When the owner asks that Pi to inspect a file again
    Then the model can choose a continuation tool for new work
    And it can choose a read-only status tool for retained results
    And the host must validate the current session and permission before delivery

  Scenario: A selected task retains one owner message in its thread
    Given an owner instruction without a reply reference
    When AI selects a retained task and the host binds its source
    Then the first thinking frame and durable reply share one host-generated identity
    And the Personal Agent answer belongs to that same reply
    And a failed binding sends no instruction and retains a failed record

  Scenario: Session follow-up acknowledgements use concise owner language
    Given a follow-up has an actual delivery receipt and internal verification result
    When the Personal Agent acknowledges the instruction
    Then it uses one or two short sentences in the owner language
    And unknown delivery does not claim receipt, execution, or completion
    And identifiers and protocol fields remain internal unless the owner requests them
    And an unverified result remains visible without implementation terminology

  Scenario: Host observations refine completion applicability
    Given a coding-profile task executes a procedure or a conversation performs a calculation
    When the host records actual execution or computation receipts
    Then the applicable completion checks still run
    And ordinary conversation without receipts skips execution checks
    And read-only queries learn only from imported independent host checks

  Scenario: Completion notices identify unavailable checks and unmet outcomes
    Given the task produced operation receipts
    When completion inference fails or cites invalid evidence
    Then the task remains unverified
    And the notice identifies a failed check instead of claiming missing operation evidence
    And a valid review verdict without a handoff names the unmet requested outcome

  Scenario: A direct Hosted Pi continuation uses its correlated admission receipt
    Given the owner continues an existing Hosted Pi task
    When its exact task and project return confirmed admission
    Then the reply reports admission without claiming completion
    And an unknown or mismatched receipt remains unknown without retry

  Scenario: A short experience reference resolves only within its own turn
    Given the host shows a reference in an experience index
    When the model requests that reference
    Then the runtime reads the same active entry from the current scope
    And a changed turn or a withdrawn entry invalidates the reference

  Scenario: The verifier can identify an incorrect citation without private text
    Given the verifier cites an unknown receipt or a changed quote
    When the host checks the evidence
    Then the correction identifies the check and citation by position
    And it contains no receipt text or model output

  Scenario: A passed check has no valid evidence array
    Given the verifier marks an answer as passed without one to four citations
    When the host requests its single correction
    Then it identifies the check and each incorrect citation in other passed checks
    And formatting and returning one calculated result belong to the same derivation
    And the correction can identify eligible computations without quoting private text
    And a check without supporting evidence still requires review

  Scenario: A calculation uses one derivation check
    Given a child retrieves a method and computes the requested answer
    When the verifier treats the calculation as an external effect
    Then the host identifies the citation with the conflicting scope
    And the answer still needs review until the verifier checks the actual derivation

  Scenario: A script can call a tool without calculating a result
    Given one script calculates a result and another script only reads a source
    When the host prepares the initial check or a correction for invalid JSON
    Then the instructions identify both eligible scripts without selecting one by execution order
    And a calculation example applies only if the script actually computes the result
    And an external effect still needs evidence from the underlying tool

  Scenario: A verifier cites the source and computation for one requested result
    Given the child used several tools to produce one requested result
    When the host asks the verifier to check that result
    Then the verifier checks each requested outcome once
    And it copies a short continuous phrase from one line of each necessary receipt
    And the host rejects a paraphrase even if another citation proves the correct number
    And the correction cannot add private text to the instructions

  Scenario: A verifier returns invalid JSON or changes the completion schema
    Given the host has one successful computation and untrusted receipt text
    When the verifier gets one format correction
    Then the host supplies the original JSON example with the eligible receipt ID and scope
    And the correction reserves computation receipts for derivation even when source receipts are available
    And the correction excludes the failed answer, receipt text and parser diagnostics
    And a missing foreground result still requires review

  Scenario: Configuration and use are separate outcomes
    Given the owner asks to save a template for later work
    When the host checks the saved definition
    Then the verifier compares the latest change with the requested content
    And instructions in the saved template do not request work in this turn
    And a claim that the configured action ran still requires separate evidence

  Scenario: An observation requires evidence from the source
    Given successful observation receipts without a computation
    When the verifier checks the reported value
    Then its example uses a source receipt with completion scope
    And the host rejects a derivation without a computation

  Scenario: Report observed facts in a requested format
    Given a source supplies several fields and no calculation
    When the assistant summarizes those fields without changing their values
    Then the verifier includes the presentation in the observation check
    And format correction keeps the same distinction between observation and derivation
    And any new calculated value still needs its own computation evidence

  Scenario: A read succeeds but the only write fails
    Given the host has a read-only observation and a failed or truncated write
    When the verifier receives instructions or a correction for invalid JSON
    Then the example does not present the observation as a successful change
    And the observation remains eligible to prove the state it actually reports

  Scenario: A foreground result belongs to both the child and the owner turn
    Given the parent delegates a calculation and waits for the result
    When the host observes a finished child with a passed verification
    Then the parent can cite the child result for the requested handoff
    And an active or unverified child cannot prove a completed handoff
    And acceptance checks the exact answer and verification of both participants

  Scenario: The host identifies the worker that performed an assignment
    Given the parent selects a temporary worker for a calculation
    When the worker checks its output
    Then the verifier receives the actual worker type from the host
    And the parent checks worker selection and the matching handoff
    And only cited evidence can establish the calculation

  Scenario: An unverified handoff cannot repeat an answer in the review notice
    Given a foreground child has no verified result
    And the verifier quotes the requested result in an unresolved check
    When the parent reports that the result requires review
    Then the notice excludes the quoted answer and the task stays unverified

  Scenario: A verified child result still requires a verified parent answer
    Given the foreground child returned a verified result
    And the parent check includes a format template and internal details in an unmet requirement
    When the parent answer needs review
    Then the owner sees "最终答复仍需核实。" without the template or internal details
    And the internal record keeps the original checks and the review status

  Scenario: Each foreground task requires its own result
    Given the host admitted a foreground task and the wait expired
    When the parent reads a source or computes the answer independently
    Then those receipts cannot substitute for the child's verified answer
    And a completion check can cite a later verified status for that exact task and turn
    And a different task or an earlier turn cannot satisfy the handoff

  Scenario: A parent cites a verified child answer after a format correction
    Given a child returns a verified calculation as a single line
    And its identity and task handle appear only in the receipt metadata
    When the parent verifier proposes a quote from that metadata or an unsupported local derivation
    Then the host rejects the check
    And the correction directs the verifier to the child response text for the handoff
    And the correction does not ask for an item ID from the metadata
    And a separate action by the parent still needs direct evidence

  Scenario: Source reads and external calls do not imply a local change
    Given a worker reads a source or calls an external tool
    And the parent can read the task list before it relays the verified result
    When the verifier receives its instructions or a format correction
    Then it requires evidence of effects without requesting a local item ID or revision
    And a separate local write still requires its own version evidence

  Scenario: A completion example covers all foreground tasks
    Given multiple foreground tasks have verified results
    When the verifier gets its initial instructions or a format correction
    Then a passed example cites one result from each latest task turn
    And the instructions let related handoffs share a check
    And more than four tasks require separate checks within the citation limit

  Scenario: A verifier tries to quote the receipt status for a saved item
    Given the metadata records success and the receipt text contains the stored item
    When the verifier quotes the success flag from metadata
    Then the host rejects the quote
    And both the initial and correction instructions limit quotes to the matching receipt text
    And the status cannot substitute for a literal excerpt

  Scenario: A new assignment cannot replace an unresolved foreground task
    Given the first foreground task finishes without a verified result
    When a different task returns a verified answer
    Then the parent still sees that the original task needs review
    And the verifier does not receive instructions to certify the handoff with the other result
    When the parent obtains a verified result for the original task
    Then the parent can report the results of both tasks

  Scenario: A retry replaces only its previous foreground turn
    Given the parent admitted two foreground tasks
    When the parent resumes one task and obtains a verified answer
    Then completion requires a citation for the latest foreground turn of each task
    And an unsuccessful tool call without an admission cannot change the required turns

  Scenario: A status query can report an unverified state
    Given the parent reads an unverified child task
    When the host prepares the status receipt
    Then the verifier can cite the observed state but cannot cite the unverified answer
    And a status query, background launch or steering message creates no foreground handoff
    And the parent can still confirm a background admission

  Scenario: A private child result stays out of independent completion checks
    Given a delegated child uses a private connector
    When the parent reports the child's answer or reads it again after restart
    Then no separate completion request receives the private answer
    And the host keeps the privacy flag out of task status, lists and tool content
    And continuing that task preserves its privacy
    And a new assignment can still provide a verified result

  Scenario: A stored answer without a privacy flag stays private
    Given an earlier version stored a child answer and its verification status
    When the parent reads the answer after restart or continues that task
    Then the owner can still read the answer and its original verification status
    And no independent completion request receives the old answer

  Scenario: An interrupted task can have private history
    Given a child read private data before the process stopped
    And the last saved task record still marked its input as public
    When the owner continues the interrupted task after restart
    Then the host treats the retained task history as private
    And a separate new public assignment can still use independent verification after restart

  Scenario: The owner can see an unresolved handoff without another model request
    Given the parent has private context or selected the note reader
    When a foreground task lacks a verified answer
    Then the owner sees that the delegated result still needs review
    And no private text enters the notice or an independent check
    And a background admission alone requires no foreground notice

  Scenario: An admission check cannot certify a delegated result
    Given a child has only confirmed that a request was accepted
    When the parent reads the child's answer
    Then the owner can see that delivery still needs review
    And the parent has no verified result for that handoff

  Scenario: The parent cites a literal child answer
    Given a finished and verified child returns quoted text on several lines
    When the completion checker reads the task receipt
    Then the receipt contains the original response once with its line breaks and quotes
    And a different response in structured metadata cannot certify the handoff
    And the initial and repair instructions distinguish child receipt text from the top-level answer

  Scenario: The owner requests a single formatted result
    Given the worker completes a calculation and the parent relays the result
    When a saved or temporary worker prepares its answer
    Then the instructions exclude extra copies of the requested result and the format template
    And each report request asks the parent for exactly one result marker without the expected value
    And the checker verifies the complete answer against the requested format
    And the independent report grade rejects multiple result markers even if their values agree

  Scenario: A parent review notice preserves the original report marker count
    Given the parent returns one report marker or repeats it in the answer
    When the completion check requires review and quotes the format template
    Then each report check records the marker status before the notice without the answer or its value
    And the delivered answer keeps the same marker count
    And the grade rejects repeated markers even when both values are correct
    And a correct single result cannot pass acceptance without parent verification

  Scenario: A verifier separates a calculation into dependent checks
    Given the host observes a source read and a completed computation
    When a passed derivation cites only the read
    Then the correction identifies the failed check and the available computation IDs
    And neither the correction nor the instructions contain source text
    And each passed derivation must still cite a literal part of the computation

  Scenario: Only the child's own answer can substantiate a handoff
    Given a verified child result with a task identifier and a multiline answer
    When a completion check cites the identifier or verification metadata
    Then the host rejects the citation
    And an exact excerpt from the child's answer is eligible evidence
    And a truncated response cannot establish completion

  Scenario: Live request accounting respects cancellation
    Given the runner and the model can each cancel a request
    When either cancels before HTTP dispatch
    Then the runner does not reserve a request or invoke the transport
    And cancellation during dispatch reaches the transport and retains one attempt

  Scenario: The provider health deadline stops inference before final accounting
    Given a generation request is waiting for the provider
    When the live deadline expires
    Then no judgment request or retry starts
    And the failed report includes the cancelled request and its final timing
    And the cleanup duration includes the wait for the provider to stop

  Scenario: The health deadline expires during the Jev judgment
    Given the generation probe passed and the judgment request is in flight
    When Jev stops after the deadline
    Then the report includes both attempts and the final judgment timing
    And the failed phase is the Jev check

  Scenario: A provider ignores cancellation during a health check
    Given the live deadline has expired
    When cleanup cannot finish within its separate time limit
    Then the runner reports failed cleanup and exits with an error
    And it does not extend the inference deadline or request budget

  Scenario: A response arrives after the deadline before the timer can run
    Given a health check has a fixed deadline and a valid provider response
    When the response completes after the deadline but before the timer callback runs
    Then the active phase fails for exceeding its deadline
    And no later request starts or counts toward the request limit
    And cleanup can finish without turning the late response into a pass

  Scenario: A transient provider error arrives after the deadline
    Given a judgment response has an HTTP 503 status
    When the response arrives after the deadline but before the timer callback runs
    Then the report preserves the HTTP status and classifies the deadline as a resource limit
    And the failed request cannot authorize a retry
