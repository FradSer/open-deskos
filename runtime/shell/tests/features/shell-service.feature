Feature: The native Display Shell owns one private service process
  Scenario: The service starts without an application server
    Given a native Shell connected to its child process by standard streams
    When all available providers have started
    Then the first output record is the ready event
    And the service sends current Personal Agent and Remote Link state
    And the Shell can query application state and send intents using correlated requests
    And service logs never appear in protocol output

  Scenario: The smoke check stays offline
    Given a host with configured services, device paths and plugin selections
    When the service starts with --smoke
    Then it does not connect to those services or load selected code
    And the service does not read personal activity, open the camera or record audio
    And local input and the built-in App manager still work

  Scenario: The child accepts bounded JSON lines
    Given a private stream with requests split across reads
    When valid requests arrive before another request finishes
    Then each reply has the request identifier
    And UTF-8 text remains unchanged
    And invalid, duplicate and oversized requests cannot invoke methods
    And a failed method cannot disclose internal details
    And an oversized reply does not corrupt the next record

  Scenario: Desktop requests reach the service in the order of submission
    Given the native desk sends a sequence of changes without waiting for replies
    When a page changes or a package closes immediately after its mount request
    Then the service receives each change in order and releases the correct package
    And each reply can finish independently of earlier requests
    And the queue rejects excess work and never replays cancelled operations
    And a blocked write cannot prevent the caller from timing out

  Scenario: Closing the Shell stops its services
    Given a running service with pending provider operations
    When the parent closes its input stream or leaves during startup
    Then the service stops admitting requests
    And cancellation precedes cleanup
    And the child waits for plugin cleanup before it exits

  Scenario: Closing the Shell lets an accepted package check finish
    Given the service has started a package check with an eight-second deadline
    When the Shell closes its input before the verifier exits
    Then the service has time to receive the verdict and release the verifier
    And the native parent waits for service cleanup before it enforces its own deadline
    And cleanup works if the output pipe closes before the input stream ends

  Scenario: Only a mounted package has a frame identity
    Given the verified revision of an installed package
    When the native Shell mounts that revision with a unique frame token
    Then the service returns the document in the selected appearance
    And the package can only access its declared data and granted operations
    When the Shell unmounts the frame or the revision changes
    Then the previous frame cannot read, publish or send device actions
    And a delayed mount cannot restore a closed identity

  Scenario: Native UI diagnosis and runtime control use the live connection
    Given a service with an authenticated local management channel
    When a caller requests UI inventory or changes a component
    Then the service accepts only a correlated reply from the current native Shell
    And late, invalid or missing replies do not certify a change
    And browser script activation is unavailable
    And signed service replacements and appearance declarations retain their trust checks

  Scenario: Linked service cleanup keeps the child alive
    Given a trusted service extension with a delayed cleanup and no other event source
    When the parent closes the child input
    Then the child waits for cleanup even if the extension uses an unreferenced timer
    And a cleanup failure gives the child a nonzero exit status
    And private management endpoints are gone after normal shutdown

  Scenario: Graphical acceptance exercises native package verification
    Given the native Shell binary and a private package catalog
    When the CLI installs, updates, and rolls back a local App
    Then the native verifier accepts each valid revision
    And it rejects a revision with a script error
    And the catalog retains the last verified revision

  Scenario: The resident keeps private conversations across a restart
    Given an offline resident with two saved bots and an authenticated service connection
    When the owner delegates work, reconnects, and opens a bot conversation and a room
    Then each committed reply returns on its own request
    And public status updates contain no private conversation text
    And a new resident restores the saved identities and room
    And cancellation clears the task without a reply
    And the test fails if the identity disappears or the resident fails to stop

  Scenario: A consumer recovers a missed suggestion
    Given a suggestion generated while the service has no connection to the resident
    When the consumer reconnects and acknowledges the received suggestion
    Then the resident commits feedback before learning finishes
    And a status request works during learning
    And the same suggestion returns after the full snooze interval without a list request
    And the exact confirmation executes the action once

  Scenario: Proposal operations use the authenticated service connection
    Given a consumer and a proposal on the private channel
    When the consumer requests feedback or a source link
    Then the service rejects invalid decisions and mismatched or withdrawn Gmail sources
    And a ride start cannot include order confirmation
    And a quote requires a separate owner turn with current route handles

  Scenario: Live acceptance records service receipts only
    Given the operator selects one explicit live check
    When the resident receives that check through the private service bridge
    Then the check verifies the resident response and records its scope
    And invalid or conflicting modes start no live check
    And the ride check stops without a quote when a route needs selection
