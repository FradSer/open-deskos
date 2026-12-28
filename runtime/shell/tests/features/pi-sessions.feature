Feature: Local Pi Sessions Monitoring

  Scenario: Independent Pi sources preserve reporting provenance without control authority
    Given default, linked, or signed independent Pi sources publish session readings
    When a reported source claims control and supplies a long machine name
    Then each reading keeps the bounded machine name and report_only control
    And missing provenance remains null and private control attribution stays omitted
    And update, rollback, removal, and default restoration preserve that same projection

  Scenario: Shell detects and exposes local Pi sessions
    Given local Pi session metadata directories exist in the agent state
    When the shell queries active Pi sessions
    Then it identifies running, settled, and exited sessions by checking process liveness
    And it returns session IDs, working directory paths, latest goals, and modified files
    And sessions are sorted by latest activity time

  Scenario: Pi Sessions widget displays glanceable live session status without controls
    Given the Home grid displays the Pi Sessions widget
    When active Pi sessions are running locally
    Then the widget displays the number of running sessions and an active status badge
    And the widget is non-interactive and does not open an App on click

  Scenario: Shell ignores live Pi processes without session metadata
    Given a running direct or supported-wrapper `pi` process is visible to the local process table
    And no matching session metadata exists for its PID
    When the shell queries active Pi sessions
    Then it excludes the process from the session list instead of inventing a session
    And it reports the unmatched process only as a hidden-worker count for diagnostics

  Scenario: Shell merges process facts into a matching metadata record
    Given a live Pi process and session metadata share the same PID
    When the shell queries active Pi sessions
    Then it returns one record for that PID
    And it keeps the session goal and modified files while filling missing process facts

  Scenario: Shell preserves complete facts across duplicate metadata files
    Given duplicate metadata files describe one Pi session at different update times
    And the newer file omits a previously known workspace or command
    When the shell queries active Pi sessions
    Then it keeps the newer session state and activity timestamp
    And it retains the older non-empty facts instead of inventing replacements

  Scenario: Shell refuses to merge indistinguishable live PID metadata
    Given two live Pi metadata records share one PID and have near-identical start times
    When the shell queries active Pi sessions
    Then it does not choose one metadata record arbitrarily
    And the ambiguous metadata records remain historical rather than being marked as the live process
    And no synthetic process session is created for the live PID

  Scenario: Shell hides Pi worker processes spawned by another live Pi session
    Given a live Pi process whose parent process is also a live Pi session
    When the shell queries active Pi sessions
    Then the worker process never appears as its own session
    And only metadata-registered session leaders are listed

  Scenario: The board stays a board when the filter matches nothing
    Given no session matches the active Session Filter
    When the page renders
    Then the lanes that filter selects are still on the board, each stating a count of zero
    And the page states that no session matches the filter
    And choosing another filter removes the lanes that filter does not select

  Scenario: The Session Overview board keeps its lanes in one row at the desk's own width
    Given the Session Overview shows sessions in three Pi states
    When the compatibility Page renders at the CM5 reference size of 1920 by 1280
    Then the three lanes sit in one row
    And every lane stays wide enough for a readable card
    And no lane is pushed sideways out of the surface
    And the third lane is not moved to a second row, which read as a stacked list rather than a board

  Scenario: The Session Filter sits on the page title's line
    Given the Session Overview is the visible view
    When the page renders
    Then the filter tabs and the page title share one line
    And the tabs' reading line is level with the title's
    And the tabs keep a touch height rather than being shrunk to fit

  Scenario: Pi Sessions App page arranges sessions as a board of state lanes
    Given the user navigates to the Pi Sessions page
    When sessions are loaded from the local agent state
    Then the board shows the states the active Session Filter selects, which starts as live only
    And every state in that set owns one lane, ordered Working, Idle, Exited
    And a lane whose state has no matching session is still on the board, heading its state with a count of zero
    And each lane heading names its state and how many sessions it holds
    And each session is one card inside its lane, showing its Pi state, goal, directory, and activity without raw PID or field label prefixes
    And no card carries secondary modified file badges
    And a card's goal keeps the lines the person wrote, up to four, and states an ellipsis when it has more
    And a card's activity stays a single short line rather than growing with its body
    And the Session Filter is the only control in the title row, and the Session Detail carries none
    And the title row carries no session count, source, or driven-by description under it
    And the page offers no manual refresh control

  Scenario: The Session Overview board shows several sessions at once
    Given the Session Overview lists more than one live session
    When the board renders at the desk width
    Then the lanes sit side by side in one row
    And every card stays inside its own lane's bounds
    And at least six cards are fully inside the page viewport without scrolling the page

  Scenario: Directional input crosses lanes and moves inside one lane
    Given the Session Overview board is the current view in App Focus Mode
    When left or right input arrives
    Then the focus moves to the neighbouring lane's card at the same position
    When up or down input arrives
    Then the focus moves one card inside the current lane
    And focus stops at the lane's first or last card instead of leaving the board

  Scenario: The status filter tabs share the Pi Sessions title row
    Given the user opens the Pi Sessions page
    When the live session list is the current view
    Then the five status filter tabs sit in the page title row at its trailing edge
    And no session count, source, or driven-by description is carried under the title
    And the tabs share that edge without displacing, wrapping or clipping the page title
    And choosing a session hides the tabs and states its elapsed time on the same trailing edge
    And the tabs keep their inset segmented track, 44 pixel targets, and readable labels at every width

  Scenario: The Pi Sessions page states each condition once
    Given the user opens the Pi Sessions page
    When the scan has not answered yet
    Then the title row states that Pi sessions are loading
    And the list shows Pi's own working indicator without repeating that sentence
    When the scan reports its source unavailable
    Then the title row names the source and that it retries automatically
    And the list states no second sentence
    When the scan answers and the active filter matches no session
    Then the list states which filter matched nothing

  Scenario: The Session Detail states the model activity once
    Given a session reports no model activity
    When that session becomes the Session Detail
    Then the title states its Pi state and the detail does not repeat that state
    And a working session still states what it is doing

  Scenario: Pi Sessions widget never claims a scan it has not read
    Given the widget is mounted before its first scan resolves
    Then it shows a neutral pre-scan indicator
    And it claims no workspace, session or Pi state
    When the scan reports its source unavailable
    Then the widget names that source and that it retries automatically

  Scenario: Pi Sessions live list reflows inside a narrow App page
    Given the user opens Pi Sessions in a narrow portrait window
    When the live session list renders
    Then the lanes stack in one column without horizontal clipping
    And every card stays inside the App surface at a readable width
    And the page has no filter control to clip

  Scenario: Pi Sessions status bar indicator provides system-level glanceability
    Given the status plugin for Pi Sessions is registered
    When active Pi sessions are running locally
    Then the status bar displays the running count with an active indicator
    And selecting the status bar indicator navigates to the Pi Sessions page

  Scenario: Pi Sessions widget prioritizes primary numeral over supporting description
    Given the Pi Sessions widget is mounted on the Home grid
    When session state is displayed across themes
    Then the running count is the dominant visual numeral
    And the supporting source or workspace description text uses compact legible type
    And an idle widget states the freshest live session's goal when Pi reports one instead of only its count

  Scenario: Pi Sessions fullscreen App renders a compact session list
    Given multiple sessions are rendered in the Pi Sessions live list
    When viewing the session list on desktop display
    Then cards use compact vertical padding and inline goal alignment
    And multiple running sessions fit within the initial visible viewport

  Scenario: Pi Sessions App formats skill invocation goals as [skill] name
    Given a session goal contains a skill tag
    When the session row is rendered
    Then the skill name is displayed with a bracketed skill indicator similar to the default TUI style
    And raw skill XML tags are omitted

  Scenario: Pi Sessions App displays active model activity
    Given an active Pi session is running
    When the session card is rendered
    Then the card displays the model activity as supporting text without a label
    And running cards display Working... instead of uppercase WORKING
    And goal and activity are distinguished by typography rather than labels

  Scenario: Pi Sessions App reads a reported goal and latest content as Markdown
    Given a session reports a goal and a latest content line that carry Markdown emphasis and inline code
    When that session's card is rendered through the isolated independent page compatibility fixture
    Then the card shows the emphasis and the inline code as formatting rather than as Markdown syntax
    And the card keeps the words the session reported
    And a reported line without Markdown is rendered unchanged
    And a long activity retains its full reported text within the one-line summary
    And the Session Detail reads that same reported line the same way

  Scenario: Session Overview cards share one fill until a card is the current session
    Given the Session Overview lists more than one session
    When a fine pointer rests on a card that is not the current session
    Then that card keeps the quiet fill of the cards around it
    And the current session's card keeps the only marked edge

