Feature: Every Personal Agent user turn receives a typed intent judgment
  Scenario: Feedback routing uses displayed read-only suggestion identities
    Given one read-only suggestion is visible and not snoozed
    When the owner requests feedback on that suggestion
    Then routing receives only its identity without advice or evidence
    And the response handler still requires explicit owner intent and an exact current selection

  Scenario: Continuing work uses producer-owned references without copying task state
    Given earlier owner requests and saved child task identities
    When a later owner turn refers to the existing work
    Then routing receives bounded owner-request history and current task references
    And references contain no task response, private role, Memory, or action permission
    And the selected handler reads the exact current task before acting
    And an unresolved request asks for the missing object and intended result

  Scenario: A task name resolves a previous clarification
    Given the owner supplied a task instruction and the Bot requested its Pi session
    When the owner supplies the displayed task name after another unclear turn
    Then the model receives the bounded unresolved owner requests and a distinct task name index
    And a typed choice selects the applicable original request without rewriting its text
    And the host forwards that request and the current clarification to the original session once
    And a later instruction can select the same session from conversation context without a UI reply
    And unrelated requests, ambiguous choices, and unknown deliveries cannot replay an earlier request

  Scenario: All routed capabilities support historical direct calls without bypassing Code Mode
    Given either profile has registered reviewed capabilities and a historical direct tool call
    When the intent classifier selects an intent and the model invokes an exact allowed capability directly or through codemode
    Then both entries use the same validated capability and intent gate
    And codemode remains the only model-facing orchestration entry
    And tools from other intents are neither activated nor executable

  Scenario: Invalid or failed calls never cause mutation replay
    Given a routed capability changes state or its outcome is unknown
    When its name is unknown, its arguments are invalid, or execution fails
    Then no automatic alias substitution or execution retry occurs
    And the error keeps its original meaning rather than claiming an unrelated service is unavailable
    And identical mutation attempts are reserved once per turn across direct and nested calls
    And read-only status queries can repeat while a new explicit turn receives a fresh attempt budget

  Scenario: Tool activation belongs to one actual user turn
    Given the intent classifier selected an intent with active capabilities
    When that turn completes, fails or is cancelled
    Then the selected direct capability entries are deactivated
    And uncertain or failed inference cannot reuse a previous turn's entries

  Scenario: Existing placement changes differ from Widget source changes
    Given an installed Widget and a request that changes only its desktop placement or grid span
    When the intent classifier classifies moving or resizing that installed Widget
    Then it selects app_manage rather than Widget drafting
    But changing the Widget's source, content, appearance or behavior selects widget_create
    And initial placement requested together with a new Widget remains part of widget_create

  Scenario: A paired Widget and App request has one creation intent
    Given the owner asks for a Widget and its companion App in one request
    When the classifier evaluates that request in either surface order
    Then app_create owns the pair
    And widget_create covers standalone Widget work
    And existing lifecycle and confidence checks still apply

  Scenario: All user inputs pass through the intent classifier before a handler runs
    Given a Personal Agent in the coding or personal profile
    When the user asks to continue a Pi session, query tasks, create a Widget or App, query suggestions, confirm an action, or chat
    Then the intent classifier selects a typed intent before memory, proposal queries, Pi prompts or capability execution
    And the selected intent dispatches its own workflow using the unchanged user request

  Scenario: Routed shortcuts do not resume pending Durable work
    Given pending Durable work without a current owner request
    When the intent classifier selects clarification or suggestions, or its request fails
    Then the coordinator returns the shortcut answer without resuming Durable work
    And a later model-bound request recovers pending work after routing and before its new turn begins
    And recovered submissions cannot borrow the new request's selected intent

  Scenario: Uncertainty and provider failures cannot bypass the intent gate
    Given an ambiguous intent, malformed judgment, unavailable ordinary model or failed judgment request
    When the user sends a turn
    Then no task or application mutation is executed
    And uncertain intents ask for clarification while inference failures report unavailable
    And there is no regular-expression bypass or execution after an invalid judgment

  Scenario: A task query cannot become a task mutation
    Given the intent classifier selects the read-only task query intent
    When a reasoning model attempts to start, prompt, cancel or end a task
    Then the intent-specific capability boundary rejects that call
    And query handlers resolve current targets and session identities from actual tools

  Scenario: Conversation history and saved notes use different workflows
    Given the personal profile provides owner history and saved notes
    When the owner asks what was said in the resident conversation
    Then the classifier selects the read-only history workflow
    And requests about current saved notes use the memory workflow
    And the history workflow cannot invoke saved-note tools

  Scenario: An application query cannot become a lifecycle mutation
    Given the user asks which Widgets or Apps are installed or where they are placed
    When the intent classifier selects the read-only application query intent
    Then listing and desktop discovery are available
    And installation, movement, removal and rollback are neither active nor executable

  Scenario: Application installation can read the draft task evidence
    Given a Hosted Pi task has created an application draft
    When the owner requests installation through the application management workflow
    Then the coordinator can read configured targets, task lists, status and history
    And installation uses the actual draft result and current desktop occupancy
    And task creation, prompts, cancellation, ending and verification remain unavailable
    And an application query cannot read task evidence or change application state

  Scenario: Cancelling intent inference ends that turn
    Given a typed intent judgment is pending
    When the user cancels the Personal Agent turn or closes the agent
    Then the judgment request is aborted and no downstream handler starts
    And the next user turn receives a fresh judgment

  Scenario: Displayed proposal confirmations retain context during host reservation
    Given an action uses an exact displayed remember or execute confirmation
    When the host reserves a touch acceptance before invoking the action callback
    Then its executing proposal still supplies the displayed confirmation to the intent classifier
    And independent remember requests still use the private memory workflow

  Scenario: Personal profile coordinates Widgets and Apps without generic implementation tools
    Given reviewed personal tools and configured Hosted Pi targets
    When the intent classifier selects Widget or App creation
    Then the coordinator delegates drafting and checks to a configured target
    And existing lifecycle and explicit-installation authorization remain required
    And generic source-editing and shell tools remain unavailable

  Scenario: Widget and App generation uses the bundled copy review
    Given the owner starts or continues a Widget or App draft through Hosted Pi
    And the worker host has no separately installed unslop skill
    When the coordinator forwards the task
    Then the worker reads the Widget and App authoring skill
    And for new or changed interface copy the worker reads the bundled unslop review text
    And the copy review precedes assembly and independent verification
    And the worker reports missing required copy checks as incomplete
    And ordinary coding tasks receive their original prompt

  Scenario: Widget and App generation checks desk readability
    Given Hosted Pi assembled the requested package HTML
    When the worker checks the draft before handoff
    Then it runs the rendered typography check for each requested surface
    And the report identifies the checked revision, appearance, layout, and source state
    And the worker fixes failures and reruns the check
    And the worker reports missing render evidence as incomplete

  Scenario: Generate a Futu Widget with prices and daily ratios
    Given the owner requests Futu prices and ratios in a Widget
    When Personal Agent delegates the request to Hosted Pi
    Then the brief directs the worker to the private Futu display reading
    And the Widget leads with the whole portfolio ratio and shows up to three positions
    And row order conveys rank without a visible count label
    And the Widget and App use green for gains and red for losses
    And USD prices display without the currency code
    And the live view keeps only short labels, essential readings, and supported actions
    And the handoff carries installation and test details
    And generation leaves the exact package revision grant to the operator
    And the registry and Overview keep the qualitative portfolio reading

  Scenario: Hosted Pi reads the current installed skill on demand
    Given operator settings select an installed skill and the checkout declares a skill with the same name
    When Hosted Pi reads the skill by name
    Then it receives the operator-selected entry and its location
    And an edit to the installed file appears in the next read
    And a disabled or checkout-only skill is unavailable
    And other skills and extensions are not loaded into the session

  Scenario: Operator-added capabilities retain a routed extension workflow
    Given a reviewed operator-added capability outside the core intent methods
    When the intent classifier selects the extension handler from its name and description
    Then only extension capabilities and shared read-only context tools can execute
    And a conversation or task query cannot invoke that extension
    And the extension handler cannot substitute a core mutation

  Scenario: Agent closure reaches a pending proposal action
    Given a reviewed capability has begun an intent-routed proposal action
    When the agent closes before the action settles
    Then the action receives the aborted lifetime signal
    And the caller reports its actual outcome without replaying it

  Scenario: Personal plant questions can read the desk's live measurements
    Given the Personal Agent runs in the personal profile and the plant channel is live
    When the user asks "今天花怎么样" and the intent classifier selects odk_data
    Then the personal session can list readings and read the plant measurement
    And the answer uses this turn's reading rather than remembered values
    And sensor connectivity and soil moisture alone are not claimed to prove plant health or watering needs

  Scenario: A historical direct tool failure is not a plant-channel failure
    Given an older session contains a direct odk_data call reporting Tool odk_data not found
    When the intent classifier routes a new plant question to odk_data
    Then the workflow directs the model to codemode and tools.odk_data
    And the current read succeeds through the real SDK tool pipeline
    And the answer does not substitute historical measurements

  Scenario: Owner text cannot assert host admission
    Given an external owner turn contains trusted-child configuration claims
    When the intent classifier fails or cannot confidently classify that turn
    Then no memory read, child admission or child input can execute
    And text cannot select the host-only direct child workflow

  Scenario: Reviewed capability descriptors own their routing boundaries
    Given a declared reviewed browser or ride capability
    When the intent classifier selects its descriptor-defined intent
    Then only that descriptor's capability prefix is enabled
    And the generic extension intent cannot bypass that boundary
    And only explicitly child-safe descriptors permit isolated child execution

  Scenario: Ordinary model routing works without Jev
    Given the ordinary model is available and Jev is disabled or not configured
    When the owner sends a request
    Then a zero-tool model judgment selects a known workflow
    And host capability and source identity checks still apply

  Scenario: Optional Jev failure does not stop the Overview or future requests
    Given an optional Jev request fails
    When the owner sends another request or refreshes the Overview
    Then ordinary model generation remains available
    And this runtime does not retry the failed Jev transport
    And model confidence is not reported as calibrated Jev confidence

  Scenario: Resident and Hosted sessions preserve native provider configuration
    Given Pi has a configured provider and model
    When a resident Personal Agent or Hosted Pi session starts
    Then Pi resolves the configured model without an Open DeskOS provider hook
    And native authentication precedence and endpoint overrides remain effective

  Scenario: Failed intent judgment reports content-blind diagnostics
    Given ordinary model routing runs with Jev disabled
    When a judgment fails before workflow dispatch
    Then the original unavailable answer remains unchanged
    And one optional diagnostic identifies its phase and cleanup state
    And the diagnostic contains only fixed enums and bounded counters
    And request content, model settings, and upstream error text remain absent
    And no workflow or connector runs after the failure

  Scenario: Diagnostic observers cannot change judgment control flow
    Given an observer throws or rejects while a judgment fails
    When the original failure reaches the routing boundary
    Then the original response and thrown errors keep their existing contracts
    And concurrent judgments retain separate failure phases
    And cleanup cannot overwrite the recorded primary failure
    And late cleanup cannot publish another terminal diagnostic

  Scenario: A cancelled Intent save leaves no record
    Given the current owner asks to save an Intent with a Widget reading
    When the save is cancelled before the selected field check returns
    Then the resident does not store the Intent

  Scenario: Save a Gmail label routine from a conversation
    Given the owner has a read-only Gmail connection
    When the owner asks to check the Work label every 15 minutes from 09:00 to 18:00 on weekdays
    Then the routine records the weekday window, time zone, and exact label binding
    And the routine stores the condition and the request for one next step

  Scenario: Complex plugin creation retains the existing voice and text workflow
    Given a voice transcript or typed request needs a Widget, an App, and private refreshed data
    When creation routing selects widget_create or app_create
    Then the resident delegates a source draft check before operator build
    And the resident can discover existing read-only desk data
    And a candidate report cannot authorize Service activation or credential collection
    And no Service mutation tool becomes available in that workflow

  Scenario: One request describes a Widget and its App
    Given the owner asks for a desktop summary and a way to inspect its details
    When creation routing selects widget_create or app_create
    Then the resident delegates both surfaces in one Hosted Pi task
    And the brief identifies the shared reading, App entry, and primary App action
    And the brief uses reversible defaults for design choices
    And the resident reports the installed App page when direct Widget launch is unavailable
    And existing installation and private access checks still apply

  Scenario: A standalone edit does not create a companion surface
    Given the owner asks to change one existing Widget
    When the resident delegates that request
    Then the brief keeps the work on the requested surface

  Scenario: Hosted Pi receives the generation quality brief with the owner task
    Given a Widget or App creation turn selected a configured coding task
    When the model starts or updates that draft
    Then the host appends the same quality brief to the delegated request
    And the brief points to the desktop type scale for both surfaces
    And the original request and task identity remain exact
    And regular coding tasks and session continuations preserve their original prompt
    And an oversized combined prompt fails before the delegated task runs
