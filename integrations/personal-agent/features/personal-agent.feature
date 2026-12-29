Feature: Personal Agent memory in a private Markdown file and SAG2

  Scenario: A temporary notebook releases all file handles on Windows
    Given two connections share one private SAG2 database
    When the test session ends
    Then both connections close before the host removes the state directory

  Scenario: An earlier note command cannot override a later owner change
    Given two connections to the owner notebook
    When one connection changes a name after the other connection reads it
    Then the earlier command cannot replace or delete the new revision
    And it cannot restore a deleted note

  Scenario: The first read respects previous import receipts
    Given the owner already imported a private file and then removed a note
    When SAG2 first opens the notebook
    Then the old file does not restore that note

  Scenario: Existing coding setup remains unchanged
    Given ODK_PERSONAL_AGENT_CONFIG is absent
    When configuration is loaded
    Then the coding profile has no personal skills or memory

  Scenario: Only operator-reviewed local skill files are admitted
    Given a personal JSON configuration with absolute reviewed skill file paths
    When configuration is loaded
    Then only bounded regular local Markdown files are allowed
    And unknown fields, relative paths, links and malformed JSON fail without exposing contents

  Scenario: Remember and forget are current-turn user decisions
    Given private note memory and no current remember command
    When a model asks to update memory
    Then the mutation is rejected
    When the user says "记住 language: zh-CN"
    Then exactly that named note can be saved once
    And a later turn cannot reuse that permission
    When the user says "忘记 language"
    Then that named note can be removed

  Scenario: Saving a note preserves its exact text
    Given a named note contains an emoji
    When its replacement contains an unpaired surrogate
    Then the write fails before it changes the note or its revision
    And the original note remains available after restart
    When a private note file contains an unpaired surrogate or invalid UTF-8 bytes
    Then the import fails without saving a partial set or a receipt
    And the resident can import the corrected file with a literal Unicode replacement character

  Scenario: SAG2 searches current owner records locally
    Given the owner has named notes and the assistant has verified lessons
    When the owner searches with English terms or overlapping Chinese words
    Then the resident ranks only the current authorized records with SQLite FTS5
    And the resident requires no external memory service or model credentials
    And another owner, a child identity and recommendation feedback stay outside the results
    And the host rejects common credential patterns before storage

  Scenario: Updates and removals invalidate stale evidence
    Given two readers share an owner store
    When one reader edits a note or removes its last source
    Then the other reader cannot retrieve the old revision after the change or a restart
    And a stale maintenance request cannot overwrite a newer revision
    And a search in progress omits a withdrawn row before it returns

  Scenario: An owner withdraws evidence while the model uses a tool
    Given a request includes a private note, a Markdown preference or a verified lesson
    When the owner removes it before the next model call
    Then the agent cannot project the withdrawn content again
    And a new note must wait for the next request

  Scenario: A verified lesson changes during a completion check
    Given a tool used the original procedure
    When the owner withdraws the lesson before the verifier starts or retries
    Then the verifier cannot receive the retired procedure again
    And the agent cannot report successful verification

  Scenario: A full notebook still supports edits, search and removal
    Given the notebook has more than 513 entries within the 16 KiB limit
    When the owner adds and forgets another named note
    Then every read and search agrees with the committed state

  Scenario: Only relevant changes invalidate a note-dependent recommendation
    Given a recommendation uses the current revision of one named note
    When a second resident removes and then recreates the note with the same text
    Then the prior recommendation stays invalid
    And edits to other notes do not invalidate the current revision

  Scenario: Public memory evaluation uses original evidence
    Given a public LongMemEval session with multiple turns
    When the benchmark asks a question
    Then SAG2 retrieves dated original passages with source identities and speakers
    And it does not generate facts or write into the resident store

  Scenario: A session hit can miss the required statement
    Given one reference session contains a labeled message and an unrelated message
    When the preview contains only the unrelated message or a quotation from another speaker
    Then the report counts the session hit separately from the labeled statement
    And missing labels cannot count as recalled statements

  Scenario: The benchmark keeps the answer deadline and reference separate from retrieval
    Given the operator sets a bounded time limit for a public answer
    When Pi generates a reply
    Then the reader uses that limit and records the duration
    And only exact text or the exact decimal spelling of a reference integer counts as an exact match
    And a reply with extra text still requires review

  Scenario: The benchmark uses the selected Pi model for answers
    Given a configured thinking level for the selected answer model
    When the benchmark asks the history question
    Then the private Durable session uses that model and its supported thinking level
    And saved text remains untrusted data

  Scenario: Unsafe database paths fail closed
    Given a memory database or sidecar links to another file or a storage path grants public access
    When the resident first uses the store
    Then the operation fails before opening SQLite
    And the linked file and the original permissions stay unchanged

  Scenario: Existing notes migrate once
    Given a private legacy note file and an empty SAG2 note scope
    When the first memory operation runs
    Then it imports the original names and text into SAG2
    And the legacy file remains available for recovery
    When the owner forgets an imported note and restarts
    Then the import does not recreate the forgotten note

  Scenario: Memory failure does not fall back to legacy storage
    Given the private note store is unavailable
    When the owner requests a memory operation
    Then the operation reports that memory is unavailable
    And ordinary conversations can still run

  Scenario: Reviewed skills do not grant arbitrary filesystem access
    Given a whitelist of reviewed skills
    When skill_read is called
    Then only a listed skill index can be read
    And no model-selected filesystem path is accepted

  Scenario: Reviewed Skill instructions do not replace a capability receipt
    Given the host supplies a reviewed Skill and a capability with a receipt
    When the agent reads the Skill and calls that capability in one turn
    Then the owner receives the current capability receipt and its presentation
    And calling a second data source still prevents a single-source receipt

  Scenario: Current notes supply bounded relevant context
    Given private notes include unrelated subjects and a corrected named note
    When an owner asks about that note with different word order
    Then the current exact note is retrieved with its content revision
    And automatic note context is limited to 4096 UTF-8 bytes
    And explicit full reads remain available
    And forgotten notes are absent from later memory reads and context

  Scenario: Automatic note context exists only in the active model request
    Given a saved note and a durable Personal Agent conversation
    When the resident sends the current note to the model
    Then the note snapshot is absent from the persisted conversation input
    When the owner forgets the note and restarts the resident
    Then a request for current saved notes sees only current note state
    And an earlier injected snapshot cannot supply a forgotten value

  Scenario: Owner Markdown and SAG2 notes supply current context
    Given the owner keeps a private MEMORY.md in the resident state directory
    And SAG2 stores a named note for that owner
    When the owner sends an ordinary request or asks to view current memory
    Then the model receives the current Markdown and applicable SAG2 notes as separate reference data
    And only the current request grants permission for a tool action
    And the resident keeps the Markdown snapshot outside the persisted input
    And history recall includes only the owner text for a conversation that used the snapshot
    When the owner edits the file
    Then the next eligible turn receives the edited version
    And the owner still writes and forgets named notes through SAG2
    And replies apply relevant preferences without explaining their private source unless the owner asks about it

  Scenario: Private memory stays out of stored model reasoning
    Given a turn uses private memory
    When the model reasons about the private reference and returns a reply
    Then the resident does not store the reasoning in partial or final messages
    And the visible reply and tool calls remain available

  Scenario: Named notes remain available when ranked search fails
    Given the owner has a pinned note and a local Markdown preference
    When SAG2 can read the named note but ranked search fails
    Then the current request can use both the named note and the Markdown preference

  Scenario: An English note name starts after a space
    Given a message starts with a word that begins with "remember"
    When that word is followed by a colon and note text
    Then the message does not grant a memory write

  Scenario: The two memory sources can fail independently
    Given the owner Markdown is unavailable or larger than 4096 bytes
    When the owner sends an ordinary request
    Then the request can still use applicable SAG2 notes
    Given a valid owner file and an unavailable note store
    When the owner sends an ordinary request
    Then the request still receives the Markdown

  Scenario: A simple reply needs no OpenUI generation
    Given the completed reply is the single phrase "验证场"
    When the Personal Agent publishes the reply
    Then it displays the original phrase once without a presentation model call
    And a failed or unnecessary projection preserves the original reply

  Scenario: Only a completed tool supplies a conversation widget
    Given an owner request can use a read-only presentation
    When the model does not call widgetRenderer
    Then the original reply remains available as ordinary text
    And the host does not infer a presentation from the wording

  Scenario: A completed reply keeps its OpenUI presentation in public history
    Given a public owner turn has a completed text reply and a validated OpenUI presentation
    When the resident saves and reopens its conversation history
    Then the presentation belongs to the same turn as the original text
    And an older text-only turn remains readable
    And an invalid or oversized presentation does not remove a text reply

  Scenario: Reviewed remote updates can use a read-only OpenUI presentation
    Given connected Pi reports have reviewed task updates with source bindings and citations
    When the resident prepares the updates for its conversation
    Then each update uses ordinary text or a validated read-only OpenUI presentation
    And the original update text, source bindings, task names, and citations remain unchanged

  Scenario: Normal replies can compare supported alternatives with shared primitives
    Given a completed reply contains alternatives and material qualifications
    When the model composes its presentation
    Then it can use text, readings, or read-only option lists without a fixed layout
    And material qualifications survive even when they exceed a short copy target
    And options grant no action authority
    And visible numbers and code identifiers remain bound to the original reply
    And display labels can describe exact source values without copying source wording
    And repeated words do not trigger a correction

  Scenario: SAG2 recalls completed conversations from Durable
    Given an eligible completed owner exchange in the current conversation
    When the owner asks about a past exchange
    Then the model gets bounded original passages with their speaker, date and source identity
    And the model checks each requested event and qualifier before using a passage
    And the search excludes unrelated conversations and evidence before a reset

  Scenario: A completed event and an assistant suggestion mention the same subject
    Given Durable attributes dated statements to the user and to the assistant
    When the resident or evaluator reads the preview or searches again
    Then each fact keeps its supported attribution within the evidence budget
    And an unknown attribution supplies no extra text or authority
    And the reader checks each source before it counts completed events
    And an assistant suggestion alone cannot establish that the owner acted

  Scenario: The resident shows the most relevant memories first
    Given SAG2 ranks an older and a newer event by relevance
    When the resident builds the preview
    Then the explicit history request can include up to sixteen ranked facts with their observation dates
    And the reader knows the preview can omit relevant facts
    When the reader requests more results for an event
    Then the history tool defaults to five results within the count and byte limits

  Scenario: Private data and reset boundaries limit history memory
    Given retained exchanges include a history question, tool output, or a memory command
    When the resident imports eligible exchanges
    Then those turns do not enter the history scope
    And a reply that used private context is excluded from the imported exchange
    And a reset selects a new history scope
    And old history cannot enter a response after reset

  Scenario: Unnamed saves preserve unrelated notes
    Given the owner has saved an unnamed note
    When the owner saves another unnamed note with different content
    Then both notes have distinct names and retain their exact values
    And naming an existing note still replaces that note

  Scenario: An unrelated request does not receive the complete note map
    Given the operator selected the names of notes to keep in context
    When a request does not match any saved note
    Then the model receives only the selected standing notes that fit the context budget
    And an unrelated unselected note is absent from the request
    And the current notes tool can still read the complete map

  Scenario: Private notes cannot become automatic procedural experience
    Given an owner turn reads or receives private note context
    When completion checks pass for another tool in that turn
    Then private content is absent from separate completion and learning inference
    And learning can use independently verified host check facts
    And note tools mark their results as private data

  Scenario: A superseded turn cannot write a note
    Given a valid current-turn remember command waiting for SAG2
    When the owner starts a different turn before dispatch
    Then the earlier command cannot write a note

  Scenario: Startup verifies Jev through one public typed request
    Given a new resident service and a private Jev credential
    When the service starts before clients connect
    Then its status contains Jev checking until one fixed public Noul request completes
    And only a valid typed response marks authentication verified, regardless of its probability
    And missing credentials, rejected access and unavailable transport have separate safe statuses
    And reconnects and later conversation frames retain the result without another request
    And stopping the service aborts the check and prevents a late verified result

  Scenario: Native Pi configuration owns models and credentials
    Given Pi has saved credentials, model overrides, and default model settings
    When Personal Agent starts or changes its model
    Then it uses Pi ModelRuntime and SettingsManager without provider-specific overrides
    And Jev resolves its classifier credentials through the same Pi authentication chain

  Scenario: Configure Pi from the composer
    Given Personal Agent has no authenticated model
    When the owner opens /login from the composer command menu
    Then Pi supplies provider choices and authentication prompts
    And secrets are excluded from messages and status broadcasts
    When the owner selects /model or /thinking
    Then native Pi choices apply to the resident and persist as Pi defaults
    And configuration changes are refused while a request is active

  Scenario: Rename staging requires the previous service to be stopped
    Given a previous Personal Agent unit is active or enabled
    When the CM5 installer stages Personal Agent
    Then staging fails before system packages or service definitions change
    And the operator must stop and disable the previous unit before activation

  Scenario: Native Pi executes Jev classification without a chat model
    Given native Pi has a TypeSafe classifier and stored credentials
    When a scheduled judgment requests typed questions
    Then Personal Agent calls ModelRuntime.classify with bool or choice questions
    And only a successful stopReason can supply judgment answers
    And classifier models never enter the chat model selector

  Scenario: Explicit login restores an unavailable Jev classifier
    Given an ordinary model is ready and Jev authentication failed at startup
    When the owner completes Pi login and its public Jev check succeeds
    Then Jev judgments resume without restarting the service
    And unrelated transient failures do not cause automatic retries

  Scenario: Retired configuration cannot silently select the wrong profile
    Given a copied service configuration still contains the previous Agent variable prefix
    When the service validates its environment or CM5 stages the release
    Then validation fails before runtime creation or service writes
    And the operator receives migration guidance without configuration values

  Scenario: A large note leaves room for smaller notes
    Given a large note precedes a smaller relevant note in the search results
    When Personal Agent prepares the saved note context
    Then the context includes the smaller note and lists the omitted note by name

  Scenario: A search failure does not suppress a pinned note
    Given a pinned note is available by name
    When the automatic ranked search fails
    Then Personal Agent includes the pinned note in the context

  Scenario: A previous note command stays out of later model input
    Given the owner saves a note in English or Chinese and then forgets it
    When the owner starts an ordinary request after a restart
    Then the current model request and later summaries exclude the earlier note command and its private tool exchange
    And the original owner input stays unchanged in the journal
    And the displayed acknowledgements and unrelated tool exchanges remain available

  Scenario: History distinguishes a note command from a question
    Given an ordinary question starts with the same word as a note command
    When Personal Agent reads prior messages for tool selection or history search
    Then the question and its reply remain available
    And an exact note command and its reply stay out of the retrieved history
    And a quoted command inside an ordinary message remains part of that message

  Scenario: A history search cannot expand the current request
    Given a request starts with a set of authorized conversation sources
    When the journal adds or edits a source before a follow-up search
    Then the search can use only unchanged sources available at the start of the request
    And changing a source already shown to the model cancels the request
    And a new request can read the latest authorized sources

  Scenario: History reads a bounded window of the journal
    Given a long journal contains both conversation entries and unrelated events
    When Personal Agent reads history or checks a previous result
    Then it scans at most 32 pages of 64 entries from the newest end
    And a reset stops the scan and invalidates results from the previous conversation

  Scenario: Frequent suggestions cannot displace a matching owner statement
    Given the owner reported one visit and the assistant repeatedly suggested the same place
    When the owner requests a preview or a follow-up search for the place
    Then the matching owner statement precedes the suggestions within the result limit
    And a direct search for a suggestion can still return the assistant's words

  Scenario: A rejected note operation leaves the current notebook unchanged
    Given a personal resident stores the owner's notes in SAG2
    When a suggestion lacks current confirmation or the model lacks a grant for the write
    Then the resident leaves the complete SAG2 notebook unchanged
    And a confirmed suggestion writes only the authorized note