Scenario: Shell reads a bounded stream of session events on demand
  Given a session's own message log is far larger than the read bound
  When the shell reads that session's events
  Then only a bounded tail of the log is read
  And at most the bounded number of most recent events is returned
  And the events stay in chronological order

Scenario: Session events bound their bodies by kind
  Given a session log contains user prompts, thinking, tool calls, assistant replies, and tool results
  When the shell reads that session's events
  Then every event keeps its own lines rather than one flattened line
  And a prompt stays within 8 KiB, a thought and a tool call within 4 KiB
  And an assistant reply stays within 16 KiB and a tool result within 64 KiB
  And every event names its kind
  And a shortened body is marked truncated rather than silently cut
  And no event is unbounded

Scenario: Session events ignore entries that are not session messages
  Given a session log contains session, model change, thinking level, and custom entries
  When the shell reads that session's events
  Then those entries produce no event
Scenario: An unreadable session log is refused instead of reported empty
  Given a session has no readable message log
  When the shell reads that session's events
  Then the read reports that no events are available
  And it does not report an empty successful stream

Scenario: The session scan stays lightweight
  Given the Pi widget, the status indicator, and the Session Overview read the scan result
  When the shell scans sessions
  Then the scan result carries no session events
  And session events are read only for a selected session on demand

