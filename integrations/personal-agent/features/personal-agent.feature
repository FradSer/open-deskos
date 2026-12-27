Feature: Personal Agent memory in a private Markdown file and Mem0 OSS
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

  Scenario: Explicit notes use Mem0 OSS
    Given the operator configured the private Mem0 worker
    When an owner saves, updates, or forgets a note
    Then the worker uses native Mem0 operations in that owner's note scope
    And common credential patterns are rejected before they reach the worker
    And saved text remains untrusted data

  Scenario: Existing notes migrate once
    Given a private legacy note file and an empty Mem0 note scope
    When the first memory operation runs
    Then it imports the original names and text into Mem0
    And the legacy file remains available for recovery
    When the owner forgets an imported note and restarts
    Then the import does not recreate the forgotten note

  Scenario: Memory failure does not fall back to legacy storage
    Given the Mem0 worker cannot respond
    When the owner requests a memory operation
    Then the operation reports that memory is unavailable
    And ordinary conversations can still run

  Scenario: Reviewed skills do not grant arbitrary filesystem access
    Given a whitelist of reviewed skills
    When skill_read is called
    Then only a listed skill index can be read
    And no model-selected filesystem path is accepted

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

  Scenario: Owner Markdown and Mem0 notes supply current context
    Given the owner keeps a private MEMORY.md in the resident state directory
    And Mem0 stores a named note for that owner
    When the owner sends an ordinary request or asks to view current memory
    Then the model receives the current Markdown and applicable Mem0 notes as separate reference data
    And only the current request grants permission for a tool action
    And the resident keeps the Markdown snapshot outside the persisted input
    And background history extraction receives only the owner text for a conversation that used the snapshot
    When the owner edits the file
    Then the next eligible turn receives the edited version
    And the owner still writes and forgets named notes through Mem0
    And replies apply relevant preferences without explaining their private source unless the owner asks about it

  Scenario: Private memory stays out of stored model reasoning
    Given a turn uses private memory
    When the model reasons about the private reference and returns a reply
    Then the resident does not store the reasoning in partial or final messages
    And the visible reply and tool calls remain available

  Scenario: Named notes remain available when semantic search fails
    Given the owner has a pinned note and a local Markdown preference
    When Mem0 can read the named note but semantic search fails
    Then the current request can use both the named note and the Markdown preference

  Scenario: An English note name starts after a space
    Given a message starts with a word that begins with "remember"
    When that word is followed by a colon and note text
    Then the message does not grant a memory write

  Scenario: The two memory sources can fail independently
    Given the owner Markdown is unavailable or larger than 4096 bytes
    When the owner sends an ordinary request
    Then the request can still use applicable Mem0 notes
    Given a valid owner file and a disabled Mem0 worker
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

  Scenario: Mem0 extracts and recalls completed conversations
    Given an eligible completed owner exchange in the resident conversation
    When the background import reads the durable conversation
    Then the Mem0 worker extracts facts from the original user and assistant text
    And it records the observation date and source identity
    When the owner asks about a past exchange
    Then the model gets bounded dated Mem0 facts from the current conversation scope
    And the model checks each requested event and qualifier before using a fact
    And a history search cannot read or change saved notes
    And past event evidence comes from the current Mem0 history scope

  Scenario: A completed event and an assistant suggestion mention the same subject
    Given Mem0 attributes dated facts to the user and to the assistant
    When the resident or evaluator reads the preview or searches again
    Then each fact keeps its supported attribution within the evidence budget
    And an unknown attribution supplies no extra text or authority
    And the reader checks each source before it counts completed events
    And an assistant suggestion alone cannot establish that the owner acted

  Scenario: The resident shows the most relevant memories first
    Given Mem0 ranks an older and a newer event by relevance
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
    Given a valid current-turn remember command waiting for Mem0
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

  Scenario: History indexing retries after a temporary failure
    Given a completed exchange fails its first history write
    When the retry delay expires without a new conversation turn
    Then Personal Agent retries the history write
    And shutdown cancels any pending retry

  Scenario: A search failure does not suppress a pinned note
    Given a pinned note is available by name
    When the automatic semantic search fails
    Then Personal Agent includes the pinned note in the context

  Scenario: Repeated history failures increase the retry delay
    Given history indexing fails repeatedly for a source
    When Personal Agent schedules another attempt
    Then the delay increases up to a fixed maximum
    And a new turn cannot bypass the delay for that source
