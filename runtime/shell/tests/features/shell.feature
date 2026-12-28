Feature: Open DeskOS 跨平台 Display Shell

  Scenario: Pi Sessions opens only through its Home Widget
    Given the default Shell has Home, Desk, Pre-order, and Reading pages
    Then no desktop page mounts the Pi Sessions App
    When the user clicks the Pi Sessions Widget
    Then the App opens inside the desk pane
    And the resident Personal Agent remains usable
    When the user returns from the App
    Then the Shell restores the Home Widget focus

  Scenario: Installed Apps extend the four display pages
    Given the default Shell has four display pages
    When one installed App adds its interactive page
    Then pagination contains five pages and retains the four display page identities
    When the installed App is removed
    Then pagination contains the four display pages again

  Scenario: Desktop placement remains in the recurring Electron gate
    Given the runtime end-to-end gate is run
    When its subprocess checks execute
    Then real sandboxed installed widget placement and live movement must pass
    And lazy message rendering and retained-history checks must pass

  Scenario: Concurrent CM5 deployments keep each source snapshot isolated
    Given multiple development sessions can deploy the shared Shell to CM5
    When their deployments overlap
    Then each deployment uses a unique remote staging directory
    And one session cannot replace another session's staged source before release activation

  Scenario: Shell reads provider quotas through CLIProxyAPI
    Given the CLIProxyAPI management endpoint and key are configured explicitly
    And CLIProxyAPI already stores Codex, Antigravity, and xAI authentication files
    When the shell refreshes native subscription status
    Then the main process lists enabled authentication files without exposing credentials to the renderer
    And it refuses a plaintext remote Management API transport
    And it retrieves Codex windows and reset credits through the authenticated management proxy
    And it retrieves Antigravity grouped model limits and xAI billing limits when their providers return them
    And the Usage App does not render a separate quota-service status instrument
    And the page heading names the task as AI usage and quotas
    And refresh failures appear within the quota results instead of a separate credentials banner
    And the page has no redundant navigation-help action
    And refresh and last-check provenance stay beside the title without creating a second header row
    And each quota card header restores the authentication filename as its single title
    And the plan appears in the card body instead of the title
    And the status instrument does not repeat the OpenCode Go name
    And one unavailable provider does not hide the other provider quotas

  Scenario: Unconfigured CLIProxyAPI status remains honest
    Given no CLIProxyAPI management key is configured
    When the Shell starts
    Then the quota page says OpenCode Go is not configured
    And no quota value is fabricated
    And the shell does not render a platform connection guide

  Scenario: Consecutive HID navigation presses advance consecutive pages
    Given the Display Shell is focused on the first of four pages
    When it receives an ArrowRight key press
    And it receives another ArrowRight key press after the prior navigation completes
    Then it displays the third page

  Scenario: Peripheral icons stay frameless in every theme while Pi keeps its capsule
    Given the Shell renders its State Bar in Instrument, Pixel, Border Beam, and Liquid Glass
    When the peripheral button and the Pi status are both present
    Then the peripheral button has no border, background, shadow, blur, or rounded edge
    And it keeps one reachable 44-pixel touch target for both icons
    And the Pi status keeps its framed capsule in every theme

  Scenario: Shell network status remains concise
    Given the Shell is running
    Then the State Bar shows only a network reachability indicator
    And the indicator draws a wifi glyph while the network is reachable
    And it draws a struck wifi glyph while the network is unreachable
    And it does not render Network connected, OpenCode Go readiness, or Remote Link text
    When the network changes offline then online
    Then the indicator glyph, its accessible name, and the assistive status announcement update accordingly

  Scenario: Today briefs the desk through Personal Agent
    Given the shell starts at 1920 by 1280
    Then Home shows Overview with the current weekday, date, and year
    And Today renders Personal Agent statements with source states and measurement times
    And Today states briefing availability without fixed session-count fallback sentences
    And Today does not claim personal data without source evidence
    And Today remains usable when optional integrations are unavailable

  Scenario: Briefing contributions stay ordered, honest, and withdrawable
    Given the shell is running
    When a plugin contributes briefing parts
    Then the plugin statement store lists them in ascending contribution order
    When a contribution repeats unchanged
    Then the plugin statement store does not notify subscribers
    When a contribution carries empty or malformed parts
    Then the shell drops those parts instead of rendering fabricated text
    When a plugin withdraws its contribution
    Then the plugin statement store no longer lists that statement

  Scenario: CM5 HDMI shell has a responsive Open DeskOS layout
    Given the shell starts at 1920 by 1280
    Then the State Bar and three-column by two-row widget grid are visible
    And the shell exposes Home, Desk, Pre-order, and Reading without a separate User Applications page
    And the Home grid carries the AI usage Widget that opens its App
    And every visible widget states a truthful status before any App opens
    And the widget grid has three columns and two rows
    And the State Bar is large enough for the Pi Sessions running state to be legible
    And the grid remains horizontally contained and vertically scrollable at alternate window sizes

  Scenario: The three-column layout reflows safely in a narrow development window
    Given the shell is resized below the widescreen breakpoint
    When the Home grid is rendered
    Then widgets use the narrow responsive grid instead of overflowing desktop coordinates
    And the State Bar retains its network reachability indicator
    And every widget remains horizontally contained and reachable by vertical scrolling

  Scenario: Every page uses the widget grid footprint
    Given the shell starts at 1920 by 1280
    Then the Home widgets occupy the shared grid footprint
    And the Pi Sessions App opens from its Widget inside the desk pane
    And cards do not use colored top or left edge bars for state

  Scenario: Widgets use a unified signal-capsule information hierarchy
    Given the Home grid displays every built-in Widget
    Then every Widget presents one dominant truthful signal that uses the available card area
    And Widget anatomy may omit generic headers or footers when the signal remains self-explanatory
    And live numerical signals use tabular numerals
    And full-surface state color never replaces a readable text label
    And unavailable capabilities use explicit text instead of decorative empty space
    And decorative charts never imply unavailable data

  Scenario: App pages extend the Widget signal-capsule language
    Given the user opens Pi Sessions or AI usage from its Home Widget
    Then the App surface uses the same radius, border, spacing, typography, and state-color system as Widgets
    And grouped data remains labeled and scannable without nested decorative cards
    And workspace paths, goals, process commands, and status explanations wrap instead of being hidden by ellipsis

  Scenario: Pi Sessions controls remain usable at the minimum portrait size
    Given the shell is resized to 320 by 480
    When the user opens the Pi Sessions Widget
    Then session filters and refresh controls remain inside the App surface
    And each control remains reachable by touch

  Scenario: Every visible Widget and direct App surface is monitored
    Given the shell starts at 1920 by 1280
    Then every Home Widget stays within the shared grid footprint and exposes a state
    And every direct App surface stays within the shared grid footprint
    And no monitored Widget or direct App surface overflows horizontally
    And the standard Electron E2E command runs the Widget and App interior regression suite

  Scenario: CM5 1080P HDMI shell has a balanced widescreen desk instrument layout
    Given the shell starts at 1920 by 1080
    Then the State Bar and three-column by two-row widget grid are visible
    And Pi Sessions remains reachable only through its Home Widget
    And the AI usage App is reachable only from its Home Widget
    And the layout provides balanced card proportions without horizontally stretched rows
    And Overview, Widgets, and Widget Apps provide structured desk instrument views
    And the grid remains horizontally contained and vertically scrollable at alternate window sizes

  Scenario: Display widgets and App pages remain separate surfaces
    Given the Home grid displays registered widgets
    Then every Home widget displays a reading with a native App continuation button
    And the Pi Sessions App opens only from its Home Widget
    And the AI usage App is a full interactive surface opened from its Home Widget
    And App task controls stay inside App surfaces

  Scenario: Pi Sessions Widget opens the session App
    Given the local Pi session scanner reports running, settled, and exited processes
    When the user clicks the Pi Sessions Widget
    Then the App lists reported sessions with workspace, status, and latest goal
    And the session filters and session details remain interactive
    And status filters expose their selected state and session changes are announced
    And an empty scanner result explains that no local Pi sessions were found

  Scenario: OpenCode Go remains an interactive Usage App surface
    Given the OpenCode Go endpoint is unavailable or explicitly configured
    When the user opens the AI usage App from its Home Widget
    Then the page exposes an honest provider state and a refresh action
    And configured usage values are shown only when returned by the provider
    And each usage value has a visible label

  Scenario: CM5 root installation leaves the runtime usable by the kiosk user
    Given the CM5 installer runs as root for the graphical kiosk user
    When it installs Node dependencies and regenerates runtime assets
    Then the runtime tree is owned by the graphical kiosk user
    And dependency installation runs as that user
    And the installer resolves pnpm from the installed Node runtime when it is absent from PATH
    And the kiosk can regenerate its tracked stylesheet without a permission error

  Scenario: CM5 installation continues past unrelated apt index failures
    Given apt has cached package indexes for the required Electron libraries
    When an unrelated configured repository fails during apt-get update
    Then the installer reports the update failure and continues to install required runtime packages
    And installation still fails if the required package installation cannot complete

  Scenario: Kiosk launch hides the pointer and prevents X11 DPMS blanking
    Given the shell starts from the graphical autostart session
    When the kiosk launcher initializes
    Then it hides the X11 pointer before starting Electron
    And it disables X11 screen-saver and DPMS blanking before starting Electron
    And an idle HDMI panel remains powered while the shell is running

  Scenario: CM5 shell enables hardware GPU acceleration with configurable software fallback
    Given the CM5 kiosk launcher initializes
    When hardware acceleration is enabled by default
    Then the kiosk launcher does not force software OpenGL
    And the main process configures Chromium to ignore the GPU blocklist and enable GPU rasterization
    And setting ODK_DISABLE_GPU or LIBGL_ALWAYS_SOFTWARE to 1 forces software rendering fallback

  Scenario: The desk surface never depends on peripheral gates
    Given the ESP32-P4 camera or the Remote Control is disconnected
    When the Shell starts
    Then Overview, Home, Widget Apps, direct touch, and keyboard navigation remain available
    And no peripheral integration gates the shell

  Scenario: ESP32-P4 SC2336 camera sub-device connects as a generic webcam over USB
    Given an ESP32-P4 sub-device runs the SC2336 camera firmware
    And the sub-device captures video over 2-lane MIPI CSI-2 with SCCB control
    When the ESP32-P4 connects to the CM5 Linux host over USB
    Then the CM5 sees a standard UVC MJPEG camera and a standard USB audio microphone
    And no face recognition, expression, identity, or emotion data is produced or consumed
    And the sub-device has its own hardware acceptance path and does not block the Shell


  Scenario: Shell keeps the built-in App intent seam available
    Given a status action or built-in view requests an App continuation
    When the user opens that App
    Then the UI emits an open-app intent through preload
    And the main-process built-in view endpoint and renderer runtime handle the intent
    And the App makes its covered pages inert and exposes a tabbable return control
    And the resident Agent and State Bar remain usable
    And the bottom handle returns Widget Apps to their source page and route
    And other App entry points retain Back and Escape

  Scenario: Shell keeps the renderer sandboxed
    Given the shell is loaded
    Then the renderer has no filesystem or Node API
    And OpenCode Go credentials are never exposed through preload
    And the Content Security Policy allows only local renderer assets

  Scenario: USB remote navigation is bounded
    Given the Remote Bridge is connected to the focused shell
    When the remote sends previous or next navigation
    Then the shell changes only to an adjacent page
    And first and last page boundaries remain fixed
    And Remote Link navigation remains independent from OpenCode Go status

  Scenario: Remote Touchpad leaves display pages in bounded paging mode
    Given the focused shell is on a non-interactive Today or Home page
    When the Remote Touchpad sends up, down, primary, or secondary input
    Then the current page remains unchanged
    When it sends left or right input
    Then the shell requests only the adjacent bounded page

  Scenario: Remote control receives a contextual control strip state
    Given the focused shell is on a display browsing page
    Then Remote State Feedback declares browse mode with Previous and Next controls
    Given the focused shell is on an App browsing page
    Then Remote State Feedback also declares a Select control for entering App Focus Mode
    When the shell enters App Focus Mode
    Then Remote State Feedback declares focus mode with directional and Select controls
    And Back remains available in both modes

  Scenario: Remote Touchpad enters App Focus Mode only after selection
    Given the focused Shell is on an interactive App page in browsing mode
    When the Remote Touchpad sends left or right input
    Then the shell changes only to the adjacent bounded page
    And it does not move an App control focus
    When it sends primary input
    Then the shell enters App Focus Mode at that App's initial focus target
    When it sends a direction
    Then focus moves only among that App's visible enabled controls
    And the displayed page remains unchanged
    When it sends secondary input to a control without a Secondary Action
    Then the App remains unchanged

  Scenario: Remote Back exits App Focus Mode
    Given the focused shell is in App Focus Mode
    When the user taps the persistent Back target on the Remote Touchpad
    Then the shell returns to browsing mode on the same App page
    And left and right input again requests bounded paging

  Scenario: App interaction cannot start pager dragging
    Given the focused shell is on an interactive App page
    When the user touches or uses a control inside that App
    Then the pager transform remains at that App page
    And the App remains responsive to its own interaction

  Scenario: Pager always settles to a whole page after interrupted input
    Given the focused shell begins a page swipe
    When that pointer is cancelled, lost, or a remote page command arrives before release
    Then the pager settles on its current whole page
    And a later page command moves exactly one adjacent page
    And the track transform never remains between pages

  Scenario: The Remote Touchpad always offers Back
    Given the focused shell is in App Focus Mode
    When the user taps the persistent Back target on the Remote Touchpad
    Then App Focus Mode ends without changing the current page
    And a second Back target tap leaves the browsing page unchanged

  Scenario: Remote Touchpad establishes App Initial Focus
    Given the focused shell enters an App page
    Then focus uses that App's declared initial target when available
    But otherwise focus uses its first visible enabled interactive control

  Scenario: Renderer UI is English-only
    Given the Shell is loaded
    Then all visible Today, Home, Pi Sessions, Usage, dialog, status, and service copy is English
    And built-in view catalog names are English
    And interactive controls and page indicators have English accessible labels
    And no Chinese characters appear in renderer UI source, catalog values, or end-to-end expectations
    And read-only ride sandbox notices use English copy
    And internal ride requests retain their exact owner-channel protocol text

  Scenario: CM5 activates only a verified staged Open DeskOS release
    Given a known-good Open DeskOS release is active
    And a complete candidate release is staged outside the active release path
    When the CM5 updater preflights and activates the candidate
    Then it atomically selects the candidate as active
    And it retains the previous release as the rollback candidate
    And it restarts only Open DeskOS-owned services after activation

  Scenario: CM5 retains a usable release after an update failure
    Given a known-good Open DeskOS release is active
    When a candidate release fails preflight or post-activation smoke verification
    Then the failed candidate is not left active
    And the known-good release remains or is restored as active
    And the update result reports the factual failure reason

  Scenario: CM5 runtime migrations are user-scoped and retry-safe
    Given an Open DeskOS migration has not completed for the kiosk user
    When the migration is retried after interruption
    Then it changes only Open DeskOS-owned state exactly once
    And it records completion only after the state is valid
    And base migration does not enable optional vision or Remote hardware

  Scenario: Built-in composition keeps display widgets and App surfaces separate
    Given a candidate runtime contains its built-in plugins and desktop layout
    When release preflight validates the composition contract
    Then every plugin has a unique supported identity, kind, and lifecycle
    And every layout entry references a compatible plugin surface
    And display grid tiles use Shell-owned continuation buttons to open Apps
    And no System App or bottom Peek surface is registered
    And interactive App pages remain repository-controlled
    But no third-party plugin or theme code is loaded

  Scenario: Built-in composition accepts only fixed visible plugin kinds
    Given a candidate runtime contains its locally packaged built-in plugins
    When release preflight validates the composition contract
    Then it accepts only tile, page, status, and app plugins with schema version 1
    And it rejects unsupported kinds and invalid tile or status declarations
    And no generic plugin backend RPC or automatic widget placement is available


  Scenario: State Bar keeps navigation concise without a bottom Peek
    Given the Display Shell is running with available or unavailable provider and Remote Link state
    When the user looks at the State Bar
    Then it shows its network reachability indicator without provider or Remote Link text
    And no bottom Peek container is rendered

  Scenario: CM5 acceptance identifies release and hardware evidence separately
    Given an Open DeskOS release is installed on a CM5
    When the acceptance command runs
    Then it emits one JSON report for release, migration, kiosk, service, smoke, display, and touch evidence
    And unavailable hardware checks are not reported as accepted
    And host validation does not claim CM5 hardware acceptance

  Scenario: A broken widget cannot take down the shell
    Given a Home grid widget whose mount throws
    When the shell composes the desktop
    Then every other declared page and widget is still built
    And the broken tile shows a truthful error state instead of stale partial markup
    And a widget whose unmount throws does not break teardown

  Scenario: One widget's tick error does not starve the shared tick
    Given a mounted widget whose tick callback throws
    When the shared one-second tick fires
    Then the remaining tick subscribers still receive the tick
    And the shell keeps ticking on the next second

  Scenario: Selected plugins can be disabled by a launch parameter
    Given ODK_DISABLED_PLUGINS lists one tile, one status, and one page plugin id
    When the shell starts
    Then the listed tile is absent from its grid while every other declared widget still mounts
    And the listed status plugin leaves its slot empty without blocking the other slot
    And the listed page plugin is skipped and pagination counts only the built pages
    And plugin ids that are not declared are ignored
    And with no parameter set the shell builds the full declared layout

  Scenario: Holdings tile shows the day ratio or an honest state
    Given the futu-poller service is declared
    When the Reading page mounts the Holdings tile
    Then a live snapshot renders the signed day ratio with Today as its detail
    And a missing service renders Not configured without numbers
    And a missing trade unlock renders Trade unlock needed without numbers
    And a failed poll renders Holdings unavailable without numbers

  Scenario: Shared service selection reaches Shell consumers
    Given a replacement Camera or Quota service is registered before Shell consumers mount
    When consumers read the named service and the shared refresh timer runs
    Then both use the registered implementation
    And the default provider does not receive replacement refresh requests
    And a failed refresh does not stop other shared services
    And removal prevents further scheduled refresh requests

    And other hosts retain their existing rendering selection
    And the first comparison waits for the requested viewport, scale, and fonts
    And replacement and recovery use the same measurement inputs

  Scenario: Service names identify one selected implementation
    Given a shared service has a complete identifier and a short name
    When a replacement is registered through either name
    Then both names and the named consumer property select that replacement
    And removal through either name removes that selection
    And the service inventory contains each complete identifier once

  Scenario: Shared Tick resources stop with their last consumer
    Given multiple plugins use the shared Tick service
    When one plugin releases its subscription
    Then remaining consumers continue to receive Ticks
    When the final consumer releases its subscription
    Then the shared interval stops and sends no further refresh requests
    And retained interval callbacks remain inactive after a new consumer subscribes
    And releasing the final consumer during a Tick prevents that Tick from refreshing services

  Scenario: Shared subscriptions retain separate plugin ownership
    Given two plugins subscribe to a shared service with the same callback
    When the service publishes a new value
    Then each subscription receives the value
    When one plugin releases its subscription
    Then the other subscription continues to receive values
    And repeated old cleanup cannot remove a later subscription using that callback

  Scenario: Failed initial subscription replay releases its registration
    Given a plugin subscribes to a service that propagates initial callback errors
    When its initial callback throws
    Then subscription creation reports the same error
    And later service updates do not call the failed subscription
    And existing peer subscriptions continue to receive updates

  Scenario: Selected shared services own their upstream listeners
    Given default Home Briefing, Remote Link, connection, and gamepad services are registered
    When another implementation replaces a default service
    Then the default service releases its upstream listeners
    And retained callbacks and pending responses cannot change its readings
    When the original implementation is restored
    Then it acquires one new set of listeners
    And only current callbacks can update its readings
    And Home Briefing reads the current Personal Agent status
    And repeated selection does not acquire duplicate listeners
    And restored services read current input state after changes during replacement
    And failed listener release retains ownership for a later retry
    And synchronous selection during restoration releases the newly acquired listeners

  Scenario: Escape remains available for other App entry points
    Given a non-Widget entry has opened an App
    When the user focuses the bottom handle and presses Escape
    Then the App closes and restores its source focus

  Scenario: The command menu opens from the text field only
    Given the composer is available without model authentication
    When the owner inspects the input row
    Then no command button sits in the composer
    And no separate command dropdown sits outside the composer
    And compact reply views retain a scrollable conversation

  Scenario: Typing a slash opens and filters the command menu
    Given the composer shows the text field with an empty draft
    When the owner types / as the first character
    Then /login, /model, and /thinking appear above the composer
    And the text field keeps focus and the / draft
    When the owner types mo after the slash
    Then only /model remains in the menu
    When the owner presses Escape
    Then the menu closes and the draft stays editable

  Scenario: A slash query that matches no command stays ordinary text
    Given the composer shows the text field
    When the owner types a slash query with no matching command
    Then the menu states that no command matches
    And the draft remains ordinary text that the owner can send
    When a slash appears after ordinary text or a space
    Then no command menu opens

  Scenario: Selecting a command opens its native Pi control
    Given the command menu is open
    When the owner selects /model with touch or the keyboard
    Then the labelled native Model control opens
    And the slash query leaves the draft
    And the menu closes without adding a message to the conversation
    And Escape closes the panel and returns focus to the composer
    And authentication secrets never enter the conversation

  Scenario: An ordinary draft never opens the command menu
    Given the composer holds an unfinished ordinary draft
    When the owner types text or uses another control
    Then no command menu opens
    And the unfinished draft remains
    When the owner starts a fresh draft with /
    Then /login, /model, and /thinking appear

  Scenario: The native Pi choice field keeps the Shell surface
    Given the owner opens /thinking from the command menu
    When the owner inspects the Thinking level control
    Then the choice field carries no browser dropdown arrow
    And its options are readable and keep a 44-pixel target
    And focus keeps the shared outline

  Scenario: Shared smoke requires a complete result from a successful process
    Given the Shell reports a smoke result for a configured window size
    When the acceptance script checks the result
    Then only a successful exit and a valid JSON success with integer dimensions pass
    And each dimension must be within one pixel of the requested size
    And the shared check uses the same tolerance as the Shell
    And the script removes the temporary result directory after success or failure

  Scenario: Shared smoke preserves the canonical generated stylesheet
    Given the Shell package and shared smoke use the same renderer sources
    When either existing entry generates the UnoCSS stylesheet
    Then both exclude the generated Liquid Glass and Onee SDK bundles
    And both produce byte-identical styles with the same extraction options
    And shared smoke retains its host launcher and default and narrow size checks
