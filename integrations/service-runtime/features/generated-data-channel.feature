Feature: Real generated Docker workers publish through a private Linux Unix channel
  Scenario: An offline generated worker reaches the single registry
    Given explicitly selected cached Python and Node images for the native Docker platform
    And a captured Python worker built by the fixed builder with private execution approval
    When the real generated backend starts that worker beside the restricted registry adapter
    Then the Linux containers communicate through their dedicated Unix socket
    And wrong authentication, undeclared readings, and raw provider operations are refused
    And the Open DeskOS Data control reads the same synthetic registry value
    When the runtime stops the worker
    Then the registry reports unavailable without retaining a live value
    And cleanup changes only this test's identified containers and generated image
