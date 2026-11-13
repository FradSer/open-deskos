Feature: Confirmed personal DiDi rides
  Scenario: A model cannot authorize a purchase
    Given a fresh quote and selected product
    When the model submits without a subsequent exact host user confirmation
    Then no order is created
  Scenario: One confirmation purchases once
    Given a proposal containing route, price, product and unique confirmation phrase
    When the next host turn exactly matches that phrase
    Then at most one create request is sent after submitting is persisted
  Scenario: Quotes change or expire
    Given a previously confirmed quote
    When its quote changes or expires
    Then a new proposal and user confirmation are required
  Scenario: A lost create response survives restart
    Given a create request has an ambiguous outcome
    When the service restarts and queries the current account order
    Then the outcome stays unknown and another order is blocked
    And an unrelated account order is not adopted
  Scenario: Cancellation is a separate confirmed action
    Given an active order
    When the user confirms its exact cancellation phrase in a later turn
    Then cancellation is attempted once and an ambiguous result remains uncertain
  Scenario: Polling follows the documented lifecycle
    Given an active order
    When status is 0 or 1 then polling waits 30 seconds
    When status is 2 or 4 then polling waits 60 seconds
    When status is documented completed code 5 then polling stops
    When status is unrecognized then the order remains unknown and new orders are blocked
  Scenario: Query response cannot corrupt trusted order identity
    Given a known active order ID
    When a query explicitly returns a malformed or mismatched order ID
    Then the response is rejected and the trusted ID remains unchanged
  Scenario: Private transport and persistence
    Given a private credential file and private state directory
    When transport fails
    Then errors never contain credential values or endpoint URLs
    And persisted state is atomically written with owner-only permissions
  Scenario: Initialization and response streams are bounded
    Given the SDK initialization notification never completes
    When the connection deadline expires
    Then the connection is closed and a sanitized error is returned
    And oversized HTTP response bodies are rejected
  Scenario: Resident process owns private state exclusively
    Given one controller owns the state file
    When another process opens the same state file
    Then it fails closed without sending network requests
  Scenario: Simulated orders cannot be mistaken for real orders
    Given a sandbox controller
    When a tool returns a result
    Then it explicitly marks sandbox mode
    And a production controller cannot reuse its persisted state
  Scenario: Cancellation uncertainty remains explicit
    Given cancellation has an ambiguous outcome
    When a query reports an unrecognized status followed by an active order
    Then cancellation uncertainty remains and another cancellation is blocked
  Scenario: Status types are validated without coercion
    Given an active order
    When a query returns an array or object resembling a completed status
    Then the order remains uncertain and new orders are blocked
  Scenario: Coordinates must come from current search results
    Given no map search has returned the proposed endpoints
    When the model asks for a quote using remembered coordinates
    Then the quote is rejected
  Scenario: Order uncertainty does not block read-only estimates
    Given an active order or an unverified account order status
    When the owner requests an estimate using fresh map search results
    Then the controller returns a read-only quote with ordering unavailable
    And the persisted order, confirmation, and reconciliation state stay unchanged
    And proposing, creating, and cancelling another order remain blocked
  Scenario: Ride requests have private diagnostic receipts
    Given the reviewed transport calls a DiDi operation
    When the operation succeeds or fails
    Then its receipt records the operation, environment, duration, and outcome
    And an estimate receipt contains only a hash of its provider trace
    And credentials, routes, provider text, and endpoint URLs never enter diagnostics
  Scenario: Unverified account observations do not create an empty polling loop
    Given an account query has no trusted order or local submission quote
    When its response cannot establish order identity
    Then the state remains unverified without automatic polling
    And explicit read-only estimates remain available
  Scenario: Rate limits have a bounded cooldown
    Given DiDi reports rate limit code -32001
    When another request arrives within the next minute
    Then no request reaches DiDi and the caller receives the remaining delay
    And automatic order polling waits for that delay
    And the estimate control explains the cooldown without asking for an order query
    And no mutation is retried
  Scenario: Historical prices cannot become a current quote
    Given a ride turn has historical prices but no new DiDi tool call
    When the model claims to have checked the current price
    Then the host withholds that text and requests one tool-based correction
    And a second answer without a current call reports unavailable results
    And no attempted ride operation is replayed
  Scenario: Current quote presentation uses the current tool receipt
    Given this owner turn receives a fresh read-only quote
    When the reply is published
    Then it shows three returned products, the planned route, and quote expiry
    And OpenUI uses aligned readings rather than a repeated prose list
    And projection failure retains those structured readings
    And an expired result cannot display prices
  Scenario: Text-only query is information rather than machine-readable status
    Given a sandbox order with a trusted order ID
    When query returns only nonempty text content without structuredContent
    Then the transport exposes at most 4096 characters with statusUnavailable true
    And the engine retains the order ID and last machine status as history
    And phase becomes unknown with 30 second polling and mutations blocked
    And tools explain that natural text cannot verify completion or cancellation
    When a structured query later returns a matching ID and documented status
    Then only the structured status restores lifecycle authority
  Scenario: Repeated uncertain status polls do not repeat the same notice
    Given a ride submission has an ambiguous result
    When later polls report the same uncertain order state
    Then Personal Agent shows one uncertainty notice for that order
    And a verified status change produces a new notice
    And another create request stays blocked until the status is verified
  Scenario: Compatibility fallback never authorizes mutation results
    Given estimate, create or cancel returns only text content
    When the transport validates its response
    Then the response is rejected rather than interpreted as success
    And an attempted cancellation remains cancel_unknown
  Scenario: Windows private state preserves order authority
    Given a Windows host with a private credential and a private order directory
    When the controller saves an order and restarts
    Then Windows ACLs protect the credential and order state
    And uncertain orders still block repeated creation and cancellation
    And a shared credential or order directory is rejected before a request

  Scenario: Live recommendations use saved route notes and a simulated schedule
    Given an enabled ride Intent references the owner's saved city, company, gym, and habit
    And an isolated acceptance run selects the configured model and reviewed DiDi capability
    When only the copied Intent's time requirement changes to the current local minute
    Then actual condition judgment, generation, and grounding produce the recommendation
    And actual MCP search results define both places and any preview prices
    And provider measurement times and quote expiry use the real clock
    And no live Memory, Intent, or service configuration changes
    And no order or cancellation request reaches DiDi

  Scenario: Live ride acceptance requires explicit scope before external access
    Given the ride acceptance command has no live execution flag or has invalid limits
    When the command starts
    Then it reads no credential or resident environment
    And it creates no external model or MCP request
