Feature: Delegate isolated desktop work
  Scenario: Exercise desktop delegation through an isolated host endpoint
    Given the synthetic worker listens on a temporary endpoint
    When the host sends an authorized desktop operation
    Then the test uses a named pipe on Windows or a Unix socket on other hosts
    And the worker receives exactly one authorized request

  Scenario: Desktop delegation uses the resident tool analysis deadline
    Given an operator configured a bounded tool analysis timeout for the live check
    When the coordinator selects a desktop operation
    Then the selector uses that timeout and reports its effective value
    And invalid values stop the check before inference or desktop access
    And the outer cancellation signal still stops the operation

  Scenario: Submit and observe an independent desktop task
    Given the operator configured a private desktop agent socket
    When the owner delegates an anonymous Chrome task with a stable request ID
    Then the coordinator receives admission without screenshots or input controls
    And a later result separates lifecycle from outcome verification
  Scenario: Unknown submission outcome
    Given the service accepted a task but the response connection was lost
    When the coordinator receives the transport failure
    Then it reports an unknown outcome without automatic retry
  Scenario: Private intervention
    Given a desktop task waits for login or human verification
    When the model tries to submit a secret or human confirmation
    Then the tool rejects the arguments before dispatch
    And only the separate operator interface can resolve private intervention
  Scenario: Child capability boundary
    Given desktop delegation is configured
    When a generic child starts
    Then it does not inherit desktop task controls

  Scenario: The synthetic delegation harness uses the native Pi model interface
    Given the delegation acceptance uses deterministic coordinator decisions
    When the native Pi Durable harness attaches its model identity
    Then the supplied model interface supports the native authentication contract
    And no provider credential, paid inference, screenshot, or input control reaches the coordinator

  Scenario: The synthetic coordinator selects one installed desktop tool
    Given an explicit phase and the reviewed desktop catalog
    When the coordinator runs a single Durable turn
    Then Code Mode can call only the tool selected for that phase
    And the coordinator rejects an uninstalled phase before dispatch
    And the report distinguishes synthetic selection from the worker result
