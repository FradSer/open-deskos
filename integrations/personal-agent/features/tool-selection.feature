Feature: Alma selects tools from the installed catalog for one owner turn
  Scenario: A child finds the procedure for its assignment
    Given a child can read Skills and learned experience
    When a source omits its method
    Then the child sees how to read the applicable Skill and full procedure for this assignment
    And unavailable tools and unrelated assignments supply no instructions

  Scenario: Read recent messages within the analysis deadline
    Given a conversation that does not return recent messages
    When the analysis deadline expires or the owner stops the turn
    Then the host cancels the read and releases the wait
    And a late read cannot start another model request
    And only a current turn can receive the read-only defaults after a timeout

  Scenario: Combine independent tools without a workflow label
    Given a resident with installed desk and task tools
    When the owner sends text or a voice transcript
    Then a private Pi Durable task asks the active model for tool names
    And the assistant can use selected tools from different capabilities
    And private analysis and credentials stay out of the conversation

  Scenario: Distinguish abstention from failure
    Given a successful tool analysis with an empty list
    When the assistant starts
    Then no fallback capability is added
    And an unavailable analysis can admit only the installed read-only defaults

  Scenario: Bind tool execution to the current turn
    Given a selection that includes duplicates, unknown names and mixed case
    When the host admits the installed names
    Then only exact catalog entries can execute directly or through Code Mode
    And a cancelled or expired analysis cannot change the next selection
    And repeated mutation attempts share the original reservation

  Scenario: Preserve the owner's input
    Given a previous incomplete request and a new request
    When the assistant starts a task
    Then the host passes the selected arguments without a product brief
    And previous requests cannot supply current authorization

  Scenario: Supply bounded context for follow-ups
    Given current tasks and displayed suggestions
    When the owner refers to earlier work
    Then analysis receives public references and both ends of long input
    And the host validates every reference again before execution

  Scenario: Enforce owner controls independently of tool selection
    Given the model selects an installed management tool
    When the tool requires an owner confirmation or a live binding
    Then the tool checks the current owner request and current resource
    And the selection cannot supply that confirmation

  Scenario: A confirmed proposal uses its host binding
    Given the host reserves a displayed action for the current owner
    When it dispatches the confirmed arguments
    Then no model classifies the button or changes its destination
    And a stale reservation cannot execute

  Scenario: A reviewed capability returns its own evidence
    Given an assistant can use a reviewed capability
    When the assistant asks for clarification without a tool call
    Then the host does not inject a second task or simulate a tool receipt
    And a completed tool can still publish its verified receipt

  Scenario: Private recommendations can abstain
    Given an isolated generation receives permitted sources
    When the model selects no entries or returns an empty order
    Then the host does not add sources or substitute an answer

  Scenario: Each Jev judgment uses one private Pi Durable task
    Given Pi can authenticate a typed Jev classifier
    When the host submits one batch of questions or a startup check
    Then Pi Durable runs one classifier task in a new memory store
    And the task makes one native classification request without a generation or retry
    And the request keeps the host identity, input masking and provider settings
    And no task record contains owner input, credentials or provider diagnostics
    And the host closes the store after the task

  Scenario: Jev classification stops on cancellation or timeout
    Given Pi Durable is waiting for a Jev response
    When the caller cancels the request or the deadline expires
    Then the classifier stops and the host closes the store
    And the transport releases a pending response stream
    And no late answer or retry can reach the caller
    And cancellation does not start ordinary model generation
    And cancellation during resource cleanup discards an earlier result
    And a standalone request reports its timeout even when no other handle keeps Node running

  Scenario: Jev uses the current model runtime for each request
    Given the host can replace its shared model runtime between two judgments
    When the second judgment starts
    Then the classifier uses the current runtime and leaves both host runtimes open
    And a client that creates its own runtime releases it after success or failure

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

  Scenario: Saved Intent conditions use an explicit answer
    Given a submitted condition and the permitted evidence
    When the model returns satisfied, unsatisfied, or unknown
    Then the host preserves that decision without a probability cutoff
    And an ordinary model response never acquires invented probabilities
    And an unclear or unsupported change cannot modify a saved Intent

  Scenario: A cancelled Intent save leaves no record
    Given the current owner asks to save an Intent with a Widget reading
    When the save is cancelled before the selected field check returns
    Then the resident does not store the Intent

  Scenario: Save a Gmail label routine from a conversation
    Given the owner has a read-only Gmail connection
    When the owner asks to check the Work label every 15 minutes from 09:00 to 18:00 on weekdays
    Then the routine records the weekday window, time zone, and exact label binding
    And the routine stores the condition and the request for one next step

  Scenario: Withdraw permission while a proposal checks evidence
    Given a spoken confirmation is waiting for a source
    When the owner cancels before dispatch
    Then no operation runs and the pending proposal keeps its state
    And subsequent authorization still requires a new owner turn

  Scenario: A proposal and an ordinary tool refer to the same mutation
    Given a turn selects both the proposal response and its underlying tool
    When the owner confirms the displayed proposal
    Then a second direct call with the same arguments cannot repeat the mutation
    And a touch confirmation cannot grant any model permission

  Scenario: Implicit and explicit Pi launches share one reservation
    Given a coding task uses the default Pi agent
    When the same turn requests the same launch again with agent set to pi
    Then the gateway receives at most one launch even if its outcome is unknown
    And a distinct agent or a new owner turn has its own reservation

  Scenario: A read-only owner control restricts the catalog before analysis
    Given the host marks a button request as read-only
    When the model requests both a mutation and a reading
    Then the selector and the model can see only the reading
    And an ordinary subsequent turn receives its own catalog

  Scenario: Tool analysis follows the current Pi thinking level
    Given the current model supports reasoning
    When the owner changes the thinking level between turns
    Then the next tool analysis and the assistant use the new level
    And neither request sends a reasoning level if the owner selects off

  Scenario: Suppressed proposals cannot supply tool selection context
    Given a previously visible suggestion has lost access to its source or is snoozed
    When a new turn analyzes the displayed suggestions
    Then the selection omits its confirmation and feedback identifier
    And the Watch supplies only one current snapshot

  Scenario: A cancelled judgment never forces a provider or starts a second call
    Given the optional provider is available for an owner condition
    When the owner cancels the first request
    Then the resident starts no fallback for that request
    And the next request can still use the configured provider

  Scenario: Use the previous public exchange for Alma analysis
    Given the last owner message and the assistant reply are public
    When the resident restarts and the owner answers a question
    Then the analysis receives at most 500 characters from each of the last two messages
    And it cannot reuse an older exchange, saved notes, previous tool output or a private reply

  Scenario: Keep the display tool and the task result reader available
    Given the interactive resident selects a task launcher
    When Pi builds the Code Mode catalog
    Then it includes the installed read-only task result tool and the chat renderer
    And the next ordinary chat keeps the renderer without the task tools
    And an isolated history request receives no display or task tool


  Scenario: An Intent can discover its observation source
    Given the analysis selects only intent_save
    When the current catalog includes the read-only odk_data tool
    Then the model can list and read exact source IDs and field names
    And a rejected source points to discovery without revealing data or saving a rule
    And discovery cannot grant access to a missing or writable tool

  Scenario: An interval has one clock
    Given an owner requests a check every minute within a time range
    When the model provides that schedule and a redundant daily window length
    Then the interval alone determines the clock before authorization and after restart
    And the unused length cannot authorize a second save
    And a conflicting daily time is rejected before dispatch with an explicit correction

  Scenario: Apply the provider deadline inside the turn budget
    Given a tool model request with the default Alma deadline that does not finish
    When the provider reaches the Alma deadline of 25 seconds
    Then the request stops before the 30 second turn deadline
    And a late selection cannot enable a mutation

  Scenario: Give a slow model more time without changing tool permissions
    Given the host explicitly sets ODK_TOOL_ANALYSIS_TIMEOUT_MS to 60000
    When the selector finishes after 30 seconds but before 60 seconds
    Then only the selected tools in the installed catalog become available
    And the turn still cancels a pending provider request on stop
    And requests that exceed 60 seconds cannot enable a mutation

  Scenario: Reject an invalid tool selection deadline before live inference
    Given a tool selection deadline outside 1000 through 180000 milliseconds
    When the operator starts a live evaluation
    Then the host rejects the setting before it starts the worker
    And the resident and tool selection checks send no model request

  Scenario: Describe the owner controls for a saved routine
    Given an owner who asks about a ROUTINE in the conversation
    When the selector receives the installed Intent tools
    Then the catalog names ROUTINE for listing, saving and muting
    And the owner's words do not grant any tool on their own
