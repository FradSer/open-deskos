Feature: Built-in App interiors

  Scenario: Widget continuations retain their source material
    Given a display-only Widget opens its App in the desk pane
    Then the outer App card uses the same background, shadow, border, and corner radius
    And Liquid Glass uses the same SDK material or accessibility fallback
    And App controls retain their focus and recovery behavior

  Scenario: WeRead continues its reading design inside the App
    Given a highlight has a title, author, mark date, and cover
    When its Widget opens the WeRead App
    Then the excerpt and bottom book row retain their visual hierarchy and typography
    And book metadata remains legible on the Windows handheld
    And non-three-by-four covers retain their original aspect ratio on both surfaces
    And the App fits its excerpt to its own available reading area
    And its title, author, and mark date respond to the App width
    And the App has no Refresh button or reserved header space
    And clicking the App refreshes the highlight once without overlapping requests
    And Enter or Space can refresh the focused App
    And selecting text or changing reading pages does not refresh it
    And source recovery instructions describe clicking the reading

  Scenario: An expanded WeRead App grows its excerpt independently
    Given a narrow layout shows WeRead in a compact fallback card
    When that Widget opens an expanded App
    Then the App chooses the largest excerpt size that fits its own reading lane
    And its primary text stays at least 24 pixels
    And longer readings use fixed pages instead of shrinking below that floor
    And an App without a mounted Widget uses the same fitting rule

  Scenario: Existing Renderer replacement preserves built-in views
    Given Pomodoro, Year progress, and Built-in views use registered App surfaces
    When independent definitions replace them through the existing Renderer controller
    Then opening each App retains its title, semantic interior, and behavior
    And local date, minute, and year changes retain their existing readings
    And search, unavailable catalog, and Reload retain their existing results
    And Back releases view subscriptions and returns to the same desktop
    And restoring defaults retains the same behavior

  Scenario: Built-in views expose a coherent semantic interior
    Given a user opens a built-in Pomodoro, Year progress, or AI usage view
    Then the App retains its runtime surface
    And its title is inside an App surface header with an App surface heading
    And explanatory copy uses the App detail anatomy
    And truthful live or pending information uses the runtime value or runtime state anatomy
    And Pomodoro provides a countdown timer with interactive controls
    And the AI usage view hosts the shared quota card with its refresh and quota grid

  Scenario: Pomodoro provides interactive timer controls
    Given a user opens the built-in Pomodoro view
    When the App is mounted
    Then it exposes a countdown dial with Start and Pause controls
    And the full countdown fits on one line inside the dial
    And the App dial stays circular in Pixel to match the Widget
    And activating Start begins the countdown timer
    And activating Pause pauses the countdown timer

  Scenario: Choose the duration of an idle Pomodoro session
    Given a new Pomodoro session defaults to 25 minutes
    When the user selects 15 or 45 minutes before starting
    Then the App and Widget show the selected countdown
    And running, paused, and completed sessions keep their duration
    And reopening the App keeps the same session and selected duration
    And Reset returns to the selected duration and enables the selector

  Scenario: Default and independent Pomodoro sessions retain their public behavior
    Given a default or independent Pomodoro App has a running session
    When the shared Tick advances or the App closes and reopens
    Then its countdown retains the original completion time
    And repeating Start cannot extend that time
    And the Start App action begins a new focus session after completion without an intervening Tick
    And unsupported actions return false without changing the session
    And closing the view releases its controls and subscription

  Scenario: Follow a four-round Pomodoro cycle
    Given the user starts a Pomodoro focus countdown
    When a focus countdown completes
    Then the App counts the round once and waits for the user
    And the next break is 5 minutes after rounds one to three and 15 minutes after round four
    And selecting Pause just after expiry does not start the break
    When the user starts or pauses a break
    Then the Widget shows the same phase and countdown
    When the break ends or the user skips it
    Then the user can continue with the next focus countdown
    And a new cycle starts after four completed focus rounds

  Scenario: Review completed focus time in the current Shell run
    Given a focus countdown completes while the Pomodoro App is closed
    When the user reopens the App
    Then the App shows the completed focus time and block count
    And Reset preserves those totals and discards unfinished time

  Scenario: The Pomodoro Widget reads the current App session
    Given the Pomodoro App has started a session
    When the user returns to Home
    Then the display-only Widget shows the current App timer and its state
    And an idle session states no Ready label
    And the Widget reads the same session after the App closes
    And releasing the Widget removes its reading subscription
    And its neutral reading does not claim that the session has not started

  Scenario: Built-in view search has a visible accessible label
    Given a user opens Built-in views
    Then the App retains its runtime surface and App surface header
    And the search input has a visible Search built-in views label associated with it
    And the search input and results use the shared App search and App list anatomy
    And loading and error status remain announced to assistive technology

  Scenario: Closed catalog views ignore late responses
    Given Built-in views has a pending catalog request
    When the user closes the App and opens it again
    Then the reopened view uses its own catalog request
    And late success or failure cannot update the closed view
    And retained search and Reload handlers cannot update the closed view

  Scenario: Trusted external entries preserve built-in App views
    Given independent App entries are linked through the development CLI
    When the existing Renderer loader selects Pomodoro, Year progress, and Built-in views
    Then each selected entry executes through the public App platform
    And the same behavior scenarios pass for default, external, and restored views
    And an entry with changed Year behavior fails the shared comparison
    And shutdown removes the development discovery handler

  Scenario: Signed external entries preserve built-in App views
    Given signed independent App entries are installed through the native CLI with explicit publisher trust
    When the existing verified asset loader selects Pomodoro, Year progress, and Built-in views
    Then the shared behavior and keyboard scenarios pass for default, signed, and restored views
    And a signed entry with changed Year behavior fails the shared comparison
    And shutdown removes discovery and the signed asset protocol

  Scenario: Built-in replacements preserve pane keyboard behavior
    Given a desktop navigation control has focus
    When the public App platform opens a default, independent, or restored built-in view
    Then Back receives initial focus
    And Tab and Shift-Tab can reach the Agent and State Bar
    And keyboard text input filters Built-in views
    And Enter activates the available Reload button
    And Escape closes the App and restores the original control focus

  Scenario: Signed built-in App revisions preserve behavior
    Given signed Pomodoro, Year progress, and Built-in views entries are selected at version two
    And all App sessions are closed between replacement phases
    When the native CLI updates their selection to version three
    And the existing loader replaces their closed views in the same document
    Then executing entry versions identify version three
    And the shared reading, search, late-response, Back, and keyboard scenarios match the default views
    When the native CLI rolls their selection back to version two
    Then the same scenarios still match
    And each selection operation preserves the other plugin preferences
    And restoring defaults retains the saved signed selections

  Scenario: Production Main preserves selected built-in App consumers
    Given all Main plugins run with controlled external inputs
    When production startup selects signed Pomodoro, Year progress, and Built-in views entries
    Then their public App readings match the default implementation
    And authenticated restoration and activation preserve those readings in the same document
    And Main ports, desktop nodes, and saved selections remain unchanged
    And an incorrect signed Year reading fails the same consumer check
    And a missing Year definition fails the default fallback guard
    And shutdown removes Main handlers and the native asset protocol

  Scenario: Selected built-in App controls retain keyboard focus presentation
    Given a default, selected, updated, rolled-back, or restored built-in view is open
    When keyboard navigation focuses Back, catalog search, or Reload
    Then Instrument, Pixel, and Border Beam retain a visible computed focus marker
    And the focused control remains inside the viewport
    And selected views preserve the default focus styles and control dimensions
    And removing the Back focus marker fails the same check

  Scenario: An open App keeps the Page Controller and Agent reachable
    Given an App is open in the left pane
    When keyboard focus moves back from Back
    Then it reaches the active page control
    When focus moves forward through the App controls
    Then it reaches Personal Agent in the right pane

  Scenario: Hidden App view comparisons retain declared rendering inputs
    Given a hidden host window has different native bounds or display scaling
    When the fixture prepares its App document
    Then its renderer viewport is 1920 by 1280 at unit scale before interaction
    And offscreen rendering supplies frames without showing the window
    And Linux uses isolated software rendering
    And readings, focus, pointer, keyboard, recovery, and deadline assertions remain required

  Scenario: Repeated browser keys retain native event receipts
    Given catalog search contains seven characters
    When the fixture sends seven Backspace key pairs in one batch
    Then every key-up event is observed before the next assertion
    And the native input path clears the search
    And the temporary key observer is removed after the complete batch

  Scenario: Signed App acceptance has a bounded budget for its complete workload
    Given signed acceptance includes five App phases and ten revision commands
    When the signed fixture runs
    Then its complete workflow has a 60 second watchdog
    And its child process has a 65 second deadline
    And its parent test has a 90 second deadline including package preparation
    And other loading modes retain their 30, 35, and 45 second deadlines
    And each readiness check retains its two second deadline
    And each revision command retains its ten second deadline


  Scenario: A negative fixture requires its own failure exit
    Given a controlled invalid replacement reports its expected guard failure
    When its process exits with code one and no signal
    Then the negative fixture can accept that rejection
    When a watchdog or signal terminates that process
    Then the negative fixture refuses the result even if its error text matches

  Scenario: Reading Apps explain recoverable source failures
    Given Weather or WeRead needs setup or authorization
    When its Widget opens the App
    Then the App explains the required source connection or authorization
    And Weather retains Refresh while WeRead offers click-to-refresh
    And raw source state identifiers do not replace recovery instructions
    And malformed live readings are not presented as current values

  Scenario: Year details use calendar days
    Given the local year includes February 29
    When Year progress renders
    Then its progress meter retains the elapsed local-year ratio
    And completed days and remaining days include leap day
    And the values reset when the new local year starts

  # Source: the existing bounded highlight IPC, including its availability state.
  # Identity and entry: odk.app.weread from the Reading Widget.
  # Layout: shared card, existing type floors, four themes, and fixed reading pages.
  # Lifecycle: scoped observers and ticks; release rejects late source responses.
  # Recovery: click the reading; the existing return handle restores Widget focus.
  # Evidence: settled fonts, character bounds, native input, and compact layouts.

  Scenario: WeRead uses reading pages without scrolling text
    Given the WeRead App displays a complete highlight and book details
    When English or Chinese text exceeds the available reading area
    Then no text region or App ancestor permits scrolling
    And reading pages preserve every source character at readable sizes
    And Previous and Next have named targets of at least 44 pixels
    And PageDown, PageUp, Home, and End navigate reading pages
    And pagination never refreshes the source or closes the App
    And clicks, touch, and Enter retain source refresh
    And resizing, settled fonts, and theme changes update page geometry
    And loading, stale, authorization, empty, and error notices remain visible
    And the bottom return handle remains available
    And compact WeRead uses the screen below the State Bar for reading
    And background Agent controls cannot receive hidden keyboard focus
    And return restores the resident Agent and source Widget

  Scenario: Open a filtered view and return to the catalog
    Given Built-in views shows results for a search
    When the user activates a result with the keyboard
    Then the Shell opens that App through the normal App lifecycle
    When the user returns from that App
    Then Built-in views restores the search and matching results

  Scenario: Keep time-based App actions and readings accurate
    Given the Pomodoro timer has no paused countdown
    When a caller asks to resume it
    Then no countdown starts
    Given Year progress remains on the same calendar date
    When the clock advances within that date
    Then the meter advances without rewriting the date labels

  Scenario: Weather refresh respects the source cache between owner requests
    Given the Weather App has completed its initial provider refresh
    When the next periodic check runs
    Then the App reads through the source cache
    When the owner selects Refresh
    Then the App requests a provider refresh

  Scenario: Hydra reports moisture age separately from pump activity
    Given a current pump reading and a retained moisture reading
    When the Hydra App renders the plant
    Then it identifies the moisture reading as stale
    And it shows Watering only while the controller is connected and the pump reading is current

  Scenario: WeRead keeps a highlight with an unusable cover
    Given a highlight has a malformed or undecodable cover
    When the WeRead App renders the highlight
    Then the excerpt and book details remain visible
    And the failed cover uses no space
