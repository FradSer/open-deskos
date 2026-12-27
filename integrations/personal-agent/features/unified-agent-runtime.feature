Feature: One Personal Agent capability and admission architecture
  Scenario: One correction identifies all invalid citations in a check
    Given two quotes in a check differ from their original receipts
    When the verifier requests a correction
    Then the feedback identifies both positions without copying the quotes
    And the corrected check still requires an exact match for each citation

  Scenario: Live acceptance uses the resident model client
    Given a provider request with synthetic private data
    When the acceptance runner sends the request
    Then the resident client masks private data and supplies the client identity
    And the runner counts each request and keeps the output limit
    And the offline fixture sends no external requests

  Scenario: Live evidence identifies Code Mode without retaining script content
    Given a calculation, a script that calls a known tool and an unknown direct tool
    When the runner collects tool results
    Then the evidence identifies Code Mode and preserves known nested tool names
    And the evidence excludes unknown names, scripts, arguments and output

  Scenario: Verify a stop with a live model stream
    Given an operator selects the resident stop check
    When the first partial answer reaches the display
    Then the check stops that owner turn and observes the provider cancellation
    And the check rejects a late stop during a successful second turn

  Scenario: Stop text and transcribed turns from an authenticated display
    Given a display that receives a thinking status with stopInput and an owner turn ID
    When the display sends stop_turn for that ID
    Then the resident stops the current owner turn once
    And the display receives the terminal status only after the resident releases the turn
    And a reconnect cannot replay the stop

  Scenario: Keep delivery and recording controls separate from generation
    Given a voice recording, a private proposal or an acknowledged session delivery
    When the display receives the status
    Then the resident does not offer a stop for that operation
    And a malformed or stale stop cannot change it

  Scenario: Stop an isolated model request during startup
    Given the resident starts a temporary Pi session for a model request
    When its caller cancels the request or the deadline expires
    Then the same cancellation reaches the pending session and its provider
    And the resident closes a session that opens late without prompting it
    And the owner conversation and other requests remain available

  Scenario: A cancelled session cannot initialize another resource
    Given an operation already selected the model for a Durable session
    When cancellation reaches the startup step before the host opens its tools or storage
    Then the host creates no execution target
    And it never returns an active session to the caller

  Scenario: Stop cannot start a second model attempt
    Given an isolated request that can correct invalid output once
    When the caller cancels it during prompt preparation, correction or cleanup
    Then the resident starts no further model attempt
    And the first stop reason determines the only diagnostic
    And the resident closes the temporary session once

  Scenario: A new turn clears the previous capability selection
    Given an external request and a suspended resident session
    When tool selection starts
    Then the previous turn authority is cleared
    And its private selection cannot resume a tool or a confirmation

  Scenario: A new owner request clears previous completion evidence
    Given the previous request passed completion verification
    When the model asks for clarification without executing a tool
    Then the previous evidence cannot certify the current answer
    And no completion check or learning runs for that answer

  Scenario: A declaration supplies the complete reviewed capability
    Given a personal profile declares the reviewed browser capability
    When the resident starts
    Then the browser tools and its bundled Skill are registered together
    And an absent declaration supplies neither

  Scenario: Host admission supplies child authority
    Given the parent has admitted a child through its gated task tools
    When the child starts with its own private state directory
    Then the child uses only its inherited tool catalog
    And only descriptor-approved capabilities pass to the child

  Scenario: Keep the operator's Pi settings
    Given a resident with saved retry and model settings
    When Pi Durable configures the conversation
    Then the host uses those settings and the active thinking level
    And a model retry does not repeat a submitted tool call

  Scenario: Preparation cannot replace the model reply
    Given tool analysis completed without an execution error
    When the resident prepares an ordinary owner request
    Then only the current Pi generation supplies the answer
    And the host cannot insert a prepared reply before the model request