Scenario: A Markdown table in any message body keeps the stream repainting
  Given a session's events include a Markdown table in a reply that is not a tool result
  When those events reach the Session Detail
  Then that reply keeps its own table
  And a later repaint of the same stream completes instead of stopping at the table
  And the Session Overview still applies the active Session Filter afterwards

Scenario: A running Open DeskOS Link session distinguishes missing delivery from an idle Pi
  Given Open DeskOS Link reports a session as running
  When no event batch has arrived for that session
  Then Session Detail says that Pi is running but no events have arrived yet
  And it does not say that the session has not reported any events
  And the session goal and directory remain visible

Scenario: Delayed scans cannot restore obsolete Widget state
  Given an older Pi scan is still pending when a newer scan starts
  When the newer scan reports an idle count before the older scan completes
  Then the count and layout reflect the newer scan
  And a late success or error from the older scan cannot replace that reading
  And a scan completing after the Widget is disposed cannot repaint it

Scenario: Slow scans still produce readings while the next poll is pending
  Given a Pi scan takes longer than the polling interval
  When that scan completes while a newer poll is still pending
  Then it may update the reading if no newer scan result has been applied
  And the newer result replaces it when available

  Scenario: Pi App replacement does not change the separate Pi page
    Given the Pi App and Pi page have separate plugin identities
    When a replacement Pi App refuses mounting
    And the Pi page is disabled and enabled through the native desk controller
    Then the Pi page retains session filters, detail, and navigation
    And the page does not call the replacement App mount function

  Scenario: Independent Pi Widget preserves readings and release
    Given the default or independent Pi Widget is selected
    When session scans report working, idle, empty, or unavailable data
    Then the Widget retains its count, source, goal, and activity states
    And an older scan cannot overwrite a newer applied reading
    And a completed scan remains usable while a newer scan is pending
    And released scan and size callbacks cannot change the Widget

  Scenario: A linked Pi Widget preserves its external implementation
    Given a trusted Pi Widget directory is linked in an isolated configuration
    When the Shell discovers and loads its browser entry
    Then the linked Widget becomes the selected implementation
    And the shared Widget behavior scenarios pass after replacement and default restoration
    And an external implementation with incorrect counts fails those scenarios

  Scenario: Pi Widget comparison renders without a visible host window
    Given the comparison uses isolated configuration and controlled session readings
    When the default and selected Widgets run on a supported host
    Then the hidden comparison window renders frames without taking focus
    And Linux selects software rendering before application readiness
    And the existing reading comparisons and deadlines remain unchanged

  Scenario: Pi page replacement does not change the separate Pi App
    Given the Pi App and Pi page have separate plugin identities
    When a replacement Pi page refuses mounting while its plugin is disabled
    And the Pi App opens through the public App platform and actual App Manager
    Then the Pi App retains session filters, detail, and close behavior
    And the App does not call the replacement page mount function

