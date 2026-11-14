Feature: Operators manage services through one command entry
  Scenario: Missing selection is distinct from unavailable lifecycle state
    Given a valid private state file has no record for one Service
    When a guarded installer inspects that Service with allow-missing
    Then inspection returns an explicit unconfigured selection without creating a record
    And damaged or unreadable state remains a failure

  Scenario: A composition cannot replace a concurrent operator selection
    Given preparation recorded the current Service revision
    When another operator selects a different revision before activation or stop
    Then the guarded lifecycle command refuses the outdated revision
    And the command preserves the other operator's selection

  Scenario: Inspect a composition without constructing the lifecycle manager
    Given an exact plugin.json with UI, Service, and data contract references
    When the candidate command captures its bounded inputs
    Then public output identifies each exact revision and needs-operator-trust
    And no state directory, process, container, or provider connection is created

  Scenario: Recheck one generated activation without provider work
    Given a saved generated activation and current private execution approval
    When the authorize command checks its exact revision and generation
    Then it returns only the approved public identity
    And expired or revoked authority fails without Docker, provider, or probe activity

  Scenario: A trusted installation uses operator configuration
    Given an absolute package path and a private configuration file
    When the operator installs that package with explicit trust
    Then the service manager receives the package and configuration separately
    And public output excludes credential bindings and runtime handles

  Scenario: Updates require an existing service
    Given a valid package whose service is not installed
    When the operator requests an update
    Then the command refuses installation

  Scenario: The unified plugin command delegates service work
    Given the service runtime launcher and an operator-selected Python executable
    When the operator invokes the plugin service command
    Then arguments reach the launcher without shell interpretation
    And it preserves the actual exit status
    And process failures disclose no credentials or private diagnostics

  Scenario: Terminate a foreground service through the unified CLI
    Given the unified CLI owns a foreground runner
    When the CLI receives SIGTERM or SIGINT
    Then it forwards termination to the owned runner
    And it waits for bounded runner cleanup before completion

  Scenario: Inspect a source-only draft before operator build
    Given a composition declares a planned Service package and bounded readings
    And exact source inputs and the requested presentation types exist
    When the draft command checks the composition and each source
    Then it reports a draft digest and needs-build without an installable Service revision
    And no manager, build, approval, or package execution occurs

  Scenario: Refuse incomplete or unrelated source drafts
    Given a composition references a source-only Service
    When a source is missing, altered, or unrelated to the Service
    Or a requested presentation or its reading binding is missing
    Then the draft command refuses the inputs without publishing a draft report
    And its repair hints expose no private paths or source values
