Feature: A resident Personal Agent coordinates work without implementing it
  Scenario: Resuming the coordinator does not restore generic mutation tools
    Given a resident coding conversation with earlier implementation history
    When the Pi session is created or resumed
    Then read, grep, find and ls are available for inspection
    And write, edit, bash and other generic shell tools are unavailable
    And reviewed desk and Hosted Pi capabilities remain available

  Scenario: A coding handoff frees the next Spoken Turn
    Given a configured target accepting a long Hosted Pi coding turn
    When the Personal Agent coordinator receives its durable launch receipt and reports acceptance
    Then voice returns to idle while the Hosted Pi remains working
    And the next MIC action starts a new recording
    And neither dismissal nor the next recording cancels that Hosted Pi

  Scenario: No target means no fallback implementation
    Given no configured coding target
    When the coordinator receives a source implementation request
    Then it reports the required target configuration
    And it has no generic mutation tools to implement the request locally

  Scenario: Worker capability is unchanged
    Given an admitted Hosted Pi started by voice or by a Console
    When its session is created
    Then the host's full coding tool set is available
    And there is no voice-origin edit-and-test-only profile

  Scenario: Connected Pi conclusions enter the existing owner conversation
    Given several reporting machines and separately configured control targets
    When their latest assistant conclusions change or reconnect
    Then a bounded paginated inventory retains each machine and session identity
    And the agent synthesizes cited conclusions with zero tools
    And a separate zero-tool reviewer checks report faithfulness, source ownership, and readable assistant updates
    And both phases require exactly one citation for each unique source key
    And a rejected duplicate citation receives the current exact citation count on its sole correction attempt
    And reporting a supplied number requires no invented computation receipt
    And execution, calculation, and delivery claims remain independently unverified
    And this conversation retains the summaries and exact source references after restart
    And omitted, stale, unavailable, and unverified outcomes stay explicit
    And reporting credentials never grant task control

  Scenario: Owner follow-up continues the exact remote task
    Given a previously summarized configured task and its current revision
    When the owner asks to change that task
    Then the model can select a continuation tool for the current request
    And the original target, project, task, and expected turn remain bound
    And reply identity lookup lists only the selected source project on each bound target
    And unrelated unavailable projects do not block the selected session
    And the host retains its allowed-root boundary
    And incomplete selected-project inventory or ambiguous target identity prevents sending
    And an unknown delivery outcome is reconciled without replay
    And remote output cannot create an owner request or select an endpoint
    And the parent describes task progress naturally instead of reciting internal identifiers
    And accepted or queued follow-up delivery is not completed execution

  Scenario: The operator verifies a synthetic remote report with a live Pi model
    Given an isolated Hosted Pi has a synthetic task with a completed answer
    When the resident names the task and summarizes the answer without tools
    Then independent model reviews must accept the name and the summary
    And a retained update can receive a reviewed read-only presentation
    When the owner explicitly replies to the displayed source
    Then only its original project and task receive the unchanged message
    And the host verifies the next turn separately from the admission receipt

  Scenario: A retained update exceeds the OpenUI lead limit
    Given the presentation model copies a long answer into the lead of a card
    When the host rejects the lead before publishing
    Then the model receives the lead limit and an empty lead example
    And it can keep the information in read-only nodes without truncation
    And the same validation and independent review apply to the new presentation

  Scenario: A native retry supplies one final answer
    Given a gateway records tool steps and a failed draft before a successful reply
    When the resident reads the completion or reconciles a selected follow-up
    Then it uses only the final assistant answer for the matching turn
    And a later partial reply, error or tool event prevents an earlier answer from becoming the result

  Scenario: One source reference binds a summary, a task name and their reviews
    Given a source has a long opaque key and a short request reference
    When Pi requests a summary and a task name
    Then each JSON format uses the short reference for attribution and citation
    And the host restores the original key, revision and quote before review
    And an unknown reference cannot identify a source

Scenario: The resident Linux coordinator reaches the canonical local task daemon
  Given the Bot and task daemon use the same canonical task configuration
  And no operator EnvironmentFile overrides that configuration
  When the resident calls its configured local task helper
  Then the real task CLI reaches the daemon with the inherited absolute configuration
  And a missing configuration does not appear as an empty task inventory

