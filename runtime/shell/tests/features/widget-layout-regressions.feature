Feature: Responsive summary widget interiors
  Scenario: The Home scroll and WeRead probes use the selected Shell
    Given the working directory belongs to a different checkout
    When a probe starts without ODK_SHELL_ROOT
    Then the probe loads the renderer beside its own tests
    And an explicit ODK_SHELL_ROOT selects the renderer in that release
    And a missing renderer fails the probe without loading a different checkout

  Scenario: Pomodoro readings stay centered in their dial
    Given Home uses a square Pomodoro Widget in any supported theme
    When the window changes between compact and widescreen sizes
    Then the ring fills its own lane inside the standard density band
    And the countdown shares the center of the ring and of its lane
    And the Focus label stays inside the ring below the countdown
    And a stated state or the neutral reading stays above the dial
    And the dial carries that reading without a title or a Ready label

  Scenario: Resize applies placement after the new grid metrics
    Given the desktop keeps multi-cell Widget spans in a wide window
    When a hidden window resizes to a compact grid
    Then placement uses the new cell dimensions and grid lines in the same geometry update
    And obsolete wide spans cannot remain because an observer ran before that update

  Scenario: Pre-order remains readable in a compact square
    Given Home is rendered at 480 by 854 in every supported theme
    When the countdown has three day digits or has opened
    Then all countdown and launch-label text remains inside the tile
    And the product image retains visible space

  Scenario: Session summaries remain legible without detailed activity
    Given Pi Sessions has idle or live summary counts without session details
    When Home is rendered at compact or widescreen sizes
    Then the primary count and truthful summary form a balanced readable instrument
    And its content passes the established density profile

  Scenario: The shared canvas keeps small and large square compositions readable
    Given Overview and Widgets share the left desk canvas
    When Home renders at 1920 by 1280 or 1280 by 776
    Then Pi retains its count, goal, activity, and summary without overflow
    And larger Widgets retain proportionate insets and status icons
    And all Widgets pass their existing density profiles

  Scenario: An unconfigured reading tile uses its available space
    Given WeRead has no configured account
    When Home is rendered at 1920 by 1280
    Then the configuration message remains truthful and readable
    And its content passes the established density profile

  Scenario: Hidden responsive comparisons retain painting
    Given the responsive matrix uses a hidden isolated window
    When the fixture starts before loading Home
    Then offscreen rendering supplies an active frame source
    And resizing retains Widget text fitting and all geometry assertions

  Scenario: A saved Widget placement can scroll below Overview
    Given an installed Widget has a saved placement on the third row of Desk or Reading
    When the handheld displays that page
    Then Overview keeps its row above the viewport
    And the installed Widget remains in its saved cell
    And scrolling the page reveals that Widget
