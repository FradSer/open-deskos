Feature: Surface matrices keep revision acceptance fast
  A revision acceptance test checks update, rollback, and removal across four separate Electron processes.
  A full-matrix gate checks every Cell, theme, size, and reading state.

  Scenario: A contributor runs revision acceptance
    Given revision acceptance launches four Electron processes for each surface
    When a contributor runs the default acceptance suite
    Then each process renders one representative combination
    And the test still compares rendered consumers across all four revisions
    And the revision lifecycle assertions stay unchanged

  Scenario: A contributor runs the full-matrix gate
    Given the Hydra, Weather, and WeRead rendering fixtures own the complete matrices
    When a contributor runs the full-matrix gate
    Then each fixture renders every Cell, theme, size, and reading state
    And the gate reports the original matrix counts
    And each revision compares the complete consumer set

  Scenario: The matrix helper keeps every combination
    Given a fixture lists several combinations
    When the matrix helper receives no representative request
    Then it returns every combination in the original order

  Scenario: The matrix helper selects one representative combination
    Given a fixture lists several combinations
    When the matrix helper receives a representative request
    Then it returns the first combination
    And it leaves the source list unchanged

  Scenario: The package exposes the full-matrix gate
    Given a contributor works in the Shell package
    When the contributor reads the package commands
    Then a full-matrix command runs the three rendering tests and three revision tests
    And the complete suite command still runs every test file

  Scenario: A nightly gate restores the full matrix across revisions
    Given revision acceptance uses one representative combination by default
    When the nightly gate runs
    Then every Cell, theme, size, and reading state renders in each Electron process
    And each revision compares the complete consumer set
    And the gate lists all six rendering and revision tests

  Scenario: The nightly gate has a scheduled entry point
    Given a contributor schedules the full-matrix gate
    When the contributor reads the workflow
    Then a nightly schedule and a manual dispatch run the gate command

  Scenario: The nightly gate configures the Electron sandbox for CI
    Given the CI runner installs Electron as an unprivileged user
    When the workflow prepares the full-matrix step
    Then it builds the generated renderer assets before the matrix runs
    And it locates the SUID sandbox helper inside the installed Electron tree
    And it sets the helper to root ownership and mode 4755
    And the gate does not pass a no-sandbox argument to Electron

  Scenario: The nightly gate retries the Electron installer
    Given the Electron installer fails during nightly setup
    When a subsequent attempt succeeds within three attempts
    Then the workflow configures the sandbox helper and runs the matrix
    But if all three attempts fail, the workflow stops before the matrix

  Scenario: A sealed release keeps the matrix gate without repository-only files
    Given the Shell runs from a sealed release without a .github tree
    When a host contract inspects the matrix gate
    Then it checks the package commands without reading the workflow file
    And it reports no failure for the missing repository-only file
