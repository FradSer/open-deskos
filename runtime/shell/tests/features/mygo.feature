Feature: One native Display Shell on each host
  The Shell uses MyGo native UI for each built-in surface.
  Local input and the user's preferred appearance survive changes in service availability.

  Scenario: A clean installation follows the host
    Given no saved theme
    When the user starts the Shell in a light or dark desktop session
    Then the window uses the host appearance, accent, text scale and keyboard focus indicators
    And the Shell builds and starts without a browser runtime or a CSS build
    And it starts no WebView for a built-in view

  Scenario: The System toolbar shares the desktop window
    Given a resizable desktop window with the System appearance
    When the host draws its own window title
    Then the toolbar does not repeat that title
    When macOS places its window buttons in the toolbar
    Then the title and actions clear the window buttons at each window size
    And dragging empty toolbar space moves the window
    And the controls still accept input at a width of 320
    When the service disconnects with a gamepad connected and large text enabled
    Then Reconnect and Appearance remain reachable beside the system buttons
    When the host starts a Panel
    Then the desk keeps its title and does not drag the Panel

  Scenario: Show the host material only behind the System toolbar
    Given macOS or Windows provides a window material
    When System is active
    Then the toolbar shows that material and the reading area remains opaque
    When the host requests less transparency or more contrast
    Then the toolbar has an opaque background
    When the owner selects any custom theme
    Then its original background covers the window material
    And the toolbar follows the host again after the owner restores System and the original preferences

  Scenario: Use system symbols on macOS without changing the desk
    Given the host provides an SF Symbol for a System action or Widget heading
    When the desk shows that icon
    Then it uses the host symbol with the same size, accessible name and text alignment
    And an unavailable symbol uses the bundled outline
    When the owner switches themes and returns to System
    Then Pixel uses Pixelarticons and the other custom themes use their original outlines
    And the system symbols return without reopening the App

  Scenario: Select an appearance from a desktop context menu
    Given the Appearance button is available on the desktop
    When the owner right-clicks it or presses Shift+F10 with the button in focus
    Then the menu marks the selected theme and disables unavailable choices
    And a menu drawn in the window follows changes to theme availability
    And a choice that becomes unavailable while the menu is open cannot change the theme
    When the owner selects an available theme
    Then the desk saves it and keeps the current view
    And a failed save opens Appearance with the error
    When the owner selects the same menu item after storage recovers
    Then the desk saves that selection and clears the error
    And a normal click still opens the touch and keyboard dialog
    And the choices also work when MyGo draws the menu inside the window

  Scenario: System uses MyGo controls without the custom theme treatment
    Given the desktop or phone shows Home with System selected
    When the host changes text size, contrast or appearance
    Then toolbar text and status labels follow the MyGo font
    And each built-in Widget uses the MyGo button face, corners, hover and focus
    And progress bars use the MyGo height and accent
    And the page handle shows the MyGo page indicator
    And the Agent and App content have no extra rounded frames
    And the Overview, icons, readings and units stay in their measured Cells
    And Widget headings and App labels follow the host text scale
    When the user opens Agent Sessions
    Then session entries and Back use MyGo buttons with keyboard focus and hover feedback
    And the Back button still accepts the upward swipe
    When the user selects Pixel and returns to System
    Then the native controls return without losing the page, draft or accessible App entries

  Scenario: Large system text fits the desk
    Given System shows six Widgets on a small desktop
    When the user doubles the host text size
    Then the desk uses fewer columns and scrolls vertically
    And the usage figures and both quota bars stay inside their Widget
    When the user opens an App with a title and a filter or refresh action
    Then its title wraps at word boundaries and its action stays visible
    And values wrap below session names or holding symbols when they do not fit side by side
    And a short screen still shows a usable session list
    When the user restores the normal text size
    Then the desk uses three columns again

  Scenario: System presents the Pomodoro duration as one native choice
    Given Pomodoro is idle with a selected duration
    When the owner changes the choice by touch, keyboard or Remote
    Then the duration and the checked segment agree
    And a theme change keeps the duration
    When the user doubles the system text size on a narrow display
    Then the choices keep the complete minute labels and wrap as needed

  Scenario Outline: The user changes the appearance without changing the desk
    Given the Desk page is active and the user has typed a draft
    When the user selects <theme> in Appearance
    Then the Desk page and the draft stay available
    And the Shell remembers <theme> after restart
    When the user selects System
    Then the Shell follows subsequent host appearance changes

    Examples:
      | theme        |
      | Pixel        |
      | Instrument   |
      | Border Beam  |
      | Liquid Glass |

  Scenario: Pixel includes text, controls, icons and selection
    Given the user selects Pixel
    When the Shell shows Chinese text, English text and numerals
    Then it uses the official Zpix TrueType face and Pixelarticons
    And the Shell uses square edges and a visible focus indicator on each page
    And field labels, buttons and the Agent use the same appearance

  Scenario: The desk remains usable at different sizes
    Given a host with no service connection or peripherals
    And the owner can choose any of the five appearances
    When the Shell draws the desk at 1920 by 1280 or 1280 by 776
    Then the Agent stays beside the Overview and a three by two Widget grid
    And each Widget retains its source name, reading or unavailable state, and App entry
    When the user changes page or opens and closes an App
    Then the Overview persists during paging and Back restores the source page
    And the keyboard and touch work while the Remote is unavailable
    When the window narrows to a phone width
    Then the Agent and the full set of Widgets remain reachable without horizontal clipping

  Scenario: Services share a private channel with the native UI
    Given the Shell starts the local service process
    When two requests finish in reverse order while the service pushes a status update
    Then the Shell delivers each result to its caller and the status to the active view
    And it rejects malformed or oversized frames and fails pending requests on disconnect
    And closing the Shell releases the process without replaying mutations

  Scenario: Installed HTML packages have a separate document boundary
    Given a local package passed the Shell verification gate
    When its Widget or App opens in the native desk
    Then only its sandboxed document runs in a system WebView
    And it receives theme values and approved data for its active revision only
    And network access, host APIs, popups and navigation stay blocked
    When the surface closes
    Then the Shell releases the document and the frame identity

  Scenario: Releases contain the correct native executable
    Given the release targets macOS, Windows x64 or Linux arm64
    When the host builds the Shell
    Then its version identifies the selected host and architecture
    And isolated smoke verifies a native window and the local service handshake
    And the build, tests and launchers do not require the old desktop runtime

  Scenario: Verify a package before the service saves its revision
    Given a candidate with a visible document or a controlled script failure
    When the service starts the independent native verifier
    Then the verifier uses an ephemeral system WebView and the same sandbox as installed packages
    And the document has no host bindings, permissions or network access
    And only a successful verdict and a normal child exit permit installation
    And the service terminates a stalled candidate at the deadline

  Scenario: Check typography in a disposable document
    Given a draft has a local preview fixture
    When the preview requests the declared readings in a compact or reference layout
    Then the verifier supplies fixture values only
    And the preview reports text sizes for each appearance

  Scenario: A hidden package has the requested viewport
    Given a 320 by 480 preview on a desktop that does not allocate hidden windows
    When the verifier loads the package
    Then the document measures 320 by 480 CSS pixels
    And mounted packages still track their visible size

  Scenario: Smoke cannot share user data
    Given account settings and an existing user profile
    When a native smoke check starts the local service
    Then the service has a private temporary home without host credentials
    And shutdown removes its temporary files

  Scenario: Smoke rejects an incomplete Shell package
    Given the package catalog cannot read the desktop layout
    When the native smoke check starts the local service
    Then the service exits with an error before it sends ready
    And the window cannot report ODK_SHELL_SMOKE_OK

  Scenario: A provider publishes an update during a read
    Given an active desk with live sources
    When a service sends a display update while the first read is pending
    Then the desk reads the new value once after the first read completes
    And the update never forces a second network request
    And unrelated sources do not refresh

  Scenario: Switch a mounted document from System to Pixel
    Given an installed revision with one granted and one ungranted reading
    When I open the document in MyGo
    Then it can read only the granted value
    When I select Pixel
    Then the same document receives Pixel without a reload
    And its existing draft and the zero corner radius remain visible
    When I close it
    Then the service rejects further use of the frame

  Scenario: Start a native window on a secondary panel
    Given display bounds and a smaller desktop work area
    When I start without kiosk mode
    Then I can move and resize the window inside the work area
    When I select kiosk mode
    Then the Shell fills that panel without hiding the host taskbar
    And the Windows launcher forwards the same command-line switches

  Scenario: Use the installed Node runtime for an isolated session
    Given a version manager selects Node from the login profile
    When the Shell runs its offline check
    Then the service uses the selected executable with a separate home directory
    And the version manager never installs Node in that temporary directory

  Scenario: One smoke session produces one result
    Given an animated Shell with a running smoke check
    When more frames arrive before the capture finishes
    Then the Shell captures a single frame
    And a capture that misses the deadline cannot report success

  Scenario: Capture the first complete offline smoke frame
    Given the isolated service has returned the Shell configuration
    When the first readings and the Personal Agent status arrive in any order
    Then the smoke check waits for the first result from each requested source
    And an unavailable reading or a failed request counts as a result
    And a later refresh does not delay or repeat the capture
    And a disconnect cancels a pending capture
    And the normal desktop can show loading states while requests are pending

  Scenario: The first Personal Agent status request fails
    Given the Shell has requested the initial Personal Agent status
    When the request fails or returns no state
    Then the first smoke frame shows the Personal Agent as unavailable
    But a newer status update takes priority over the failed request

  Scenario: Native palettes are data
    Given a signed selection for a custom appearance
    When the service validates the selected theme
    Then it accepts the declared colors without loading external stylesheets
    And it rejects file paths, scripts and new permissions

  Scenario: A document sends one message per request
    Given a mounted package with an active identity
    When the document submits an incomplete, oversized or concatenated message
    Then the host discards the entire request before it contacts the service
    And a complete message still works on the same page
    And a busy page can resume when another request finishes

  Scenario: An installed Widget only displays readings
    Given the same package content can be checked in a Widget or App
    When the Shell displays the Widget
    Then its fields cannot take keyboard focus
    And the desk owns pointer input and page scrolling above the Widget
    When the owner opens the App page
    Then the App field can take focus and retain an unsent value

  Scenario: A package follows the System color scheme
    Given the native desk uses System
    When a document reads the computed color scheme
    Then it supports the host light and dark appearances
    When the owner selects Pixel
    Then the document uses dark controls on the Pixel surface

  Scenario: Text and icons align in the native desk
    Given a desktop or phone with a normal or enlarged view
    When the owner changes between System, Pixel, Instrument, Border Beam and Liquid Glass
    Then each Widget heading centers its icon beside the visible label
    And Latin and Chinese labels stay level on hosts with different font metrics
    And text and icons share a center in the toolbar, the catalog and weather readings
    And the touch targets and accessible names stay available

  Scenario: A large Chinese briefing keeps its inline icon level on Windows
    Given a Windows desk with a 384-unit Cell and a Chinese briefing
    When each appearance shows an icon before the first character
    Then the icon and the first character share a center within one logical unit
    And the first two characters keep the same baseline at 100%, 125%, 150% and 200% display scales
