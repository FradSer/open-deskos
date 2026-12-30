Feature: Personal Agent delegates general tasks to DeskOS child agents
  Scenario: A delegated report follows a requested template
    Given a worker has obtained the required evidence
    When the next model step can deliver the answer
    Then the worker must fill the requested template once and omit the example
    And it must disclose missing evidence instead of guessing a value

  Scenario: One registry links bots to stable direct conversations
    Given a saved identity, an assigned task, and a direct conversation in the previous store
    When the resident upgrades and reopens its private registry
    Then the registry retains each handle and the author of each old answer
    And changes to the old files cannot replace a current profile or revive an old task
    And a damaged private thread stays unavailable without blocking other bots

  Scenario: Pi Durable owns one task per accepted bot turn
    Given a direct message, an assigned task, or a room message
    When the host admits work for a bot
    Then it creates a Durable task with a stable turn key before starting that worker
    And the task journal contains no message, role text, or model credentials
    And a restart cancels unfinished work without another model or tool call
    And the worker submits its input once with the same turn key
    And the Durable outcome distinguishes successful, failed, and cancelled work
    And cleanup errors cannot disclose private text in the scheduler journal

  Scenario: Damaged room history stays isolated
    Given one room has a damaged round and another room has valid history
    When the owner lists bots and rooms after a restart
    Then the damaged room reports unavailable and accepts no further work
    And the other rooms and direct conversations remain available
    And the resident does not replace the damaged records

  Scenario: The room store fails during cancellation
    Given a room has two running members and a completed reply
    When the owner stops the room but the registry cannot save the change
    Then the host stops both running members and reports the room as unavailable
    And a direct conversation can still run
    And after a restart the host retains the completed reply and marks unfinished replies interrupted

  Scenario: A room keeps a bounded recent history
    Given more than 32 completed rounds in a room
    When the owner reads the room after a restart
    Then the response reports all omitted rounds without splitting a round
    And the next request continues the original sequence
    And the model sees at most eight recent public rounds

  Scenario: Long public replies fit each room member's next request
    Given four members publish long answers with Unicode characters
    When the owner speaks again
    Then each member can read the latest question and an excerpt from every completed answer
    And the history identifies that member's own speech by its stable identity
    And each line has at most 2000 Unicode code points before the ellipsis
    And the encoded room context fits in 32 KiB without shortening the display records

  Scenario: A private preview belongs to one active turn
    Given a streaming bot has an active direct or room turn
    When the display reads that conversation
    Then only that running turn can show the latest bounded draft
    And the list, task tools, shared checkpoint, and persistent display history contain no draft
    And cancellation fences a late preview and answer

  Scenario: The owner selects a discussion group
    Given two to four saved bots have independent private conversations
    When the owner creates a room and sends a question
    Then each selected bot answers in a separate Durable conversation for that room
    And each bot sees only public room context and its own role
    And the bots cannot use tools or authorize other work
    And answers keep the author from admission even after a profile change
    And the room remains private to an authenticated owner display

  Scenario: A bot keeps the current profile and its own conversation
    Given a member has answered once and the owner updates its role
    When the member replies again
    Then it sees its current role and one copy of the previous public answer
    When another member's Durable journal replaces its own
    Then the host rejects the request without a model call or a change to that journal

  Scenario: A process stops while four bot turns are running
    Given the resident has a private message, a delegated task, and two pending room replies
    When the process exits without cleanup and its writer leases expire
    Then the next resident marks all four replies interrupted
    And it starts no worker until the owner submits a new turn
    And the next turn continues the original room sequence

  Scenario: Mentions route a room question
    Given room members have names and stable identifiers
    When an owner mentions members by identifier or an unambiguous display name
    Then only those members run, once each, in the order of the mentions
    And an unqualified question or an explicit @all goes to every member
    And an unknown or ambiguous mention cannot send a message to everyone
    And an email address is not a mention

  Scenario: Room admission and cancellation are atomic
    Given one member is busy or the host has insufficient capacity for the selected members
    When the owner sends a room message
    Then the host starts no worker and stores no partial round
    When the owner stops a running round
    Then completed replies remain and every other participant stops
    And a stale cancel or send cannot affect the next round

  Scenario: The owner opens a saved bot without a parent turn
    Given the resident has the subagents plugin and a saved identity
    When the owner opens Bots on an authenticated display
    Then the list shows the saved identity and its latest execution and verification states
    And the list contains no role, message, tool record, or memory
    When the owner sends a message to the selected identity and conversation revision
    Then the host admits the exact text to that bot's private conversation
    And only the requesting display receives the requested conversation
    And no parent turn, public checkpoint, or task tool contains the direct messages

  Scenario: The owner asks a bot about the last result from the Personal Agent
    Given the last visible turn is a finished assignment to the selected bot
    When the owner asks a direct question about that result
    Then the bot receives the displayed answer and its verification state for this turn only
    And the bot receives no parent request, private context, or new authority from that result
    And the display cannot supply a different result
    And the order and count of turns survive equal timestamps and a continued assignment

  Scenario: More than one bot can work at a time
    Given two saved bots and a task from the Personal Agent
    When both bots receive a direct message
    Then each answer returns to its original message even if the second bot finishes first
    And direct and delegated work share the four-worker limit and each identity's exclusive use
    And an owner can stop only the selected active turn
    And a late answer cannot replace a cancelled turn

  Scenario: Profile and conversation changes invalidate old commands
    Given two displays have the same bot profile and conversation
    When one display changes the profile or sends a message
    Then the other display cannot overwrite the change or repeat the message with its old revision
    And earlier answers keep the name and avatar that the bot used
    And a later message uses the current role and the same private conversation

  Scenario: The resident reopens a bot after a restart
    Given a saved bot has direct messages and tasks from the Personal Agent
    When the resident restarts
    Then the bot shows its recent direct messages and identifies delegated tasks separately
    And the display reports how many older turns it omits
    And an interrupted turn cannot start again without a new owner request
    And an unavailable private conversation cannot expose another bot's messages

  Scenario: A display loses a bot receipt
    Given two local clients use one authenticated display relay
    When the link fails after a client sends a bot command
    Then the client reports the uncertain outcome
    And reconnect does not send the command again
    And a bot response never reaches the other client or the display cache

  Scenario: Current work references come from the task owner
    Given saved and temporary child tasks in the existing private task store
    When the selector requests current work references before and after a restart
    Then the task owner supplies bounded identities, lifecycle, time, and verification states
    And those references exclude responses, roles, Memory, and execution permissions
    And referencing a task neither starts nor repeats its work

  Scenario: The parent can delegate work that uses an installed connector
    Given an installed MCP connector and a saved child identity
    And the previous turn created that identity
    When the owner asks that child to analyze a report through the connector
    Then the model can select the delegation tool
    And the parent can admit the child without calling its connector directly
    And naming the saved identity does not request another identity change
    And a task request cannot change the saved identity

  Scenario: The child can cite literal MCP text in a completion check
    Given a public MCP call returns text and an equivalent structured result
    When the host collects the completion receipt
    Then it keeps the literal text once with the connector ID, revision and additional fields
    And it keeps structured data that differs from the text
    And the checker rejects an altered quote

  Scenario: MCP receipts retain their evidence limits
    Given a private, failed, truncated or malformed MCP result
    When the host prepares the completion check
    Then the host keeps private data out of the check
    And it does not promote failed or truncated receipts or decode malformed wrappers

  Scenario: The host executes an admitted child with its own catalog
    Given the owner requested an isolated child and the parent called the selected tool
    When the child executes that exact assigned task
    Then the child receives its restricted catalog without another tool analysis
    And only the child's inherited permitted capabilities become active
    And task text cannot grant recursive delegation, identity, package or application mutations
    And cancellation prevents activation while each admitted turn receives fresh mutation reservations

  Scenario: The child catalog uses the same reviewed permissions for both configuration formats
    Given the owner configured desktop control for the parent with a legacy or current declaration
    When a child receives its own tool catalog
    Then the child has no desktop control tools
    And it retains permitted read-only tools

  Scenario: A temporary child runs an independent task
    Given an explicit task request within configured capabilities
    When the Personal Agent starts a temporary child
    Then it returns an exact task handle before the task finishes
    And the child receives the task without the parent conversation
    And its conversation and memory have a separate private home
    And its finished response is distinct from verified completion
    And host admission selects fixed direct child execution
    And the child cannot delegate another child or change saved identities

  Scenario: A saved child retains its identity
    Given a saved identity with a role and a built-in avatar
    When the owner starts that identity again after restart
    Then it uses the saved role and the same identity-specific home
    And it does not share another identity's memory
    And only one task can use that identity at a time
    And status carries its saved avatar while it runs
    And an identity update reads its saved role and exact revision first

  Scenario: A revision check does not create a new identity change
    Given the owner requests a saved identity and the host returns its revision
    When the agent submits the same identity in the same turn with that revision
    Then the host rejects the duplicate without a second write
    And a stale revision that prevented a write permits correction with the current revision
    And a later owner turn has a separate reservation

  Scenario: An identity definition can contain instructions for future work
    Given the owner asks to save a role with a template
    When the tool saves that role
    Then the tool identifies the saved definition and revision as the result
    And the assistant keeps the template for the future assignment

  Scenario: A saved child checks learned methods before reporting a missing procedure
    Given verified experience from an earlier task contains a relevant report procedure
    When a later report omits that procedure
    Then the child reads the relevant full experience before concluding that the procedure is unavailable
    And an absent or unsupported method still requires review

  Scenario: A delegated child receives the tools that it can use
    Given the child has an installed connector and no visible learned experience
    When Pi prepares the assignment
    Then the tool list includes the same Code Mode executor that Pi activates
    And the child can discover and call the connector but cannot disconnect it
    And neither direct calls nor Code Mode can access an empty experience store
    And a search with no matches cannot hide a nonempty experience store

  Scenario: A delegated child has enough evidence to report a result
    Given the assigned source supplies the inputs and method
    And the child has run the calculation in Code Mode
    When the child checks the output against all requested criteria
    Then it returns the supported result once without repeating discovery or searching experience
    And it can still use an admitted tool for a missing input
    And the completion check receives the original source and calculation receipts

  Scenario: A cancelled child cannot report successful completion
    Given a child is starting or working
    When the owner cancels its exact task handle
    Then the child receives cancellation
    And late answers cannot become successful task results
    And the runtime does not replay the task

  Scenario: A completed prompt still owns its slot during cleanup
    Given a worker returned its answer and has not closed yet
    When the owner stops one task, a conversation, a direct bot, or a room
    Then the host keeps that answer and cancels only pending or running prompts
    And resident shutdown waits for cleanup without cancelling that answer
    And the same identity remains busy until cleanup finishes

  Scenario: The registry cannot record a cancellation in progress
    Given the owner has several running delegations
    And the registry rejects the first cancelling update
    When the owner stops the parent conversation
    Then the host returns the identifiers of all runs it stopped
    And the host publishes each stop and saves the other updates
    And a later terminal write can still record each cancellation

  Scenario: A restarted runtime preserves uncertainty
    Given a recorded task was running before the host stopped
    When the runtime opens its private records again
    Then the old task becomes interrupted
    And no child is started automatically
    And final verification remains incomplete

  Scenario: An unsupported worker learning status cannot disable task storage
    Given a child returns an unsupported learning status
    When the runtime records its finished answer
    Then learning requires review without accepting the unsupported status
    And later tasks and saved records remain available after restart

  Scenario: Task ownership and storage are bounded
    Given another runtime owns the task records or a private path is linked
    When a new runtime attempts to use that storage
    Then it refuses the operation
    And it preserves existing records

  Scenario: A bot uses its saved name and role in a direct conversation
    Given the owner selects a bot in the authenticated Shell
    When the resident prepares a direct reply
    Then the bot receives its saved identifier, name, and role as profile data
    And the selected bot cannot delegate, manage identities, or access the parent's history
    And a normal Personal Agent request still uses tool analysis

  Scenario: The owner steers a running delegated child
    Given agent_status identifies an active delegated task and its current turn
    When the parent sends agent_input with mode "steer" and that exact turn
    Then the tool confirms only that the message is queued
    And the child takes queued messages once in arrival order before its next model step
    And the host starts no new worker and changes no tool permissions
    And normal input still requires an inactive task

  Scenario: A child steer cannot escape its original turn
    Given a child can receive up to eight pending messages with a total of 8192 UTF-8 bytes
    When the task stops or settles before the next model step
    Then the host discards pending messages without another run
    And an old worker cannot read or update a later invocation of the same task
    And a late message, an aborted send, or an incorrect turn cannot change the queue
    And task tools cannot steer a direct conversation or a room
    And task records, activity reports and scheduler journals contain no queued text

  Scenario: TaskOutput returns one answer from the current turn
    Given a child role and request specify the answer format
    And the child's private verification summary repeats the answer
    When the parent starts, resumes, lists, checks or stops the task
    Then the parent sees the task handle, turn and verification status
    And only a result can include the child answer
    And no result copies the role, request or private verification summary
    And the local task record retains those fields for the owner

  Scenario: A delegated child reports live activity
    Given a delegated task has started
    When its worker reports progress
    Then agent_status and agent_list report the same start and latest activity time
    And an older timestamp cannot replace the latest one
    And progress does not rewrite the saved task

  Scenario: A resident closes with queued child messages
    Given two active tasks each have a pending steer
    When the owner stops the first task and closes the resident
    Then stopping the first task leaves the second task available
    And each child stops once and loses its unconsumed messages
    And the next resident opens the records without starting a worker

  Scenario: The owner stops the parent conversation
    Given the parent has pending and running delegations including background work
    And direct and room conversations have independent owners
    When the owner stops the parent conversation
    Then the resident stops each current delegation once and discards pending messages
    And other conversations and subsequent delegations can continue
    And a timeout or interruption of a tool wait alone leaves the delegation running

  Scenario: Steering preserves the latest model request across compaction
    Given a child receives an instruction after each of two completed tool steps
    And both steps can use the same tool call identifier
    When Pi compacts the first step and builds the next request
    Then the child receives the summary and the retained tool exchange exactly once
    And the earlier instruction precedes the retained step
    And the later instruction follows that step without splitting any results
    And no earlier history returns to the request

  Scenario: An operator checks delegation with a real Pi model
    Given a new isolated home with synthetic tasks and two saved profiles
    When the operator explicitly starts the live check
    Then Pi processes a delegated task and a follow-up on the same task
    And the host checks the reply and status of each turn
    And a direct message stays out of the room request
    And only the mentioned room member answers without tools
    And the report omits private content and provider credentials

  Scenario: Planning a delegation check is offline
    Given the operator has not supplied the live flag
    When the operator previews the checks
    Then the plan lists the selected paths and their call limits
    And the check opens no account, conversation or gateway

  Scenario: Verify all delegation paths with one private Pi model
    Given a private Pi directory selects one declared chat model with a literal test key
    When the operator starts the configured live delegation check
    Then the child, direct message, room, Hosted Pi and native gateway use that provider, model and endpoint
    And a model-specific thinking level takes precedence over the default level
    And the check loads no operator extensions, skills, commands or existing sessions
    And the report excludes credentials and the endpoint
    When the selection is ambiguous or HTTP targets a host outside loopback
    Then the check stops before any provider request

  Scenario: A saved identity receives a new assignment after a restart
    Given the parent and a saved child finished an earlier assignment
    When the owner requests new work from that child after a restart
    Then the parent sees the previous answer as history only
    And the current request identifies how to start the new assignment
    And the parent gets the reporting instruction only after the current tool returns a verified result
    And a running, failed, or incomplete assignment cannot activate that instruction

  Scenario: A foreground delegation returns the actual child result
    Given an owner selects an installed child tool
    When the model starts or resumes a child without requesting background work
    Then the tool waits for the selected turn
    And its receipt distinguishes the response from the completion check
    And switching the waiting mode cannot admit the same request twice

  Scenario: A foreground task outlasts a status read
    Given a child needs more than 30 seconds to produce a verified result
    When a status wait expires
    Then the foreground start or resume still waits for the assigned turn
    And the parent receives the final result without another task or status call
    And cancellation releases the wait without replaying the work

  Scenario: A delegated answer and its verification travel separately
    Given a child returns a single result in the requested format
    And the independent check repeats that result in an unmet requirement
    When the parent reads the task
    Then the answer contains only the original result
    And the task still reports the review requirement separately

  Scenario: A parent relays a requested format once
    Given a child can return an answer in the format that the owner specified
    When the parent starts, continues, or reads that task
    Then the current turn directs the parent to send the result once without repeating the template
    And the parent must keep any verification limitation
    And an unrelated turn receives no delegation guidance

  Scenario: A background delegation supports one bounded wait
    Given a child is still running in the background
    When the model requests its output
    Then the status tool waits for completion by default
    And block false or a timeout returns the latest state without a previous result
    And cancellation ends the wait without stopping or replaying the child

  Scenario: A child applies the assigned calculation
    Given the owner delegates a calculation from supplied data
    When the child receives its isolated instructions
    Then the child must run the requested method against the inputs
    And the instructions name the JavaScript output function that Pi supplies
    And they require the final result once in the requested format
    And the parent reports the actual child result without repeating the work

  Scenario: A new assignment starts a fresh thread for the same saved identity
    Given a saved child finished an earlier assignment
    When the owner starts a different task after restart
    Then the child retains its identity and eligible experience
    And the new prompt contains no transcript from the earlier assignment
    And continuation by task ID reopens only the selected transcript
