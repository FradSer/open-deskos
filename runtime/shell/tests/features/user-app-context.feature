Feature: Package appearance context

  Scenario: A package receives the appearance it is rendering under
    Given the Shell has an active theme
    When it mounts an installed package
    Then the frame carries that theme on its URL
    And the served document sets data-theme to it
    And the package reads the appearance from a data-theme attribute instead of
      guessing from its surroundings

  Scenario: The context carries every appearance at once
    Given a package document served by the Shell
    When it is inspected
    Then every theme's tokens are present, so a switch needs no reload
    And the tokens name the same roles the built-in surfaces use
    And the values match the built-in stylesheets they mirror

  Scenario: A package renders in the Shell's own faces
    Given the Pixel appearance is active
    When a package asks for the appearance font
    Then the document declares the Zpix face served from the running release
    And no other file in the release can be requested through that route
    And the Instrument and Border Beam appearances declare Montserrat and Noto Sans SC

  Scenario: A theme change reaches a live frame
    Given an installed package is mounted
    When the Shell switches theme
    Then the frame is told the new theme
    And the package's appearance attribute follows without a reload

  Scenario: Installed Widgets and Apps show the selected card material
    Given a Widget and an App that declare black document backgrounds
    When the Shell selects each of its four themes
    Then both document canvases are transparent
    And the Shell paints their frames with the selected card material
    And inner surfaces can still use the selected appearance tokens
    And the App keeps its interaction state without a reload

  Scenario: The appearance context grants no new authority
    Given a package using the context
    When it runs
    Then it still has no network, no Shell DOM, and no preload API
    And it can load only the fonts the appearance declares
    And its readiness handshake still authenticates on its own token

  Scenario: The context cannot drift from the built-in stylesheets
    Given the appearance tokens and the rendered Shell tokens
    When both are read for the same theme
    Then every shared role resolves to the same value in the package and in the Shell

  Scenario: A package that uses the context verifies like any other
    Given a candidate package whose styles read the appearance tokens and faces
    When the system verifier renders it
    Then it loads with the base appearance's context
    And it becomes visible without reaching the network

  Scenario: A slow theme stylesheet cannot split the Shell and installed App palette
    Given an isolated Shell starts with an installed App and no signed Appearance selection
    And the Liquid Glass stylesheet request is held before its response
    When the active theme changes to Liquid Glass
    Then the Shell and the retained App immediately resolve the same declared primary color
    And the App keeps its counter state and sandbox
    And releasing the stylesheet leaves their declared palette unchanged

  Scenario: Appearance acceptance preserves complete coverage and separate startup evidence
    Given signed and empty startup cases measure all four packaged themes
    When each case completes its palette and retained App checks
    Then its receipt reports four completed themes
    And each case stores screenshots and measurements in its own evidence directory

  Scenario: Pixel owns the graphic filter in the Shell and installed packages
    Given a graphic in the Shell and an installed package with no filter code
    When the active appearance is Pixel
    Then the theme samples images and marked artwork into square cells
    And a chart can supply a plot rectangle that excludes its axis labels
    When the active appearance changes
    Then the mounted graphics keep their layout and lose the Pixel filter
