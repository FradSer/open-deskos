Feature: Open DeskOS repository architecture

  Scenario: One host-neutral Shell owns the shared runtime
    Given Linux, Windows, and macOS run the same Electron Shell
    When a contributor locates the runtime in a source checkout
    Then the runtime lives at runtime/shell rather than a host-specific directory
    And repository-root discovery resolves that checkout from nested runtime tools
    And the Shell and launcher use the canonical ODK profile identity

  Scenario: macOS is a Shell Host without invented runtime endpoints
    Given macOS runs the shared Shell on x64 or arm64
    When the platform layer resolves that host without a runtime directory
    Then it reports a supported non-reference Shell Host
    And it retains the existing Unix state location
    And unconfigured runtime channels remain absent

  Scenario: Documentation routes readers to the active runtime or preserved research
    Given the repository separates CM5 runtime, peripherals, experiments, and P4+C6 research
    When a contributor reads tracked product and architecture documentation
    Then it does not direct the contributor to firmware/linux, firmware/odk, app/apple, or docs/odk
    And active CM5 documentation does not present the preserved P4+C6 research line as current product authority

  Scenario: Repository topology contracts run only in a source checkout
    Given a contributor runs repository architecture checks from a Git checkout
    When git-agent classifies a contribution
    Then it uses concise scopes for Shell, hardware, link, vision, computer vision, research, tooling, and experiments
    And it adds explicit scopes for the current source trees
    And every scope name stays unique and declares an owner
    And it does not retain scopes for the removed app or firmware roots
    But a deployed runtime slice does not require preserved research source trees or Git metadata

  Scenario: A released Shell runs inside a development checkout
    Given a release sits inside a checkout with different topology and Console fixtures
    When the operator runs release checks
    Then the release ignores the enclosing Git worktree and its sibling Console
    And an explicit native Pi package selects the Console fixture for comparison
    And a missing explicit fixture fails the check

  Scenario: A partial checkout has its own sources
    Given a nested checkout has runtime/shell/package.json without the camera sources
    When the Shell runs the token and integration checks
    Then the checks use that checkout and its design file
    And a missing input cannot come from the parent checkout

  Scenario: A release links its integration directory to another installation
    Given a local release has valid metadata
    When an integration source resolves outside the release
    Then the check stops before it loads that source

  Scenario: No test harness activates a window on the desk
    Given the Electron test harnesses in the runtime
    When the repository layout is checked
    Then every harness configures its window without showing or focusing it
    And a harness that would show a window fails the check

  Scenario: Voice status checks use the integration inside a sealed release
    Given the release has its own Personal Bot service and a different ambient integration
    When the voice status boundary test imports the resident producer
    Then it uses the service inside that release
    And the complete socket and voice failure assertions run without ambient source access