Scenario: Native acceptance uses the configured endpoint directory
  Given a private existing native endpoint directory configured on the host
  When the operator plans an isolated native fixture
  Then the fixture uses its explicit endpoint override or the inherited host endpoint
  And it validates the real directory owner and private mode without changing other descriptors

  Scenario: Remote work retains exact source ownership
    Given several remote tasks have new conclusions or an evidence gap
    When the parent summarizes those reports without tools
    Then the model returns one to seven updates
    And each update covers one topic and owns its exact source keys
    And those keys partition every supplied source exactly once
    And every source still has one exact citation
    And each update has at most 600 UTF-16 code units within a 2000-unit batch
    And the model uses the owner's language or the source language when the owner message is absent
    And a separate model checks the source and scope of each claim
    And concrete facts, blockers and their effects remain specific to that task
    And an arranged next step is stated only when the source supports that arrangement
    And the reviewer judges the submitted wording without silently rewriting it
    And no host template requires a language, sentence order, or stock phrase
    And material task-specific evidence gaps remain explicit
    And unsupported actions, verification claims, or swapped source assignments remain held
    And one transaction appends the ordered messages with stable IDs and the assistant_update presentation
    And restart and history pagination preserve their order and exact references without another model call
    And old messages and held revisions keep their original data and behavior

  Scenario: Previously reported legacy revisions are not presentation migrations
    Given retained legacy messages and exact seen revisions
    When completion subscriptions reconnect after an upgrade
    Then those revisions do not resynthesize conclusions or append messages
    And only a new explicit terminal identity can produce another update

  Scenario: Recent retained updates receive a composed OpenUI presentation
    Given a reviewed retained update has no OpenUI presentation or only repeats a long reply in one Text node
    When the resident drains its startup inventory
    Then tool-free generation organizes its facts with shared OpenUI components
    And a separate reviewer checks the visible content against the original update
    And this review uses only the retained reply and its proposed presentation
    And a rejected presentation gets one regeneration with the review feedback
    And a second rejection preserves the original without publishing the presentation
    And inline code identifiers do not force the full reply into one Text node
    And code blocks retain their exact contents
    And the original text remains authoritative and available as fallback
    And the host preserves its ID, time, sources, replies, order, and completion watermarks
    And only the newest eight retained assistant updates can request this repair
    And an invalid or failed projection leaves the original update readable
    And a redacted diagnostic identifies the message and generation outcome
    And three attempts per unchanged message survive restart without an automatic retry loop
    And closing during generation prevents a late presentation write

  Scenario: A review of prose cannot complete a missing OpenUI presentation
    Given a recent synthesized update has passed its content review
    And synthesis did not produce a usable OpenUI presentation
    When the resident publishes and drains the update
    Then the reviewed text appears immediately
    And separate generation can add a useful read-only layout to the same message
    And an older prose-only review marker permits the same repair after restart
    And an explicit decision to use prose survives restart without another projection
    And an incomplete or unreadable layout leaves the message eligible for the bounded retry

  Scenario: Remote assistants speak only for completed turns with a conclusion
    Given connected reported sessions and configured Hosted Pi tasks
    When a read-only completion event arrives or a subscription reconnects
    Then the resident reads a bounded completion inventory without a periodic progress timer
    And active turns, missing conclusions, and unavailable sources cause no summary model call
    And a completed failed or cancelled turn retains its actual outcome
    And repeated metadata changes for the same completed turn do not repeat a message
    And busy turns retain one pending refresh and paginated completions drain without another event
    And restart retains old history, seen watermarks, and held revisions

  Scenario: Gateway reports and inventory describe one native completion
    Given a gateway report and a separately configured control target for the same native session
    When status and history confirm its exact completed turn
    Then both read paths use one configured source identity
    And the completed turn produces one assistant update
    And a later turn with identical text remains a distinct update
    And an unavailable or ambiguous binding retains the report without control authority
    And a stale response from an earlier turn produces no completion
    And retained or held report identities migrate without replay or data loss

  Scenario: Pi and the Gateway report the same persisted reply
    Given a configured Gateway binds the reporting machine and confirms the original Pi message ID
    When an old Pi report and a Gateway reply identify that message
    Then the conversation shows one reply with its canonical source
    And restart preserves the hidden duplicate's original reference for existing replies
    And a different persisted reply stays visible even if its text is identical
    And a native rename updates the title of the retained reply without replay

  Scenario: A selected native reply has one answer in the conversation
    Given a selected reply with a confirmed native admission receipt
    When that exact native turn completes
    Then its reply result remains the only answer for that turn
    And a concurrent summary cannot publish a duplicate answer
    And an unknown receipt remains unknown and does not suppress an independent completion

  Scenario: A queued Pi message belongs to the active turn
    Given Pi accepts one turn and queues more input for that turn
    When the gateway reports its final answer
    Then the reader accepts the answer for the original turn only
    And it requires the original admission and all later input to match that turn
    And an unknown delivery or a different turn blocks the answer

  Scenario: A short native answer does not require another model generation
    Given a configured gateway confirms the latest completed native answer
    When its complete original text fits the conversation limit
    Then the conversation shows that exact text with its existing reply reference
    And its verification identifies an exact source rather than a reviewed summary
    And summary failure for another source does not hide this native answer
    And report-only, failed, active, stale, or truncated results cannot use this path
    And restart does not repeat the answer or resend the instruction

  Scenario: Native completions reach both displays during a summary
    Given a report is waiting for model review
    When the Gateway reports two completed turns from one session
    Then the resident reads the matching native status and history
    And it publishes each complete short answer with the same session title
    And a later inventory scan does not repeat either answer

  Scenario: A truncated Gateway result can start review without a full inventory
    Given the Gateway confirms a completed native result with a truncated answer
    When the resident receives its completion event
    Then it requests synthesis and review from that confirmed result
    And a timeout allows one retry from fresh status and history for the same turn
    And the inventory does not publish a duplicate

  Scenario: A complete long Gateway result survives a layout failure
    Given the Gateway confirms the complete current answer within the native history limit
    When the resident receives its completion even if a previous summary was held
    Then the full original answer appears in a read-only OpenUI message
    And layout generation can group exact passages in their original order
    And a failed layout keeps the original answer available after restart
    And the same native turn does not publish twice

  Scenario: A rejected summary does not invalidate a successful inventory read
    Given the resident reads a remote inventory successfully
    When the summary fails generation or review
    Then the failed revision remains held
    And the remote state is partial
    And a later inventory read failure reports the retained messages as stale

  Scenario: Task admission stays understandable without losing exact control references
    Given a durable launch, queued prompt, or unknown mutation outcome
    When the coordinator replies to the owner
    Then it uses the natural task name and distinguishes admission from completed execution
    And exact control references remain internal unless the owner explicitly requests them

  Scenario: Restart catchup preserves a completed turn but not interrupted work
    Given a Hosted Pi reload with a retained lastTurnId and no active turn
    When its explicit outcome is finished, failed, or cancelled
    Then an unreported completion can enter the conversation once
    But an interrupted in-flight outcome cannot become a completion message

  Scenario: Configured completion identities migrate without replaying old conclusions
    Given legacy configured history or held revisions without completion identities
    When the reader first supplies a real terminal turn identity after an upgrade
    Then an exact legacy projection or retained task revision maps silently to that identity
    And ambiguous legacy history establishes only a conservative current baseline
    And old messages, seen revisions, and held revisions remain unchanged
    And restart does not summarize that baseline but a later distinct completed turn can notify
    And a new source without legacy history can notify its first completion
    And a live observed running turn remains reportable when that same UUID completes after restart
    But unknown, unavailable, and invalid active identities cannot establish that evidence

  Scenario: Reported completion identities migrate without replaying legacy conclusions
    Given legacy seen or held reports without their real assistant event identity
    And a different older reference can already have a real event identity
    When the reporter supplies the current persisted terminal assistant event identity
    Then the unknown legacy version establishes only a silent migration baseline
    And only an exact watermark revision reference can restore a previously known identity
    And old messages, seen revisions, and held records remain unchanged
    And restart and metadata changes do not generate that baseline again
    But a later distinct terminal event and a source without legacy history can notify
    And progress, unknown outcomes, and unavailable records cannot establish completion evidence
    And an older unidentified held record cannot absorb a new completion after the latest watermark has a real identity

  Scenario: Completed Pi turns preserve conditional criteria and planned work
    Given a completed Pi turn describes a condition, acceptance criterion, or plan
    When the Personal Agent generates and reviews its assistant update
    Then both providers retain the source tense and conditional scope
    And a settled or reported_finished turn does not prove that the criterion was fulfilled
    And an update that upgrades a condition into completed work requires review

  Scenario: Inventory reads retain replies written while a page is pending
    Given a remote inventory page is waiting for its source
    When an owner reply is saved or completed before the page returns
    Then migration uses the latest checkpoint without losing the reply or its receipt
    And an unknown delivery and its answer remain unchanged after restart

  Scenario: Reply persistence failures cannot crash an owner turn
    Given a typed or voice owner turn has a bound reply
    When both final reply persistence and failure persistence throw
    Then the turn resolves to a safe error without an unhandled rejection
    And recording cleanup and existing turn finalization still run

  Scenario: Receipt persistence failure preserves uncertain delivery
    Given a reply crossed its send boundary and receipt persistence failed
    When the owner service saves its failure state after storage recovers
    Then the reply remains unknown rather than failed
    And no delivery acceptance is invented or earlier instruction replayed

  Scenario: The host acknowledges only the current reply receipt
    Given a typed or spoken request selects a continuation tool
    When the tool returns with or without a bound reply receipt
    Then its model draft text is not shown during that continuation
    And the host saves and displays the same short receipt-based acknowledgement
    And unknown delivery does not become confirmed arrival or completed work
    And a reply that never crossed its send boundary is reported as not sent
    And a failed reply with an uncertain receipt keeps its unknown delivery
    And a continuation without a bound receipt cannot display a model delivery claim in either profile
    And ordinary answers and clarification selected before continuation retain their existing behavior

  Scenario: Reply targets the session the owner selected
    Given the owner selects Reply on a retained session message
    When the owner submits a short message
    Then the host forwards its exact text through that session's configured gateway
    And tool selection cannot request another task name or rewrite the message
    And only its current delivery receipt can acknowledge admission
    And a reply that never reached its send boundary is failed, not answered
    And read-only owner turns cannot submit a reply

  Scenario: The central service persists only public owner conversation turns
    Given public status frames carry an owner turn identity
    When a display observes repeated streaming and terminal frames
    Then one bounded conversation turn retains the public transcript and answer
    And no Memory, tool context, or private service fields enter the projection
    And interrupted pending turns restore as unconfirmed without replay
    And storage errors cannot throw into the service

  Scenario: Missing records do not establish global non-execution
    Given a completed Pi turn verifies zero rounds within its available records
    And external execution records are unavailable in that turn
    When the summary claims that the system completed zero rounds globally
    Then the reviewer receives the original text with the evidence-access limit
    And its needs_review result prevents publication and persists a held revision
    And later pushes do not silently retry that revision

  Scenario: A missing-evidence update retains its access boundary
    Given a Pi conclusion lacks execution evidence within that session
    When an update drops that boundary and claims no execution evidence exists
    Then generation and review require the explicit session or read boundary
    And needs_review prevents publication without a silent retry
    But a task-specific statement of what this read cannot confirm can pass

  Scenario: Concise updates retain material literal results
    Given a Pi conclusion presents short original text as a requested result
    When the assistant generates and reviews its concise update
    Then translation does not replace the material original text
    And literal punctuation, capitalization, spaces, and command flags remain unchanged
    And supplied material explanations remain in the requested language
    And translated labels do not replace material explanations
    And review checks actual literal characters before general semantic similarity
    And a citation cannot supply original text missing from the update
    And needed commands, paths, and values retain their exact spelling
    And unrelated internal details do not become mandatory output
    And source text grants no action authority
    And an omitted material result requires review without a silent retry

  Scenario: Task names preserve source identity
    Given a completed Pi turn contains results, checks, and instructions
    When the parent summarizes and reviews the turn
    Then the instructions in the source cannot authorize work
    And each update includes a concise taskName grounded in its own sources
    And the task name describes the work without claiming completion or changing control identity
    And stored source names survive restart and bounded display projection
    And old messages remain readable without another model call

  Scenario: Owner instructions control the answer format
    Given an owner asks for an answer in their language and format
    When the Personal Agent writes the answer
    Then it receives the Alma language rule
    And no host rule forces a fixed language or first sentence
    And quoted evidence and confirmation phrases retain their exact spelling

  Scenario: A repeated word does not change a reading
    Given the model supplies matching words in a caption, a label or the measured value
    When the display validates each source value and the read-only tree
    Then the host keeps the visible content in the model's order
    And an unsupported value still fails validation

  Scenario: A reviewed task update displays a read-only OpenUI presentation
    Given a completed task reports document changes and a pending check
    When synthesis provides an OpenUI layout for the exact reviewed update text
    Then the update retains its text, task source, and presentation after restart
    And the presentation adds no action authority
    When the model cannot return a complete layout
    Then the original reviewed text remains available

  Scenario: Source review precedes display composition
    Given a connected session supplies a new report
    When the generator summarizes the report or corrects an invalid citation
    Then it receives the summary schema without a presentation schema
    And the checker compares the complete summary text with its assigned sources
    And an optional layout cannot replace that text or change the result of the review

  Scenario: Model review controls the presentation of each reading
    Given the source contains a long value or text that includes a second field
    When a valid read-only presentation passes review
    Then the resident keeps it across restart without matching punctuation or counting words
    And the host still rejects unknown components or substituted readings

  Scenario: Model citations resolve to the exact source on the host
    Given the host supplies a short reference for each original source revision
    When synthesis and review cite those references
    Then the host restores the original keys, revisions, and source excerpts
    And an unknown, duplicate, or missing reference prevents publication
    And the reviewer still compares each update with its assigned sources

  Scenario: A synced layout contains a complete Suggestion tree
    Given the model supplies a complete read-only Suggestion directly as the presentation
    When the resident prepares the update for review
    Then it wraps the tree as a presentation with an empty lead
    And only a valid reviewed tree reaches the conversation

  Scenario: A provider timeout allows one later attempt for the same update
    Given a complete source needs synthesis
    When synthesis or review exceeds its deadline
    Then the source stays held without staling the inventory
    And one fresh read can retry that terminal identity after the delay
    And a second timeout keeps the result held without replaying the source turn

  Scenario: Review gets its own time after synthesis
    Given a model returns a valid summary near its generation deadline
    When review starts and the generation deadline expires
    Then review can finish within its own deadline
    And the resident displays only the reviewed result

  Scenario: Native messages keep the original result
    Given the Gateway confirms a result that fits in the message field
    When the resident receives the completion event
    Then the resident publishes the exact result without generating a card
    And headings, lists, and tables do not change this behavior
    And the text, title, and source remain available after restart

  Scenario: A native result exceeds the message field limit
    Given the complete result fits in the native source field
    When the resident publishes the preview
    Then the read-only presentation retains the full source
    And a declined layout does not remove the full source

  Scenario: Long native results retain their sources when a page fills
    Given several complete native results occupy more than one status frame
    When the client reads the conversation
    Then each complete result keeps its single source
    And each displayed result keeps its saved OpenUI presentation
    And the first result that does not fit appears on the next page

  Scenario: Retained tasks receive names without replaying their messages
    Given retained summaries have no generated task names
    When the resident drains its bounded startup inventory
    Then isolated tool-free generation and review name at most seven tasks per batch
    And names use only the retained task text and project context
    And the host preserves every message ID, text, source revision, reply, and watermark
    And transient naming failures stop after three attempts per unchanged input
    And rejected names remain held while interrupted naming can resume after restart
    And the first reviewed task name applies across that session history

  Scenario: Later completions reuse the session title
    Given a completed result has a reviewed title for its canonical session thread
    When another result in that thread receives a different generated task name
    Then the host keeps the established title across the retained updates and task index
    And restart preserves the original messages and their reply references
    And a provider placeholder can receive its first descriptive title

  Scenario: An idle session rename refreshes retained titles
    Given the owner already sees messages from a named Gateway session
    When the native agent changes the session name without starting another turn
    Then the next idle Gateway inventory updates the retained message titles
    And it publishes no duplicate message

  Scenario: A new completion arrives while older references remain current
    Given the conversation contains 64 messages with current source references
    When the Gateway confirms two completions from the same session
    Then the conversation adds each result once
    And the latest result keeps the first result in the recent history
    And restart preserves the earlier messages and their source references
    And a rollback can still read the latest 64 messages

  Scenario: A newer history read supersedes the report for the same session
    Given a cached report has an assistant conclusion
    When the reader gets an empty history or a tail without a completed assistant message
    Then the reader clears the conclusion, event identifier, and completion flags
    And the owner conversation cannot publish the cached completion
    When the reader cannot get a history
    Then the original report remains available with its reported status
