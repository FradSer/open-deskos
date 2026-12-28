Feature: Concrete generated plugin installation
  Scenario: Generated plugin checks use the packaged Service Runtime
    Given a flat release and an enclosing checkout contain different Service Runtime launchers
    When the CLI, Shell client or candidate check selects a launcher
    Then each uses the launcher inside the release
    And a missing launcher makes the release unavailable
    And a link to the checkout cannot supply a launcher for the release
    And the CLI still supports all three source and package layouts

  Scenario: Install exact captured UI and Service revisions through existing owners
    Given an operator approves the exact candidate and supplies private Service bindings
    When the installer rechecks the candidate before each lifecycle effect
    Then the existing catalog verifies the expected UI bytes
    And the Service Runtime prepares and activates the exact Service revision
    And data authority requires a separate explicit host admission callback

  Scenario: Refuse changed candidates and revoked private approval
    Given a captured candidate changes or its private approval expires
    When the installer checks admission before an effect
    Then installation fails without granting data authority
    And errors contain no private paths or credentials

  Scenario: Roll back retained revisions without restoring old authority
    Given both lifecycle owners retain the previous exact revisions
    When the operator approves that candidate again
    Then rollback uses retained UI snapshots and Service revisions
    And current private bindings and explicit host admission are required

  Scenario: Recover an installer lock after confirmed owner termination
    Given an installer process holds a private lock and then stops unexpectedly
    When an operator confirms the stopped owner and supplies its exact token
    Then recovery archives that lock and permits a new installer owner
    And missing proof or another token cannot remove the lock
    And recovery preserves the composition journal

  Scenario: Recover an interrupted atomic lock publication
    Given a stopped installer leaves its lock and one staging link in the same private directory
    When the operator supplies the exact token and confirms the owner stopped
    Then recovery archives both links without changing the composition journal
    And a third link or an external staging link prevents recovery
    And normal inspection and acquisition reject linked locks
