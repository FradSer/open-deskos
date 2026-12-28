Feature: Isolated and graphical test tiers

  Scenario: Run offline checks without a display
    Given service dependencies and the shared Go module are available
    When a contributor runs the fast tier
    Then it runs the Go tests and all top-level Node contract tests
    And the offline child task pipeline covers normal restart, identity loss and timeout
    And it never opens a graphical window

  Scenario: Exercise actual windows one at a time
    Given a graphical session or an isolated virtual display
    When a contributor runs the acceptance tier
    Then the tier builds the native executable and checks a mounted document
    And it runs each graphical acceptance file with one worker
    And the fast and acceptance tiers do not share test files

  Scenario: Limit concurrent service checks
    Given the Linux arm64 reference host
    When the contributor starts the fast tier
    Then it uses four workers by default
    And other hosts use eight workers
    And a positive integer override takes precedence
