Feature: Legible Widget and App interiors

  Scenario: The Agent Sessions entry names the shared App
    Given the sessions Widget has no heading
    When the Shell displays the current session count and summary
    Then the launch button has the accessible name "Open Agent Sessions"
    And the count, live indicator, and summary fit inside the Widget

  Scenario: Linux offscreen acceptance uses software rendering
    Given the Linux acceptance window has no physical display surface
    When the Widget and App interior checks start
    Then software rendering is selected before readiness
    And all theme, geometry, and input assertions remain active
    And the original acceptance deadline remains unchanged

  Scenario: Frames distinguish readings from interactive Apps
    Given Home has read-only Widgets and each App opens into its own interactive view
    When the desk renders in Instrument, Pixel, or Border Beam
    Then Widgets have a static one-pixel neutral border without gaining controls
    And an App view shares their border width, border colour, and radius
    When an App takes focus or receives a pointer press
    Then its frame keeps that size, colour, and radius, and the focused control carries its own outline
    And leaving the App restores the desk

  Scenario: Every Widget retains readable content in a compact window
    Given the shell displays every Home, Desk, and Reading Widget
    When the window is 320 by 480, 480 by 854, 960 by 640, or zoomed to 200 percent
    Then each Widget keeps its declared Cell span with at least 12 pixel supporting text
    And all Widget text wraps inside its surface without overlap or clipping
    And the Home page scrolls vertically when the complete grid cannot fit
    And Up and Down keyboard input keeps Home selected and scrolls the focused grid
    And no Widget gains an interactive control
    And the Desk status icon, readiness label, resolution, and context form a centered vertical group

  Scenario: App content uses the available compact width
    Given the shell displays Pi Sessions or the AI usage App
    When the window is narrower than the desktop grid
    Then the App uses the available width within the page margins
    And every filter, refresh action, and search field is at least 44 pixels high
    And filter labels remain on a single line
    And overflow content scrolls inside the App without making its heading or actions unreachable
    And focusing an action scrolls it into the visible App area

  Scenario: Pi Sessions retains complete long content
    Given the scanner returns a long workspace path, session identifier, goal, command, and modified file path
    When the Pi Sessions App renders and the file disclosure is expanded
    Then those values wrap without horizontal overflow or truncation
    And metadata and placeholders meet a 4.5 to 1 text contrast ratio
    And search has a persistent visible label
    And the status filter has a named group
    And useful App text remains selectable

  Scenario: Usage distinguishes numbers from status prose
    Given the provider returns either usage metrics or an unavailable state
    When the AI usage App renders
    Then each metric keeps its visible label
    And percentages are prominent tabular numerals
    And reset instructions and the empty-state explanation use readable body typography
    And the refresh and help actions remain reachable by touch and keyboard

  Scenario: Pi Sessions announces unavailable and failed refreshes
    Given the scanner becomes unavailable or rejects a refresh
    When the user selects Refresh
    Then the same recovery instruction appears visually and in the stable polite status region
    And the instruction names Refresh as the next action

  Scenario: App controls respect input states
    Given the user operates a direct App page or a built-in App view
    When a control receives keyboard focus
    Then it has a visible focus indicator at least 2 pixels wide
    When reduced motion is requested
    Then filters, disclosures, search fields, and action buttons have no transitions or press scaling
    And a disabled action keeps a distinct static treatment

  Scenario: Dropdowns keep choices readable in every Shell theme
    Given an App displays a dropdown at handheld or compact size
    When the user opens its choices
    Then the popup text has at least 4.5 to 1 contrast against an opaque fill
    And selected and unselected options remain readable in high contrast mode
    And the arrow has 16 pixels of padding at the end of the closed field
    And the selected option has a visible checkmark
    And long option labels wrap inside the window
    When the user presses Escape
    Then the popup closes and returns focus to the field
    And the App stays open
    When the user opens the dropdown and chooses another value
    Then the App receives the selected value

  Scenario: Vertical keyboard input scrolls Home in both directions
    Given Home is selected in a 320 by 480 window with its scroll position at the top
    When the user presses ArrowDown and then ArrowUp
    Then Home scrolls down and returns to its original position
    And Home remains selected after each key

  Scenario: Editable App controls keep their native arrow behavior
    Given the Pi Sessions search field is focused with a value and caret position
    When the user presses ArrowUp, ArrowDown, ArrowLeft, or ArrowRight
    Then the shell does not cancel the keyboard event or change the selected page
    And horizontal arrows move the caret without changing the field value

  Scenario: App surfaces keep native vertical keyboard scrolling
    Given the compact AI usage App is scrollable and a control inside it is focused
    When the user presses ArrowDown and then ArrowUp
    Then neither keyboard event is cancelled by the shell
    And the App scrolls down and back up using native browser behavior
    And the App remains open after each key

  Scenario: Remote Touchpad vertical input stays separate from keyboard scrolling
    Given Home is selected and scrolled partway down
    When the Remote Touchpad sends up and down through the preload input channel
    Then Home remains selected at its original scroll position
    Given Pi Sessions is selected in App browsing mode
    When the Remote Touchpad sends up and down
    Then the App retains its selected page, scroll position, and focused control
    When the Remote Touchpad sends primary followed by up
    Then App Focus Mode moves focus between App controls without changing pages

  Scenario: Page indicators have distinct pointer targets
    Given the shell is displayed in a compact or desktop window
    When the user selects the center or upper edge of a page indicator
    Then that indicator receives the pointer rather than its neighbor
    And all declared page indicators stay between the status information without overlapping

  Scenario: Desktop geometry remains stable
    Given the shell is 1920 by 1280 or 1920 by 1080
    When Home, Pi Sessions, or the AI usage App is displayed
    Then the three-column Widget grid preserves its declared mixed Cell spans
    And the App surfaces retain the shared page frame
    And the existing token palette, truthful states, and navigation behavior are preserved

  Scenario: Every instrument uses the same reading hierarchy
    Given the desktop contains its registered Home, Desk, and Reading Widgets
    When each Widget renders in any supported theme at reference or handheld size
    Then each Widget uses readable type roles for its declared content
    And each declared heading precedes its primary reading without overlap
    And inactive frames use the neutral surface and stroke
    And source states remain text rather than interactive badges
    And opening the Widget retains its existing App and return path
    And Reading retains its original excerpt and book details without a separate heading

  Scenario: Desk instruments use quiet tonal surfaces
    Given the Instrument theme displays the desktop Widgets
    When the user reads the Home instruments
    Then the Widget surface is one neutral tone above the desktop ground
    And headings remain at least 16 pixels at reference and handheld sizes
    And primary figures use tabular digits
    And the Weather primary figure uses the bundled bold display face outside Pixel
    And other primary figures use regular text weight
    And Pi omits its heading and centers its count, Working capsule, and Idle group
    And status colors remain on data rather than the Widget frame

  Scenario: Glass clipping keeps the shared rounded frame
    Given the glass SDK applies its clip path and resets the inline corner radius
    When the Widget uses the Liquid Glass theme
    Then its visible frame keeps the shared App corner radius
    And no square frame surrounds the rounded glass surface

  Scenario: Garden moisture leads environmental context
    Given Hydra receives two plant readings and four environment readings
    When the Widget has a wide Cell
    Then both plant moisture percentages lead the instrument
    And the four environmental values remain visible below them
    And every value keeps its source state and unit

  Scenario: Usage reads its source when first mounted
    Given AI usage has not retrieved a source snapshot
    When its Widget mounts
    Then it requests the shared reading without waiting for a minute tick
    And a late completion cannot write after release

  Scenario: The harness checks every registered Widget in a shared three-by-three grid
    Given the Shell preview uses isolated synthetic readings
    When the Widget grid harness renders each supported theme and panel size
    Then each harness page has exactly three columns and three rows
    And each registered Widget retains its declared span without overlap
    And every page keeps Overview across the first row and all three columns
    And Hydra spans three columns and one row
    And WeRead spans three columns and two rows
    And additional Widgets use two-row pages below Overview
    And every Widget keeps its content and App entry inside its Cell
    And the original desktop placement remains unchanged

  Scenario: A missing Widget reading gives a recovery path
    Given Weather, WeRead, Holdings, or AI usage has no usable source reading
    When its Widget shows an empty or failed state
    Then the copy names the next action
    And no empty quota reading claims that data is available
    And WeRead does not display a provider error or environment key

  Scenario: Calendar captions remain legible over the glass material
    Given Calendar uses the Liquid Glass theme
    When its weekday renders over the measured material
    Then the weekday uses the supporting text role
    And its rendered text contrast is at least 4.5 to 1

  Scenario: Additional registered Widgets cannot consume the Overview row
    Given Home reserves one Overview row and two Widget rows
    And another page contains nine Widgets
    When the shared canvas calculates its rows
    Then Home keeps Overview and six cards within three logical rows
    And its Widget grid does not inherit the other page's third row

  Scenario: Pixel gives every Widget and App the same frame material
    Given the Shell shows built-in and installed Widgets and Apps
    When the active theme is Pixel
    Then their shared frames use the Pixel texture
    And the theme filters artwork without filtering readings, controls, or native icons
    When the active theme is Instrument
    Then the texture and artwork filter disappear without remounting the surfaces

  Scenario: Desk Widgets retain a readable supporting hierarchy
    Given the source fixtures provide populated desk readings
    When the Widgets render at reference and compact sizes in all four themes
    Then the key supporting readings use the desktop body role
    And the reference supporting text measures at least 20 pixels
    And the compact supporting text measures at least 16 pixels
    And the Reading excerpt is larger than its book title
    And healthy Hydra and quota readings omit redundant success labels
    And unavailable and warning states retain their visible messages
    And Widget captures include each complete frame
