Feature: Confirmed personal DiDi rides
  Scenario: A current quote reaches Pi Durable
    Given the ride provider returns an estimate without optional restrictions
    When the host passes the quote to Pi Durable
    Then its structured result equals its JSON representation
    And the quote omits absent restrictions and private provider handles

  Scenario: Buttons complete the owner-confirmed ride workflow
    Given a current quote and the resident host's available reply actions
    When the owner selects a product and presses its later confirmation button
    Then each button starts a separate owner turn with a fresh tool selection
    And exactly one order is created
    When the owner requests cancellation and presses its separate confirmation button
    Then cancellation is attempted once
    And expired, replaced, replayed, disconnected, or restarted confirmation controls cannot authorize an operation
    And uncertain results offer only a status query
  Scenario: Checking the status of an old order is read-only
    Given the resident has a known cancelled order
    When the owner queries that order
    Then the reply has the heading "订单状态"
    And the reply shows "订单已取消" once
    And the provider receives only a query for the known order
  Scenario: A model cannot authorize a purchase
    Given a fresh quote and selected product
    When the model submits without a subsequent exact host user confirmation
    Then no order is created

  Scenario: A product label contains punctuation
    Given the selected product includes a decimal point in its name
    When the owner replies with a different label that omits the decimal point
    Then the engine rejects the changed label
    When the owner presses the exact confirmation button
    Then the provider receives one request for the originally selected product
    And a second press cannot submit another order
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
  Scenario: An empty account query does not invent an uncertain submission
    Given no local order or submission quote exists
    When a fresh account query returns the provider's exact empty-account response
    Then a legacy account-only unknown state returns to idle
    And a new quote and separate confirmation are required to create an order
    And that response cannot resolve a lost create or cancel request
    And the model receives an empty-account result without an unrelated order-identity warning
  Scenario: Cancellation is a separate confirmed action
    Given an active order
    When the user confirms its exact cancellation phrase in a later turn
    Then cancellation is attempted once and an ambiguous result remains uncertain
    When a later query for that order returns structured cancellation code 7
    Then the order remains terminal across restart and new queries
    And the current provider status label is retained
    And the cancellation notice omits obsolete driver and arrival details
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
  Scenario: Opening a ride discussion cannot trigger automatic dispatch
    Given the current turn has no DiDi call
    When the assistant asks for information
    Then the host does not manufacture a quote or request another model turn
  Scenario: The capability owns its current receipt
    Given the assistant calls a reviewed tool
    When it receives a current quote, proposal or order result
    Then the owner can see the exact prices or confirmation phrase and current state
    And no language heuristic can change the returned values or replay an operation
    And the display uses shared read-only primitives

  Scenario: Separate fresh quotes keep their identities
    Given one turn has independent quotes for two routes
    When the assistant publishes the results
    Then each price stays with the correct route and expiry
    And no result combines independent routes into one order
    And the host discards late responses from earlier turns

  Scenario: Place clarification keeps its original generated presentation
    Given a current owner turn searched places without requesting an estimate
    And the model names actual returned candidates with returned address details
    When the reply contains no invented price or transaction claim
    Then the reply keeps those candidates, details, and its generated read-only layout
    And the host does not wait for another presentation generation
    And unknown candidate options or invented prices fall back to actual search results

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

  Scenario: Current ride buttons complete without another model round
    Given the host holds a current interactive quote
    When the owner selects a displayed product
    Then the host prepares the confirmation from that quote immediately
    And a shared OpenUI document shows the route, product, estimate, and expiry
    And each later confirmation is a separate owner turn
    And model latency cannot delay submission or cancellation
    And expired or consumed actions cannot execute

  Scenario: An empty account result keeps the current environment
    Given the provider reports no active order in a sandbox
    When the owner checks the current account
    Then the receipt identifies the sandbox
    And the model receives no private provider explanation

  Scenario: A fresh estimate retains all validated offers
    Given an owner asks for a new estimate from a saved reminder
    When the provider returns more than three valid prices
    Then the response preserves every label and price in provider order
    And the response excludes private handles and the provider trace

  Scenario: A model checks a synthetic ride without authority to order
    Given the resident has an isolated ride engine with synthetic places, quotes, and account observations
    When the owner requests a quote, selects a product, and checks the order without confirming
    Then Pi Durable uses the current place results and shows the quoted prices
    And the confirmation belongs to a later owner turn
    And the status shows there is no active order in the sandbox
    And no order, cancellation, real credential, or external ride service is used

  Scenario: A quote stays private when the model checks an empty account
    Given the engine holds a quote or a pending confirmation
    When the ride service reports no active order
    Then the model sees the correct local phase and the current account result
    And the provider trace and private status explanation stay with the engine
    And the status receipt remains bound to the current sandbox

  Scenario: An uncertain submission cannot reuse an earlier account result
    Given an empty account observation predates the current submission
    When the provider cannot verify the order
    Then the model receives the unknown phase without the earlier observation
    And only a new status query can report the current account