Scenario: A macOS process snapshot resolves Pi work directories in one bounded lookup
  Given many live Pi processes include registered sessions and orphan processes
  When the collector reads their work directories on macOS
  Then one bounded lsof call maps each returned directory to its own PID
  And unrelated processes are not queried or counted as Pi processes
  And missing or failed directory lookups do not remove Pi process rows
  And metadata identity and orphan accounting remain unchanged

  Scenario: Capture Pi states through the Home Widget App
    Given the default desktop has four display pages
    When the state capture harness opens the Pi Sessions Home Widget
    Then each Overview and Detail state is captured inside its App
    And returning to Home closes the App before Widget captures


  Scenario: A missing selected Pi Page fails through its actual consumer
    Given a captured Pi selection or external Pi entry intentionally omits its Page definition
    When the negative acceptance fixture loads that selected entry
    Then it runs only the invalid selection phase
    And the actual consumer detects packaged mount fallback
    And positive cases retain the complete default and replacement comparison
    And the existing rejection deadlines and normal failure exit remain unchanged

  Scenario: A slow scan updates the visible App while a later scan is pending
    Given the Pi Sessions App starts two scans
    When the first scan completes while the second is still pending
    Then the App shows that completed scan
    When the second scan completes
    Then the App shows the newer results

  Scenario: Search the session board within a status filter
    Given the Pi Sessions App lists working, idle, and exited sessions
    When I enter a goal, workspace, or session ID in Search sessions
    Then the board shows matches within the selected status filter
    And the status counts still describe all sessions
    When I open a match and return to the board
    Then the search remains active
    When I refresh the source or clear the search
    Then the board applies the current search to the latest sessions

  Scenario: Shared agent sessions retain the existing display composition
    Given the Mac gateway reports Pi, Codex, Claude, and an unknown process state
    When I inspect Agent Sessions through its existing Home Widget and App
    Then provider names distinguish sessions in the same workspace
    And unknown sessions appear in All without being classified as Exited
    And the Widget marks unconfirmed activity without claiming that readable history is still loading
    And saved histories remain available in All without increasing the live unknown count
    And source availability, filter selection, focus, scroll, and theme styling remain intact
    And the existing plugin identities, Cell geometry, typography, and App entry remain intact

  Scenario: Additional session states stay readable in a narrow App
    Given All includes working, idle, exited, saved, and unconfirmed sessions
    When Agent Sessions opens beside Personal Agent on a narrow desktop
    Then lane headings remain on one line at the existing font size
    And horizontal scrolling and keyboard focus can reach every lane

  Scenario: The Session page identifies a named session by its native title
    Given a native agent reports a session name and a latest request
    When the owner reads the board or opens the session
    Then the session label uses its native name
    And the latest request remains the label for unnamed sessions
