Feature: Explicit repository project governance
  Scenario: Inspect independently installed projects without changing the checkout
    Given an explicit project inventory with unique IDs and reviewed owner scopes
    When the operator lists or checks the repository
    Then each active Node package has its own declared name and lockfile
    And each registered Go module has its declared module path and checksum file
    And research firmware is outside the active package inventory
    And no install, network, build, or device command runs

  Scenario: Keep the recommendation subsystem behind its public entry
    Given recommendations have reviewed peer dependencies and one public index
    When a consumer imports an internal file or the subsystem imports an unreviewed peer
    Then the repository check fails with the source and dependency
    And direct Shell service imports of backend code also fail

  Scenario: Surface missing registration and command failures
    Given an active Node package is not registered or a command exits unsuccessfully
    When the repository check or explicit project command runs
    Then the command returns a nonzero status
    And unsupported manual commands never report a successful execution

  Scenario: Select affected projects and their consumers
    Given a Git reference and declared project dependencies
    When changed files belong to a project or subsystem
    Then affected lists that project and its transitive consumers
    And repository governance changes select every project

  Scenario: Check native Shell changes before merge
    Given independent Shell and Personal Agent installations
    When the pull request workflow checks the Shell
    Then it uses the Go version from the Shell module
    And it builds the native Shell and checks Go code
    And it runs the headless tests
    And it compiles the Shell for Windows x64 and Linux arm64

  Scenario: Check inventory on a clean runner
    Given a runner with Node.js and no package manager installation
    When repository governance checks the inventory and dependency boundaries
    Then the inventory job does not need the pnpm cache
    And the Shell jobs install pnpm before they use its cache
