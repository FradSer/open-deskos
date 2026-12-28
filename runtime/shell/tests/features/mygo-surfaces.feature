Feature: Native built-in views

  Scenario Outline: Open each built-in view and return to the desk
    Given a desk with a <theme> theme and synthetic readings
    When I open each built-in view on a phone, handheld or desktop
    Then each view has a visible Back control
    And I can return to the desk without a rendering error

    Examples:
      | theme        |
      | system       |
      | pixel        |
      | instrument   |
      | border-beam  |
      | liquid-glass |

  Scenario: Show soil freshness separately from the pump state
    Given a Hydra node with a current pump signal and an old soil reading
    When I open Hydra plants
    Then I see the stale soil reading and the active pump
    When the controller loses its link
    Then I see a stale reading without a watering indicator

  Scenario: Search holdings across provider updates
    Given mixed currencies and a stale account
    When I filter the positions by name and new prices arrive
    Then the filter still applies to the new positions
    And the view omits quantities and the combined return

  Scenario: Distinguish exhausted, unknown and unavailable quotas
    Given quota records for Codex Pro, Antigravity and an unavailable account
    When I open AI usage and quotas
    Then a zero weekly balance remains visible
    And the view omits the Codex Pro short window and raw provider errors
    And the missing Antigravity window stays unknown

  Scenario: Keep dated forecasts and valid zero temperatures
    Given a previous weather reading of zero degrees with one dated forecast
    When I open Weather
    Then I see the stale state, temperature and forecast date
    When the provider has only the daily range
    Then I still see the daily range

  Scenario: Handle delayed refreshes
    Given a weather request in progress
    When two explicit refresh requests arrive
    Then one forced request follows the first response
    When the service disconnects before the forced response arrives
    Then the late response cannot restore the old reading

  Scenario: Read an excerpt without its cover
    Given a WeRead excerpt with a malformed cover
    When I open WeRead
    Then the excerpt and book title remain visible

  Scenario: Finish four focus sessions
    Given a running Pomodoro timer
    When I pause, resume and complete four focus sessions
    Then each completed session counts once
    And the next phase is a long break
    And a new cycle starts at round one

  Scenario: Honor calendar boundaries
    Given a leap year
    When the clock passes midnight on the last day of the year
    Then Year progress resets to the first day of the new year

  Scenario: Observe the current session
    Given live processes and saved histories
    When I switch sessions while the previous events are loading
    Then the new session cannot show events for the old one
    And saved histories do not count as live processes

  Scenario: Keep one app in the foreground during a failed transition
    Given a pending app launch
    When another launch arrives and the first request fails
    Then the desk remains available for a retry
    When closing the current app fails
    Then the app remains visible until I close it successfully

  Scenario: Keep the account and quota together
    Given two available accounts and one failed account
    When the desk rotates the visible quota
    Then its account name and percentage change together
    And a change to the provider order preserves the account
    And reduced motion or a hidden window pauses rotation

  Scenario: Browse the current built-in catalog
    Given the service supplies a list of installed built-in views
    When the service omits a removed view
    Then the list excludes the removed view
    When I search for a view and open it
    Then Back restores the query and the catalog
    And a second Back restores the page where I started
    When the catalog fails to load
    Then Reload queries the service again
    And a late response cannot undo a more recent refresh

  Scenario: Fit the Overview above a single column
    Given a narrow window with a date and briefing
    When the grid shows a single column
    Then the compact date and the first Widget are visible together
    And assistive technology can still read the full date
    When the window becomes wide
    Then the full date is visible again

  Scenario: Use larger text in a narrow window
    Given a 320 DIP window with the Pixel theme and larger text
    When I open Pomodoro
    Then each focus duration fits inside the panel and remains selectable
    When I open AI usage and quotas
    Then the full heading and refresh button fit inside the panel

  Scenario: Read a running session while new events arrive
    Given the latest events include tool results with identities and older events without them
    When I open the session
    Then tool status follows its recorded identity or the order of anonymous calls
    And surplus results at the beginning of the visible history cannot complete a later call
    And a result next to its matching call shares its title
    When I scroll up and new events arrive
    Then the visible history stays at the reading position
    When I return to the bottom
    Then the next update follows the newest event

  Scenario: Recover a failed installed App list
    Given an installed App is visible
    When the service fails to list packages or returns an invalid list
    Then the current App remains mounted
    And the desk marks the list as stale and offers a refresh
    When I refresh and the service returns a valid empty list
    Then the desk removes the App and the warning
    And a late response cannot restore the old list

  Scenario: Explain a Widget placement error
    Given a built-in tile occupies a Widget's cell or the desk has no free cells
    When I inspect the desk or the list of built-in views
    Then I can read each affected Widget name and the reason it could not appear
    And the Shell tells me how to move or remove the Widget
    When a later list places the Widget successfully
    Then the warning clears and the Widget appears
