Feature: Confirmed personal DiDi rides
  Scenario: Buttons complete the owner-confirmed ride workflow
    Given a current quote and the resident host's available reply actions
    When the owner selects a product and presses its later confirmation button
    Then each button starts a separate owner turn through the existing intent router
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
    And quote presentation stops before the current quote expires
  Scenario: Ride replies use generated OpenUI throughout the conversation
    Given a quote, confirmation, submission, status, cancellation, or unavailable-result reply
    When Personal Agent publishes it
    Then the model generates a concise read-only OpenUI presentation
    And a valid OpenUI answer from the original ride turn is reused without a second model call
    And a mistyped closing delimiter at the JSON tail can recover without changing any generated value
    And quote tools supply the same reply source that the display validates

    And short replies do not bypass generation
    And exact confirmation phrases, route facts, prices, expiry, and fee uncertainty remain visible
    And displayed facts come from exact source spans without invented next steps
    And non-quote replies wait at most fifteen seconds
    And a create confirmation retains at least forty-five seconds of quote validity
    And a confirmation that expires during generation is replaced by an expiry message
    And generation failure retains the source in shared OpenUI components
    And presentation cannot authorize, submit, or cancel an order

  Scenario: Current route comparisons retain their complete quote evidence
    Given one owner turn completed estimates for two distinct routes
    When the reply contains both exact quote sources and their qualifications
    Then the display keeps both routes, prices, expiry times, and useful reply context
    And each route stays associated with its own prices
    And a split-route limitation remains visible
    And repeating an estimate for the same route replaces only that route's old evidence
    And unsupported prices or unconfirmed order claims cannot enter the reply

  Scenario: Current quote facts bind a generated OpenUI comparison
    Given the current owner turn returned two independently valid route quotes
    When the model arranges shared primitives using immutable source component references
    Then both routes keep their own exact product prices and expiry times
    And common qualifications and the split-fare limitation appear once
    And native OpenUI aliases retain the original source binding
    And one transport wrapper cannot duplicate the generated message
    And an array of assignment lines compiles as one OpenUI document
    And model output cannot redefine a source field or introduce an unknown source
    And equal prices or expiry times do not merge independent routes
    And invalid roots and child lists receive specific format correction
    And missing or mixed route groups fail validation
    And configured generation time is bounded by the earliest quote validity
    And publication retains at least fifteen seconds of quote validity
    And generation failure still displays both quotes with shared readings
    And no presentation can create or cancel an order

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
