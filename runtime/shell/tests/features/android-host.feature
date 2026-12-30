Feature: Android uses the shared native MyGo desk

  Scenario: Android packages the shared Shell
    Given the Shell module pins MyGo and embeds the native desk assets
    When Gradle builds the Android package
    Then it packages the matching MyGo host and libmygoapp.so for arm64 and x86_64
    And each library loads the same desk as the desktop hosts
    And the package contains no browser document or JavaScript bridge
    And the package includes license notices for the native code, fonts, avatar and icons
    And the host keeps the existing application ID and private data directory

  Scenario: Android keeps system bar icons visible on all themes
    Given Android uses a light appearance
    When the owner selects Pixel
    Then the status and navigation bars use light icons on the dark screen
    When the owner selects System
    Then the bar icons follow the Android appearance again

  Scenario: Open Appearance on Android with the System theme
    Given the phone uses System with one optional theme disabled
    When the owner opens Appearance
    Then a bottom sheet shows the theme choices and disables the unavailable theme
    When the owner taps Pixel
    Then the row gives Material touch feedback
    And the same sheet stays open until the owner selects Done or uses Back
    And the next Appearance request opens the Pixel dialog
    When the owner switches back to System and opens Appearance again
    Then a downward swipe dismisses the sheet without leaving the current page

  Scenario: Android Back closes one appearance dialog
    Given Personal Agent shows the appearance dialog for an optional theme
    When Android cancels the edge touch to take the Back gesture
    Then the dialog stays open until Android sends Back
    And Back closes only the dialog
    When the owner opens the dialog again and taps outside it
    Then only the dialog closes

  Scenario: Change the appearance on a short phone screen
    Given the owner opens the System appearance sheet with large text
    When the owner rotates the phone and scrolls to the last theme
    Then the owner can select it and see any save error
    And Done remains above the system navigation bar

  Scenario: A new or upgraded Android 17 host requests access only for a configured desk
    Given the owner installed the app or updated it from target API 36
    When the app starts without a valid desk configuration
    Then it opens no socket and shows no permission dialog
    When the owner provisions a desk without granting local network access
    Then the composer offers Connect without starting a connection
    And Home, touch, keyboard and editing a draft remain available
    And Connect stays reachable on all five themes with enlarged text and a short keyboard viewport
    When the owner selects Connect
    Then Android requests local network access
    And a status refresh cannot repeat the request

  Scenario: The compact composer distinguishes Connect from Check status
    Given the owner focuses Check status in a compact composer
    When the host requires local network access
    Then the focused button shows the Wi-Fi icon or the text Connect
    And the compact header gives the permission instructions without a title that can hide them
    And the button requests access only when the owner activates it
    When the host no longer requires access but the desk remains unavailable
    Then the same button shows the refresh icon or the text Check
    And activation checks status without requesting access

  Scenario: Denial and revocation keep the local desk available
    Given the phone has a valid desk configuration on Android 17
    When the owner denies network access or revokes it in Android Settings
    Then the host stops the link and disables transmission
    And the owner can still use the local desk and edit a draft
    And a stale permission result or remote frame cannot start the link
    When the owner grants access and returns to the foreground
    Then the phone opens one link to the configured desk
    And the host does not submit the draft automatically

  Scenario: Earlier Android releases and existing grants can reconnect
    Given Android uses API 26 through 36 or already permits local network access
    When a configured Shell returns to the foreground
    Then the phone connects without a permission request
    And a stopped connection cannot replace the current frame

  Scenario: A queued draft stays editable after the link stops
    Given an owner turn waits in the Android worker queue
    When the activity stops or the owner revokes local network access
    Then the host reports that it did not send the draft
    And the old worker cannot submit it after the link returns
    And the owner can edit the draft and select Send again

  Scenario: An interrupted submission keeps its delivery warning
    Given the Android worker started a submission
    When the activity stops before the desk confirms delivery
    Then the host reports unconfirmed delivery
    And the next connection does not submit the draft again

  Scenario: The phone reads the desk over an outbound link
    Given the phone holds a provisioned report token
    When the host opens its link to the desk
    Then the desk authenticates that token
    And the desk reports the phone as one connected client
    And the phone never joins the machine session snapshot
    And the desk opens no new inbound port

  Scenario: Generated content arrives from the desk
    Given the desk produced a briefing and a reply
    When the desk publishes the Personal Agent frame
    Then the phone shows that briefing and that reply
    And the phone generated no content of its own

  Scenario: A dropped link reports itself
    Given the link is open and the phone shows a conversation
    When the link drops
    Then the composer shows the connection notice and offers a status check
    And the conversation keeps the content the desk already sent
    And the composer keeps the owner draft

  Scenario: The owner submits a text turn
    Given the phone holds the control credential for the desk
    When the owner sends a text turn
    Then the desk resident receives that turn once
    And the reply arrives over the same link
    And the phone reports the delivery outcome it received

  Scenario: A read grant cannot submit
    Given the phone holds only the report credential
    When the owner sends a text turn
    Then the phone refuses the turn without presenting it
    And the phone states that delivery was not confirmed
    And the conversation shows no generated reply
    And a turn presented without a valid proof is refused by the desk

  Scenario: The phone requires an explicit receipt
    Given the desk challenged an owner turn and the phone sent its proof
    When the phone receives a malformed receipt or loses the link before the receipt
    Then the phone reports uncertain delivery
    And it does not clear the draft or submit it again

  Scenario: The link reads typed configuration fields
    Given the app-private configuration contains a malformed credential
    When the host starts the link
    Then it cannot use a non-string report token or control credential
    And a missing control credential keeps the link read-only

  Scenario: The desk development source shows each design state
    Given the desk runs its development frame source
    When the operator selects a Personal Agent state
    Then the desk publishes that state
    And the phone renders that state
    And the host marks the state as development
    And no Android build carries that content

  Scenario: Voice states render from the status frame
    Given the desk publishes recording, transcribing and thinking frames
    When the status panel renders
    Then each state shows its own caption and control availability
    And validated voice failure codes survive both frame projections independently of owner wording
    And unknown codes and codes outside error states are dropped
    And the phone keeps the text field and hides voice controls during a remote recording
    And each busy state blocks submission
    And the phone does not record audio

  Scenario: A narrow phone uses the compact rules
    Given the desk is 360 by 640 density-independent pixels
    When the Personal Agent page renders
    Then the composer stays inside the pane
    And the conversation keeps a usable scroll area
    And no checked element overflows the viewport

  Scenario: Android reports connectivity independently of the desk
    Given Android has a network route and the phone has no link configuration
    When the phone opens the Shell
    Then the network indicator follows Android network changes
    And the Personal Agent remains unavailable without a link

  Scenario: The phone starts with the platform appearance
    Given the phone has no saved appearance
    When the native desk opens
    Then the desk follows the Android system appearance
    And the MyGo Material top bar keeps navigation and Appearance available
    And only the Android status bar shows the clock
    And a development session shows Development in the bar
    And the 320-unit bar keeps Home settings and Appearance outside the overflow menu
    When the owner changes themes with the keyboard and closes the dialog
    Then Appearance has keyboard focus again
    When the owner selects Pixel and restarts the app
    Then the desk restores Pixel from app-private storage

  Scenario: A background host releases its link
    Given Android stops the foreground activity
    When a new activity starts and opens another link
    Then a status callback from the old link cannot change the new state
    And a delayed status result cannot replace a newer push
    And an owner turn from the old link is never replayed

  Scenario: Unreachable providers state their real condition
    Given the phone holds no Open DeskOS Data and no installed package store
    When the Shell composes its pages and widgets
    Then each provider reports its actual unavailable state
    And Shell composition completes
    And the host invents no message and no notification

  Scenario: The phone does not start a desktop service
    Given the owner has not provisioned a link
    When the native desk opens
    Then the Personal Agent reports that the link is unavailable
    And the host starts no local assistant or HTTP server

  Scenario: Both ends agree on the frame contract
    Given the shared Personal Agent frame fixtures
    When the desk and the Android client encode and decode each fixture
    Then both ends produce the same fields and the same bounds
    And an unknown frame version is refused rather than guessed

  Scenario: Android acceptance stays separate
    Given only Android checks ran
    When the acceptance record is written
    Then it names the tested Android device and installed package version
    And other Shell Host acceptance stays separate

  Scenario: Android keeps link credentials private
    Given the application stores its link configuration in the private files directory
    When Android performs cloud backup or device transfer
    Then the private files remain excluded
    And the Shell requests no camera, microphone or notification permission

  Scenario: The Android host answers the HOME intent
    Given an operator selects the Android host as the default Home app
    When the system resolves android.intent.action.MAIN with android.intent.category.HOME
    Then ShellActivity is one resolved HOME candidate
    And the same activity keeps its LAUNCHER entry
    And HOME selection does not grant network or bridge authority

  Scenario: The default Home app keeps a way back
    Given ShellActivity is the selected default Home app
    When the owner presses Back at the Shell root
    Then the shared desk handles Back
    And the host offers a system Home Settings control to restore another Home app
    And direct touch and keyboard input remain available without the desk link

  Scenario: A reused HOME task keeps the correct way back
    Given the singleTask ShellActivity already runs
    When the system delivers a HOME intent through onNewIntent
    Then the host follows the current intent to show the Home Settings control
    And a launch without HOME keeps that control hidden

  Scenario: The packaged HOME declaration is verified
    Given a built Android APK
    When the launcher declaration contract runs against the merged manifest and APK
    Then the merged manifest declares one exported HOME alias for MyGoActivity with HOME and DEFAULT categories
    And the APK declares the same alias as its launchable activity
    And the declaration check fails when HOME is absent

  Scenario: A phone keeps the central conversation and the exact reply reference
    Given CM5 owns a conversation with a bound reply and an owner turn identifier
    When the Android host receives the public frame and submits a reply
    Then the public conversation and owner identity stay unchanged
    And the exact reply reference reaches the CM5 resident
    And Android states that microphone input is unavailable

  Scenario: A personal control proof binds the original command bytes
    Given a phone stores the exact first control frame bytes
    When the desk challenges that frame under personal control role version two
    Then the proof binds the original frame digest and one request identifier
    And a changed frame, extra submission field, expired nonce or replay is refused
    And Console control protocols keep their existing behavior

  Scenario: The native plugin accepts only Shell operations
    Given Android starts the MyGo desk
    When the host connects the desk to the local plugin
    Then the plugin accepts status, owner text, system Home Settings and an explicit local network request
    And a malformed request or a second pending turn cannot reach the desk
    And neither status nor a failed request exposes a credential

  Scenario: Network records stay within their owners
    Given a peer sends an oversized or malformed UTF-8 record
    When Android reads the link
    Then it refuses the record before unbounded buffering

  Scenario: A refused read handshake keeps its bounded reason
    Given the desk refuses the phone before an owner turn exists
    When the desk reports a token refusal and closes the connection
    Then the phone reports that refusal as its dropped-link reason
    And control characters and oversized reason text cannot enter the reason
    And signed owner command text is never truncated

  Scenario: A reconnect needs a valid desk frame
    Given the Android host has a configured Personal Agent link
    When the desk refuses the handshake or closes after only the ready record
    Then each retry waits longer up to 30 seconds
    And an invalid frame cannot reset the wait or mark the link live
    When a valid first frame arrives after a retry
    Then the phone shows it once and applies later frames on the same connection
    And the next dropped connection starts with the one-second wait

  Scenario: A silent handshake cannot keep the phone waiting
    Given the desk accepts the Android link but sends only part of the initial frame
    Then the phone cannot submit an owner turn
    When the initial frame deadline expires
    Then the phone closes the socket and waits before reconnecting
    And stopping the link interrupts the wait without another connection

  Scenario: Android preserves recommendation recovery without response authority
    Given the phone shows the shared Personal Agent composer
    When a readable recovery frame arrives from the desk
    Then Android retains the recovery marker and the recommendation appears inside the composer
    And no recommendation popup opens or takes draft focus
    And withdrawn read access clears the recovery marker
    And recovery grants no response or presentation authority

  Scenario: Android reads asynchronous feedback memory status
    Given the desk saved feedback and published its memory refinement status
    When Android projects the readable recommendation
    Then a positive safe integer revision and the supported decision and status survive
    And queued, running, applied, failed, unavailable, and stale states remain distinct
    And only revision, decision, and status cross in the feedback learning metadata
    And extra worker fields and private data are removed
    And malformed feedback learning metadata clears readable recommendations
    And legacy recommendations do not acquire a memory refinement status
    And feedback, recovery, and typed input keep their existing contracts
    And response and presentation authority remain unavailable

  Scenario: The Android device check reads the foreground native desk
    Given the owner selected a serial and opened the installed Shell
    When the operator runs the Android device check
    Then the check reads the package version and the native accessibility tree on that device
    And it rejects an unrelated foreground app, a browser surface or an absent desk
    And it keeps the display, credentials, preferences and ADB forwards unchanged
    And it emits no conversation text or screenshot

  Scenario: The device check requires an explicit target
    Given no device serial was selected
    When an Android device check starts
    Then it stops before contacting ADB

  Scenario: Leave the desk with Android Back
    Given the owner launched the Shell as a regular app
    When the owner presses Back inside an App or Personal Agent
    Then the desk returns to the previous surface
    When the desk reaches its root and no dialog is open
    Then Android owns the next Back action and can leave the Shell

  Scenario: Run both acceptance commands on early Node 24 releases
    Given Node does not provide import.meta.main
    When an operator starts the APK check without an SDK or the device check without a serial
    Then each command reports its missing input and fails
    And importing either checker runs no command

  Scenario: A status request completes after an earlier push
    Given Android requests status at startup or after the owner checks the link
    When an update for a running turn arrives before a newer status reply
    Then the conversation, Overview and toolbar show the newer revision
    And the owner can send the next draft
    And a duplicate or older push cannot restore the running turn

  Scenario: The input method reduces the window height
    Given the owner edits a message or a task reply in landscape
    When the system keyboard reduces the available height
    Then the draft, caret and send button remain visible
    And the owner can leave the task or cancel its reply
    And the owner can check the status of a disconnected link
    And the latest message shortcut stays inside the conversation
    And Page Down still scrolls the conversation
    When the keyboard closes
    Then the regular header returns without losing the draft
    When the owner rotates the display with the keyboard open
    Then the editor and actions stay above the keyboard inside the system bars
    And a multiline draft fits with double-size text and landscape keyboard insets
    And the top bar yields space to the editor until the keyboard closes
    And the task has one focus target for the Back action
    And the normal layout returns after the keyboard closes

  Scenario: Each Android variant packages the Shell notices
    Given the Shell assets contain license and notice files
    When Gradle prepares the debug and release assets
    Then each variant receives its own generated notices directory
    And the copy preserves the relative paths without adding unrelated assets

  Scenario: The Android build uses one NDK for the Shell and the APK
    Given NDK 30.0.16248370 is installed in the Android SDK or at ANDROID_NDK_HOME
    When Gradle selects the NDK for the app
    Then the Go build uses the same NDK for arm64-v8a and x86_64
    And both libraries target API 26 with 16 KiB page alignment
    And the app compiles and targets API 37
    And the APK declares ACCESS_LOCAL_NETWORK

  Scenario: A different NDK cannot override the selected version
    Given ANDROID_NDK_HOME points to another NDK version
    When Gradle resolves the Shell compiler
    Then the build stops before it compiles the Shell
