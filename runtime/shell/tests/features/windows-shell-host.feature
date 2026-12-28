Feature: 64-bit Windows as a Shell Host

  A Shell Host supplies process inspection, state locations, endpoint naming, and the
  Pi executable-name rule. The Display Shell itself does not change per host, and a host
  never changes what the desk states as true.

  Scenario: A Windows host starts the same Display Shell without bash
    Given a 64-bit Windows machine with the runtime dependencies installed
    When the operator starts the shell
    Then the display pages are reachable at the configured content size
    And no bash interpreter is required to start or verify it

  Scenario: The Windows launcher uses the prebuilt native Shell
    Given a Windows runtime with a native binary in its bin folder
    When the operator starts the Shell with run.ps1
    Then the launcher runs the release binary from its own directory
    And it preserves kiosk mode, arguments and the exit code
    And a missing binary stops launch without network access or local builds

  Scenario: The panel covers the whole display after a restart
    Given a 64-bit Windows host that boots into the panel launcher
    When the panel window is shown at logon
    Then the panel geometry equals the display bounds and not the work area
    And no desktop or taskbar strip is left below the desk
    And the maximized state is left before the panel is applied

  Scenario: A panel request the host drops is asked again
    Given the panel window is shown and the fullscreen request is dropped
    When the desk checks its own geometry
    Then the panel geometry is asked for as a window at the display bounds
    And it is asked again while the window is short of the display
    And it stops asking once the window covers the display

  Scenario: A Windows panel has a bounded correction period
    Given a visible Windows panel whose origin or size differs from the primary display
    When the host ignores each request to cover that display
    Then correction starts 600 milliseconds after the first show
    And it makes at most eight attempts at intervals of 400 milliseconds
    And it reports a persistent mismatch
    And correcting a background window does not request focus
    And a hidden, minimized or closed window stops correction

  Scenario: The operator changes the configured window size
    Given a Windows display and a smaller requested content size
    When the kiosk starts
    Then the panel uses the full display bounds from the first frame
    And ordinary windows keep the requested size
    And smoke windows keep their fixed test size
    And neither of those windows starts panel correction

  Scenario: A panel is not a window the user can move
    Given a kiosk panel window on a Windows host
    When the window is created
    Then it is not movable, resizable, maximizable or minimizable
    And a hand drag leaves its geometry unchanged
    And the desk is not topmost and the host taskbar is not hidden

  Scenario: Host facts resolve the Shell Host
    Given the runtime resolves the Shell Host from host facts
    When the platform is win32 and the architecture is x64
    Then the resolved host reports the Windows x64 host
    And the reference host stays the Linux arm64 host
    And a host outside the supported set is reported as unsupported

  Scenario: Persistent state follows the host convention
    Given the runtime resolves its persistent state directory
    When the Shell Host is Windows
    Then the directory lies under the user's Windows local application data root
    And a Unix host keeps its existing state location

  Scenario: A logical link name maps to its host endpoint
    Given the runtime resolves the endpoint of a logical link name
    When the Shell Host is Windows
    Then the endpoint is a named pipe
    And a Unix host keeps the runtime-directory socket path

  Scenario: The external control endpoint uses authenticated Windows transport
    Given a Windows Shell Host
    When the user-application system starts
    Then the external control endpoint uses the user-app-control named pipe
    And the host channel token authenticates the connection before package control reads a byte
    And a missing or invalid token closes the connection
    And Shell-side Widget and App control remains available

  Scenario Outline: Windows sessions are recognized across launch forms
    Given a Windows process row whose command line is "<command>"
    When the desk scans the local process table
    Then that process is recognized as a Pi session

    Examples:
      | command                                                       |
      | pi                                                            |
      | pi.exe                                                        |
      | pi.cmd                                                        |
      | pi.ps1                                                        |
      | node C:\Users\desk\AppData\Roaming\npm\node_modules\pi\pi.js  |
      | "C:\Program Files\nodejs\node.exe" C:\tools\pi.mjs            |
      | cmd /c pi                                                     |
      | pwsh -Command pi                                              |
      | cmd.exe /c "C:\Program Files\nodejs\node.exe" C:\tools\pi.js   |
      | cmd /c "node" "C:\my tools\pi.js"                             |
      | npx pi                                                        |
      | pnpm exec pi                                                  |

  Scenario: A Windows process that is not Pi is never a session
    Given a Windows process row whose command line is not a Pi invocation
    When the desk scans the local process table
    Then that process is excluded from the session list
    And it is reported only as an unmatched process count

  Scenario: A working directory the host cannot read stays unknown
    Given a live Pi session on a Windows host whose working directory cannot be read
    When the desk reads that session
    Then its work directory is reported as unknown
    And no path is inferred from the executable, the command line, or the session goal

  Scenario: A process at a higher integrity level degrades to unknown
    Given a live Pi process the shell is not permitted to read
    When the desk inspects it
    Then the process is still reported as live by its identity and start time
    And its work directory is reported as unknown

  Scenario: An unloadable native module degrades instead of blocking
    Given the Windows process inspection module is not loadable
    When the operator starts the shell
    Then the shell starts
    And process inspection uses the managed fallback
    And every working directory the fallback cannot provide stays unknown

  Scenario: A link that is not ported reports unavailable rather than local
    Given a Windows Shell Host without a Remote Link service
    When the desk reads the Remote Link surface
    Then it reports unavailable
    And it does not report a local, simulated, or healthy link

  Scenario: The voice link binds the endpoint the host names
    Given a Windows Shell Host running the Personal Agent
    When the Shell reaches the Personal Agent service
    Then it reaches it at the personal-agent named pipe
    And the channel token authenticates the connection before the voice protocol reads a byte
    And a host with no Personal Agent service listening still reports voice as unavailable

  Scenario: The camera source reports unavailable without a device
    Given a Windows Shell Host without a V4L2 camera device
    When the camera tile reads its source
    Then it reports unavailable with no frame

  Scenario: Windows acceptance runs without bash
    Given a Windows Shell Host with dependencies installed
    When the operator runs node scripts/start-shell.mjs --smoke
    Then the native window paints with an isolated service
    And the process prints ODK_SHELL_SMOKE_OK only on success

  Scenario: The reference host keeps its own kiosk geometry
    Given the CM5 reference host and a configured kiosk size
    When the operator starts the native Shell with run.sh
    Then the kiosk uses the configured size
    And no Windows panel check changes the window

  Scenario: Host configuration is inventoried
    Given the runtime reads a configuration variable on the Windows path
    When the configuration inventory check runs
    Then that variable has a documented row naming a consumer that reads it

  Scenario: Acceptance channels remain private on each host
    Given the Shell already runs on the Windows desktop
    When isolated diagnosis checks start
    Then they use unique named pipes and private token files
    And authenticated commands preserve the same behavior as Unix checks
    And every test client and process closes before cleanup

  Scenario: Home preview uses a fixed canvas on a small display
    Given a Windows display with a smaller work area than the preview canvas
    When the developer runs pnpm run preview:home
    Then the native tests draw the Home fixtures in memory
    And every saved frame has the requested canvas dimensions

  Scenario: A locked WebView2 profile cannot hide a failed package check
    Given a package verifier with a failed assertion
    And Windows still holds a temporary profile file
    When the verifier exits
    Then the caller receives the verification failure
    And profile cleanup retries without an unhandled rejection
