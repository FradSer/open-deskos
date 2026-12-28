Feature: Sandboxed self-contained user applications

  Scenario: Bound native package verification
    Given a candidate has visible content or a controlled script failure
    When the isolated native verifier starts
    Then the service passes the document and result paths to the verifier
    And sandbox, permissions, and network restrictions stay active
    And the child closes normally within the unchanged eight-second deadline
    And its exit code agrees with its final verdict

  Scenario: Installed packages use granted devices through Bridge
    Given a package declares gateway readings or peer access
    And host configuration grants its exact installed revision those capabilities
    When its active frame requests device state
    Then it receives only granted gateway and peer readings from Bridge
    And declarations alone cannot authorize device access

  Scenario: Only granted Apps send bounded peer messages
    Given an interactive App has an exact revision grant for a peer
    When its active frame sends a bounded message
    Then Bridge receives one send request without automatic retry
    And a MAC receipt does not claim application acknowledgement
    And Widgets and the reserved S3 Remote peer cannot send messages

  Scenario: Revoked packages and removed frames lose device access
    Given a device operation is pending
    When the frame closes, its installed revision changes, or its host grant changes
    Then the old frame receives no successful result
    And a subsequent operation cannot reach Bridge

  Scenario: Device verification releases its private WebView profile after process closure
    Given the parent creates one private profile for device verification
    When the child completes its opaque-frame and grant checks
    Then the child releases its runtime and exits without deleting its profile
    And the parent waits for child closure before removing the profile
    And a cleanup failure does not hide the original failure

  Scenario: The selected catalog owns installed runtime availability
    Given the installed runtime uses a selected package catalog
    When that catalog is disabled or fails to start
    Then the installed runtime is blocked without constructing another store or verifier
    And its IPC handlers, document route, and control listener are released
    When the selected catalog is enabled again
    Then the runtime uses that catalog's installed revisions and publications
    And no package is removed or reinstalled during recovery

  Scenario: Runtime release drains an accepted installation
    Given an accepted installation is waiting for verification
    When its runtime stops
    Then cleanup waits for that installation to settle
    And the accepted installation retains its ordinary result and persisted revision
    And no change notification is sent after stopping begins

  Scenario: Stopped runtime refuses retained request callbacks
    Given a caller retains runtime IPC and control callbacks
    When the runtime has stopped
    Then those callbacks cannot start another store operation
    And retained protocol callbacks return an unavailable response

  Scenario: Runtime release drains accepted content and data synchronization
    Given an accepted content request or package data synchronization is pending
    When its runtime stops
    Then cleanup retains dependencies until that operation settles
    And rejected operations do not prevent resource cleanup

  Scenario: Runtime release retains the verifier until actual child closure
    Given verification has returned a timeout, abort, or output-limit failure
    And the verifier child has not closed
    When its runtime stops
    Then cleanup retains ownership until the child closes
    And the failure verdict remains unchanged
    And a closed verifier refuses new verification

  Scenario: Runtime release drains initial package data synchronization
    Given default or signed selected runtime startup has started package data synchronization
    When its Host stops before synchronization settles
    Then the data provider remains owned until synchronization settles
    And a synchronization rejection is handled before provider release

  Scenario: CLI acceptance retains verifier process evidence without changing its verdict
    Given the private CLI fixture uses the production verifier with its existing deadline
    When installation, update, rollback, or controlled rejection completes
    Then diagnostics distinguish process spawn, reported result, actual verdict, and process closure
    And a reported success cannot replace the verifier's required normal process exit
    And diagnostics exclude package contents, paths, and subprocess output

  Scenario: A completed verifier requests exit without another scheduling turn
    Given an isolated candidate has a success or failure verdict
    And stdout has backpressure and does not complete its write callback
    When the runner writes its result file
    Then it requests the matching process exit in the same turn
    And exit does not wait for an immediate callback or stdout flushing
    And the parent still requires actual closure and a matching normal exit for success

  Scenario: Package verification uses one nonpersistent session
    Given an isolated candidate needs document and policy verification
    When the runner creates its verification session
    Then that session uses an in-memory partition with caching disabled
    And its window, protocol, permissions, and network restrictions use that session
    And the runner does not use default persistent session APIs

  Scenario: Failed runtime cleanup retains resource ownership for retry
    Given the installed package runtime owns IPC handlers, a protocol route, and a control listener
    When handler removal or listener close fails during plugin shutdown
    Then failed resources remain owned and required providers cannot release
    And startup cannot allocate a replacement runtime before cleanup succeeds
    When the owner retries shutdown
    Then only retained resources release again
    And concurrent cleanup callers share one release operation
    And cancellation drains a late listener before shutdown completes

  Scenario: Startup does not create resources after quit
    Given Shell startup is waiting for an asynchronous catalog or control listen
    When the Shell closes before that operation finishes
    Then startup creates no window or timer after the operation finishes
    And a control listener that finishes after quit closes immediately
  Scenario: Render a valid user document
    Given a bundle with inline HTML, CSS and JavaScript
    When the isolated frame reaches DOMContentLoaded with visible body content
    Then the host reads the isolated inspection result
    And the frame has only the allow-scripts sandbox capability

  Scenario: Keep the package verdict outside the document
    Given the verifier starts a private inspector before the candidate loads
    When the package publishes messages through its normal runtime channel
    Then those messages cannot complete the inspection or supply a preview
    And only the host decides whether the measured document can be installed
    And hidden body text does not count as visible content

  Scenario: Reject broken or blank documents
    Given a bundle with a JavaScript exception or no visible body content
    When the isolated verifier runs the exact bundle HTML
    Then verification fails without installing it
    And the verifier rejects a script that reports an initialization error in the console
    And visible text inside a body with display contents still passes

  Scenario: Bound hostile verification
    Given a bundle whose JavaScript never terminates
    When the independent native verification process exceeds its deadline
    Then the process group is killed and verification fails
    And the calling process remains responsive

  Scenario: Verify packages concurrently without sharing a WebView profile
    Given two valid packages are verified at the same time
    When each independent verifier process starts
    Then both verifications succeed without using the default WebView session
    And each document uses an ephemeral session
    And the macOS verifier hides its Dock entry before readiness
    And hidden verification windows do not throttle document processing
    And a package can render its initial text in an animation frame
    And cancelled callbacks do not run
    And every temporary bundle, result and profile directory is removed

  Scenario: Retry cleanup after a verifier releases its profile lock
    Given verifier cleanup is blocked by a profile lock until the child closes
    When the child closes after verification has already settled
    Then the temporary bundle, result and profile directory are removed

  Scenario: Deny privileged access and external resources
    Given a self-contained application running at an opaque origin
    When it attempts network access, navigation, popups or parent access
    Then its CSP, sandbox and dedicated verifier session deny those capabilities

  Scenario: Ignore unrelated frame messages and dispose pending frames
    Given an application awaiting readiness
    When another frame posts a ready message or the application is disposed
    Then unrelated messages do not authenticate readiness
    And disposal settles readiness as failed and removes the frame

  # Runtime iframe CPU scheduling is not an isolation guarantee.
  # Remote shell key events do not cross into opaque frames; touch/mouse works directly.

  Scenario: Preserve a reported failure when the verifier cannot exit
    Given the verifier has written a bounded failure result to its result file
    When the verifier process remains alive until its deadline
    Then the parent terminates the process and preserves the reported failure reason
    And a success file or console output cannot bypass the process exit requirement

  Scenario: Installed runtime consumes the selected package catalog
    Given a replacement catalog provides installed package operations
    When the default or signed selected installed runtime starts
    Then its list, commands, and content requests use that catalog instance
    And IPC and local control forward installation, import, update, rollback, and placement arguments to that instance
    And a selected catalog refusal does not invoke the unused default catalog
    And it does not construct a second default catalog or verifier
    And the default catalog owns verification and releases its verifier through plugin cleanup

  Scenario: Runtime release waits for catalog verification without retiring the catalog
    Given the selected catalog owns a verification child that has not closed
    When the installed runtime stops after receiving a verification verdict
    Then runtime cleanup waits for that child to close
    And the catalog can verify another package after runtime restart

  Scenario: Selected installed runtime preserves Widget import and placement
    Given the default or signed selected runtime uses the installed package catalog
    When local control imports a Widget and IPC moves it to another free Cell
    Then list and desktop consumers report the same placement and revision
    And content requests serve the imported document
    When a client requests an occupied Cell
    Then the persisted catalog and active placement remain unchanged
    When the runtime restarts
    Then the imported Widget retains its placement and revision
    When IPC removes the Widget
    Then local control and content consumers no longer expose it

  Scenario: Selected installed runtime preserves package revision operations
    Given the default or signed selected runtime uses the installed package catalog
    When IPC and local control clients update and roll back a package
    Then both consumers report the same active revision
    And content requests serve that revision's captured document
    When verification rejects a later update
    Then the active revision and persisted catalog bytes remain unchanged
    And runtime restart retains the accepted revision and rollback history

  # Creation contract: verified packages declare public HTTPS JSON sources.
  # The main process owns requests, freshness, response limits, and failure states.
  # Frames remain opaque and cannot fetch directly or select undeclared URLs.
  # CM5 acceptance requires Agent creation and modification of a Widget and App.
  # The Widget shows sourced UTC time; the App adds a named Refresh control.
  # Both inherit the active appearance and retain readable unavailable states.
  Scenario: Read a declared public API through the system bridge
    Given an installed revision declares a fixed public HTTPS JSON source
    When its authenticated frame requests that source by name
    Then the main process returns bounded JSON and its retrieval time
    And concurrent reads share one request and respect the declared refresh interval
    And an App can request the same source through its Refresh control
    And the iframe keeps its network restriction

  Scenario: Refuse undeclared and unsafe API access
    Given a package requests an undeclared source, old revision, or private network address
    When the system checks its verified declaration and resolved addresses
    Then no network request starts
    And redirects, non-JSON responses, oversized responses, and timeouts fail explicitly
    And a failed refresh reports stale data without labelling it live
    And closing the runtime aborts requests and refuses later reads

  Scenario: A user Widget reads a granted local Service snapshot
    Given an installed Widget declares a local data source
    And the operator grants that source to its exact installed revision
    When the Service atomically replaces its bounded snapshot
    Then the same mounted Widget can read the new snapshot after its refresh interval
    And the Widget receives no path or credential

  Scenario: A local source grant can be revoked
    Given a local source has a cached or pending read
    When its grant or installed revision changes
    Then the old revision receives no successful result
    And the broker returns no cached data without an active grant

  Scenario: Private packages cannot declare public API sources
    Given a package declares a local source
    When it also declares a public HTTPS source
    Then the catalog rejects the manifest

  Scenario: Installed packages access an explicitly granted local Service
    Given a Widget and an App declare a local Service source
    And the host grants their exact revisions different capabilities
    When both frames read the source and the focused App requests a settings change
    Then both receive their declared projections over the same versioned protocol
    And only the granted App action can change the settings
    And a replaced frame or revoked grant cannot receive a late response

  Scenario: Read granted Service data through the opaque frame
    Given an installed revision declares reading dependencies and has private host grants
    When its authenticated frame reads a declared reading
    Then the host reads the existing registry with fixed package identity and revision
    And a package with public API sources cannot read private Service data
    And undeclared readings, revoked grants, and late results are refused
    And the iframe retains its network restriction and legacy publication interface

  Scenario: Render shared readings and operate an accessible generated App table
    Given the installed Widget and App read the same declared source
    When a live measurement supplies values and its measurement time
    Then the Widget gives the primary value its own readable space
    And the App displays the measurements in a labeled table
    When the user filters the table and activates a column sort with the keyboard
    Then the App updates the rows and keeps focus on the active control
    When the source becomes stale, unavailable, or unauthorized
    Then both surfaces clear their previous private values
    When the source recovers with a new measurement
    Then both surfaces display the new values and measurement time
    And the App preserves the filter and sort across data updates

  Scenario: Continue the portfolio reading in a generated App
    Given the Portfolio Widget and App drafts declare readings from the same portfolio source
    When current readings are available
    Then the Widget shows the daily ratio and the App shows its direction and measurement time
    And the App offers a check for a new reading
    And the Widget heading, reading, and holding rows use the desktop type sizes
    And App controls and status are at least 24 pixels at the reference size
    And the controls and reading remain visible at compact sizes
    And the shared registry still contains only portfolio direction and availability
    When access is lost and then returns
    Then both surfaces discard the previous reading and show the new one
    And the Shell can return from the Portfolio App page to the Widget

  Scenario: Show a privately granted Futu portfolio summary in a Widget
    Given the operator grants the Futu display reading to the installed package revision
    When the Futu source publishes a live portfolio with more than three positions
    Then the Widget shows the full portfolio daily ratio and at most three positions
    And each visible row shows its symbol, price, and daily ratio
    And the headline and rows fit inside the four Widget insets
    And the reference typography check rejects a short ratio below 64 pixels
    And Open DeskOS Data keeps the qualitative summary
    When the source becomes unavailable or the display grant is revoked
    Then the next read clears the previous prices and ratios
    And a regular registry grant cannot authorize the display reading
    And packages with the Futu display reading cannot declare a registry publication

  Scenario: Read signed returns and prices in Futu packages
    Given a generated Futu Widget and App have the same live display reading
    When a ratio is positive, negative, or zero
    Then both surfaces use green for gains, red for losses, and neutral text for zero
    And both surfaces keep the plus and minus signs
    And USD prices omit the currency code
    And prices in other currencies retain their currency codes

  Scenario: Read the Futu portfolio at a glance
    Given a live portfolio has a daily ratio and three ranked positions
    When the Widget and App render without an optional measurement time
    Then both surfaces emphasize the daily ratio and the position rows
    And both surfaces use row order to show rank without a visible count label
    And the live view omits explanatory copy and missing metadata placeholders
    And the App offers a refresh action
    When the source becomes unavailable
    Then both surfaces clear the figures and show a short status
    And the App can refresh the reading after recovery

  Scenario: Reflow a generated App with a live trend
    Given an installed App draws a trend from its declared reading
    When the App frame becomes narrower
    Then the trend redraws within the available width
    And the page has no horizontal overflow

  Scenario: Check desk readability on the assembled package before installation
    Given the assembled Widget and App have populated and unavailable preview fixtures
    When the authoring check loads their exact bytes in opaque preview frames
    Then it measures visible text in each appearance at reference and compact sizes
    And its report identifies the package revision and preview cases
    When a compact layout shrinks a visible action below the desk floor
    Then the check fails and identifies that action and its measured size
    And the preview uses no installed catalog or live source

  Scenario: Check the four Widget content insets
    Given a generated Widget uses the shared desk layout
    When the authoring check renders reference and compact frames in each appearance
    Then the title, readings, and footer stay inside the Shell's four content insets
    When the draft moves visible text toward a card edge
    Then the report identifies each edge below its required inset

  Scenario: Keep the Widget heading and footer inside the Windows frame
    Given the portfolio Widget has a live reading in a 340 by 340 Cell
    When WebView2 displays each appearance at 96 DPI
    Then the heading and footer fit inside the shared content insets
    And the day change and all three positions remain visible

  Scenario: Render a compact Widget with the host font
    Given the System appearance uses DejaVu Sans or Noto Sans
    And the portfolio fixture supplies a +1.93% day change and three positions
    When the Widget renders in a 186 by 186 Cell
    Then the heading stays inside the top inset
    And the sign, value and percent sign fit on one line
    And both visible positions stay inside the bottom inset

  Scenario: Reject ineffective typography evidence
    Given a package declares a data source and a preview case names a permanent heading
    When the populated case never receives a live fixture for a declared source
    Then the typography check reports the missing preview input
    When the draft uses a CSS transform to shrink text below its type floor
    Then the typography check reports the scaled size

  Scenario: Apply the Pixel treatment to generated Widgets and Apps
    Given an installed Widget and App use the shared ODK components
    When the Shell switches to Pixel
    Then both frames show a static square texture behind their content
    And the App trend uses the local pixel sampling filter inside the plot area
    And data labels, controls, and keyboard focus remain readable
    When the Shell switches to Instrument
    Then the texture and sampling filter disappear without reloading either frame

  Scenario: Distinguish unavailable data from an empty generated table
    Given the user has filtered and sorted a generated App table
    When the declared reading becomes unavailable
    Then the App clears the rows and reports that data is unavailable
    When a live reading returns
    Then the table reapplies the filter and sort
    And a live empty result is shown as no rows

  Scenario: The generated portfolio uses concrete copy across both surfaces
    Given the generated Widget and App use the same portfolio reading
    When the reading is unavailable, stale, or requires access
    Then both surfaces identify the holdings and the source state
    And the App labels its read action as Check holdings
