Feature: CM5 acceptance reports the active release and the configured session

  Scenario: The report starts from another checkout
    Given current links to an installed release with matching metadata
    When the CM5 acceptance report runs from a different checkout
    Then the GPU verifier, native Shell version and smoke test use that release
    And a missing release verifier cannot pass with the checkout verifier

  Scenario: An old kiosk continues to run after activation
    Given a kiosk process uses an older release executable or working directory
    When the report checks the kiosk
    Then only a kiosk with the current executable and working directory passes
    And a commented launcher for current cannot pass the service check

  Scenario: The active release changes during the smoke test
    Given current links to a valid release when the report starts
    When the smoke test finishes after current changes
    Then the report rejects the kiosk from the previous release

  Scenario: An installed command prints partial results before it fails
    Given the active release has a native launcher and a smoke command
    When the version, smoke or shared library command fails
    Then the report rejects its output even if the command printed a result
    And only a successful smoke command with the exact ODK_SHELL_SMOKE_OK marker passes

  Scenario: Diagnostic text contains control characters
    Given the release keeps a runtime state file with tab indentation
    When the report includes the update state
    Then the complete report remains valid JSON

  Scenario: The release pointers do not identify valid releases
    Given a release pointer resolves outside the release directory or has inconsistent metadata
    When the report inspects current and previous
    Then it rejects the invalid release
    And it does not count the current release as a rollback option

  Scenario: A developer runs the report without an installed release
    Given there is no current link
    When the report runs in a checkout
    Then checkout diagnostics remain available
    And the report cannot confirm an active release or kiosk

  Scenario: An X11 session has no active connected output
    Given the X11 desktop is 3840x2160 and the DisplayPort output is disconnected
    When the operator runs the report through SSH
    Then the report confirms the X11 session and gives the desktop size
    And it does not confirm an active output or the panel resolution
    And a marked mode on a disconnected output cannot confirm a panel

  Scenario: The X11 desktop spans multiple outputs
    Given the primary output is connected and active
    When the report checks the panel resolution
    Then it uses the dimensions of the primary output after rotation
    And it uses the first active connected output if no primary output is active

  Scenario: The display query fails after it prints a mode
    Given xrandr reports an active panel and exits with an error
    When the operator runs the report through SSH
    Then the report rejects the incomplete output for the session and panel checks

  Scenario: A remote source is declared in runtime.env
    Given runtime.env declares ODK_PI_SSH_HOST
    And systemd does not repeat the variable in Environment
    When the CM5 acceptance report checks the remote source
    Then it reports whether that host answers SSH

  Scenario: The STT bridge shares a port prefix with another listener
    Given runtime.env declares the STT port
    When the report reads a long list of TCP listeners
    Then only the exact local loopback address and port match
    And the report rejects incomplete output from a failed socket query

  Scenario: The bridge and the Personal Agent use the same decimal port
    Given runtime.env declares ODK_STT_PORT as 01784
    When the explicit loopback URL and the listener use port 1784
    Then the report confirms that the endpoint and listener agree
    When an explicit transcription URL specifies port 0
    Then the endpoint check fails

  Scenario: The STT port is invalid
    Given the shared STT port is empty, malformed, below 1 or above 65535
    When the report checks the STT endpoint
    Then the check fails without using the default port or disclosing private values

  Scenario: The resident does not derive a loopback URL
    Given the operator specifies a remote endpoint, selects Aliyun or omits the port and URL
    When the report checks the STT endpoint
    Then the report distinguishes the selected endpoint from the bridge listener
    And the report omits private URL data

  Scenario: The report reads the operating system name
    Given the operating system provides an os-release file
    When the report reads the file
    Then it uses PRETTY_NAME or falls back to NAME
    And the file cannot change the report environment

  Scenario: Mali library names contain whitespace
    Given the firmware and Mali library directory exist
    When the report lists the installed libraries
    Then each visible name remains distinct in the JSON report
    And an empty directory adds no file names

  Scenario: A pure Go binary loads GTK at runtime
    Given the Shell has a valid linux/arm64 version
    When GTK 4.14 or an essential graphics library is unavailable
    Then the report identifies the missing library or version
    And it cannot infer runtime support from a static executable

  Scenario: A release binary is outside the active tree
    Given the current release links its executable to a different tree
    When acceptance checks the candidate
    Then the version and smoke checks reject the external executable
    And kiosk process evidence cannot confirm that release

  Scenario: Fail early when installed packages cannot open
    Given a host with a compatible GTK runtime but no WebKitGTK 6
    When I check the release libraries
    Then the report identifies the missing WebKitGTK shared object

  Scenario: MyGo loads its desktop and WebKit libraries by name
    Given a compatible GTK version
    When a GLib, GObject, GIO, JavaScriptCore or libsoup library is missing
    Then the library check fails and identifies the missing shared object

  Scenario: Pixel packages use the bundled font
    Given a sandboxed Pixel package with the Zpix face
    When the document loads Zpix and an undeclared font
    Then the browser loads one Zpix face
    And fallback text cannot pass the font check

  Scenario: The CM5 uses a separate graphics runtime
    Given a Linux arm64 host with a selected graphics runtime
    When I check the libraries or start the Shell or package verifier
    Then the process uses the selected libraries once
    And the process keeps its arguments and the desktop session
    And the mount namespace uses the host tools in /usr/local

  Scenario: The CM5 has no separate graphics runtime
    Given no graphics runtime selection
    When I start the Shell or check the libraries
    Then the process uses the host libraries

  Scenario: MyGo uses the host Mali driver inside a separate graphics runtime
    Given the board has the pinned Mali driver
    When the operator builds a private graphics runtime
    Then the runtime includes the DRI2 client library and a Vulkan driver manifest
    And the manifest selects the driver in the read-only host mount
    And a missing or changed driver receives no manifest
    And the build does not change the host driver or the active runtime

  Scenario: The selected graphics runtime is incomplete
    Given a broken graphics runtime link or a missing launcher
    When I start the Shell or check the libraries
    Then startup fails before the process can use the host libraries

  Scenario: The Shell keeps the CM5 service on the host
    Given the Shell uses separate graphics libraries
    When it starts the local service
    Then Node sees the host tools, libraries and process list
    And the document acceptance test uses the same graphics runtime as the Shell

  Scenario: The Shell uses the desktop browser on the CM5
    Given an HTTPS handler that requires a program from the host
    And the Shell uses a separate graphics runtime
    When the Desk accepts an HTTPS link
    Then the Shell sends the complete URL to the host desktop as one argument
    And the Shell installer includes the host GIO tool

  Scenario: A package verifier times out on the CM5
    Given an isolated package with a script that cannot finish
    When the verifier reaches its deadline
    Then the verifier stops all WebKit processes for that package
    And it closes the pipes within five seconds of the start
