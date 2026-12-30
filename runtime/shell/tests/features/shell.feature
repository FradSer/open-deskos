Feature: Open DeskOS cross-platform Display Shell

  Scenario: Concurrent CM5 deployments keep each source snapshot isolated
    Given multiple development sessions can deploy the shared Shell to CM5
    When their deployments overlap
    Then each deployment uses a unique remote staging directory
    And one session cannot replace another session's staged source before release activation

  Scenario: Shell reads provider quotas through CLIProxyAPI
    Given the CLIProxyAPI management endpoint and key are configured explicitly
    And CLIProxyAPI already stores Codex, Antigravity, and xAI authentication files
    When the shell refreshes native subscription status
    Then the local service lists enabled authentication files without exposing credentials to the desk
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

  Scenario: CM5 root installation leaves the runtime usable by the kiosk user
    Given the CM5 installer runs as root for the graphical kiosk user
    When it installs Node dependencies and checks the native executable
    Then the runtime tree is owned by the graphical kiosk user
    And dependency installation runs as that user
    And the installer resolves pnpm from the installed Node runtime when it is absent from PATH
    And the kiosk can regenerate its tracked stylesheet without a permission error

  Scenario: CM5 installation continues past unrelated apt index failures
    Given apt has cached package indexes for the required native display libraries
    When an unrelated configured repository fails during apt-get update
    Then the installer reports the update failure and continues to install required runtime packages
    And installation still fails if the required package installation cannot complete

  Scenario: Kiosk launch hides the pointer and prevents X11 DPMS blanking
    Given the shell starts from the graphical autostart session
    When the kiosk launcher initializes
    Then it hides the X11 pointer before starting the native Shell
    And it disables X11 screen-saver and DPMS blanking before starting the native Shell
    And an idle HDMI panel remains powered while the shell is running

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

  Scenario: Test the P4 acceptance scripts on a host with a Python launcher
    Given the Python launcher needs Bash on the host search path
    When the test isolates the camera and microphone commands
    Then the interpreter can check both sample streams
    And only the test devices receive capture commands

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

  Scenario: CM5 acceptance identifies release and hardware evidence separately
    Given an Open DeskOS release is installed on a CM5
    When the acceptance command runs
    Then it emits one JSON report for release, migration, kiosk, service, smoke, display, and touch evidence
    And unavailable hardware checks are not reported as accepted
    And host validation does not claim CM5 hardware acceptance

  Scenario: Holdings tile shows the day ratio or an honest state
    Given the futu-poller service is declared
    When the Reading page mounts the Holdings tile
    Then a live snapshot renders the signed day ratio with Today as its detail
    And a missing service renders Not configured without numbers
    And a missing trade unlock renders Trade unlock needed without numbers
    And a failed poll renders Holdings unavailable without numbers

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
