Feature: Package appearance context

  Scenario: A package receives the appearance it is rendering under
    Given the Shell has an active theme
    When it mounts an installed package
    Then the frame carries that theme in its configuration
    And the served document sets data-theme to it
    And the package reads the appearance from a data-theme attribute instead of
      guessing from its surroundings

  Scenario: The context carries every appearance at once
    Given a package document served by the Shell
    When it is inspected
    Then every theme's tokens are present, so a switch needs no reload
    And the tokens name the same roles the built-in surfaces use
    And the values match the native palette values for that theme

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
    When the Shell selects Pixel for an App or Widget
    Then the rendered corner radius is zero pixels
    And the browser loads Zpix from the local package host
    When the user returns to System
    Then the App and Widget use the MyGo window radius and the system font
    And success and error colors follow the light or dark MyGo palette
    And the draft and frame identity survive both changes

  Scenario: Installed Widgets and Apps show the selected card material
    Given a Widget and an App that declare black document backgrounds
    When the Shell selects each of its five themes
    Then both document canvases are transparent
    And the Shell paints their frames with the selected card material
    And inner surfaces can still use the selected appearance tokens
    And the App keeps its interaction state without a reload

  Scenario: The appearance context grants no new authority
    Given a package using the context
    When it runs
    Then it still has no network, no host bindings and no access to other packages
    And it can load only the fonts the appearance declares
    And its readiness handshake still authenticates on its own token

  Scenario: The context cannot drift from the selected native palette
    Given the appearance tokens and the rendered Shell tokens
    When both are read for the same theme
    Then every shared role resolves to the same value in the package and in the Shell

  Scenario: A package that uses the context verifies like any other
    Given a candidate package whose styles read the appearance tokens and faces
    When the system verifier renders it
    Then it loads with the base appearance's context
    And it becomes visible without reaching the network

  Scenario: Pixel owns the graphic filter in the Shell and installed packages
    Given a graphic in the Shell and an installed package with no filter code
    When the active appearance is Pixel
    Then the theme samples images and marked artwork into square cells
    And a chart can supply a plot rectangle that excludes its axis labels
    When the active appearance changes
    Then the mounted graphics keep their layout and lose the Pixel filter

  Scenario: Resolve local package resources on each desktop
    Given MyGo uses a native scheme or the mapped WebView2 host
    When an installed package requests fonts and sends its ready message
    Then the wrapper contacts only its own origin
    And the font URL resolves to the same local package host
    And the isolated document cannot make direct data connections

  Scenario: Measure each preview appearance without a stale update
    Given the preview starts in System
    When the typography check selects Instrument and then Pixel
    Then both sizes use the font settings of the selected theme
    And a delayed readiness message cannot reset the preview theme
