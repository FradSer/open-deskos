Feature: Immutable runtime release deployment
  Device preflight must validate a staged candidate exactly as the kiosk
  session will run it, without depending on ambient installer environment.

  Scenario: The CM5 keeps its board graphics stack
    Given a Debian 12 CM5 with a separate graphics runtime
    And the host does not have Python
    When the installer checks the graphics requirements
    Then it uses Python from the selected runtime before it installs host tools
    And it skips host GTK, WebKitGTK and GPU driver installation

  Scenario: The selected CM5 runtime cannot load a library
    Given a CM5 with a selected graphics runtime
    When the library check from the candidate fails on that host
    Then staging stops before it builds or transfers a release

  Scenario: I prepare a separate CM5 graphics runtime
    Given a new runtime directory and the Debian archive keys
    When I prepare a Debian 13 graphics runtime
    Then the directory contains the read-only mount launcher and a package inventory
    And the preparation leaves the selected runtime and the host packages unchanged

  Scenario: SSD deployment backups retain one verified snapshot
    Given the configured backup volume is an available SSD
    And a previous deployment backup exists
    When the deployment script creates a new backup
    Then it restores and checks the new encrypted archive before selecting it
    And it retains exactly one selected backup
    And it keeps private keys in host storage outside the backup directory

  Scenario: A restrictive file creation mask applies during a Unix restore
    Given a backup source contains an executable file with mode 0750
    And the source contains a symbolic link
    When the operator creates, verifies and restores the backup with a 0077 mask
    Then the restored file keeps mode 0750
    And the symbolic link keeps its original mode and target
    And the restore destination stays private

  Scenario: Linux cannot inspect all process references to old backups
    Given a verified SSD backup and a separate directory of old backups
    When the operator cannot read a process reference
    Then cleanup fails and keeps the old backups
    And cleanup ignores its own process when it can inspect all other processes

  Scenario: A backup failure preserves the previous snapshot
    Given the SSD is missing or the new archive fails its restore check
    When a deployment requests its required backup
    Then the deployment stops before activation
    And the previous backup remains selected and readable
    And user data and runtime releases remain unchanged

  Scenario: Windows launchers survive deployment backup rotation
    Given healthy Windows deployment tasks use a launcher inside an old backup directory
    When the operator finalizes the SSD backup policy
    Then the launcher moves outside the rotating backup directory
    And only the affected Shell and Link tasks restart
    And the snapshot includes the selected task definitions and launcher
    And the Personal Agent connection recovers before old deployment backups are removed

  Scenario: CM5 staging refuses a root filesystem without reserved space
    Given the CM5 root filesystem has less free space than the release reserve
    When the operator stages a candidate release
    Then staging fails before it transfers any source
    And it reports the measured free space and the required reserve
    And it leaves no new staging directory behind

  Scenario: Every staged release cleans up its own staging directory
    Given staging creates one isolated directory under the runtime root
    When staging succeeds, fails, or stops early
    Then the cleanup trap removes that exact directory
    And it never deletes an unrelated staging directory

  Scenario: All dry-run entry points use one read-only planner
    Given a runtime snapshot and a publication capacity request
    When the unified CLI or a legacy entry point receives --dry-run
    Then it reports admission, protection, and recovery decisions without changing files
    And it does not install, deploy, restart, reserve capacity, or delete releases
    And invalid arguments cannot enter a legacy execution path

  Scenario: Concurrent reservations cannot spend the same capacity
    Given an isolated admission ledger with capacity for one publication
    When independent processes request two reservations concurrently
    Then exactly one reservation is committed
    And all remaining reservations count against capacity before another admission

  Scenario: Interrupted admission preserves uncertain reservations
    Given a reservation process stops while holding its transaction lock
    When another process inspects or attempts admission
    Then admission fails closed and recovery reports the exact lock identity
    And a dead PID cannot remove a lock, candidate lease, or recovery pin

  Scenario: Recovery requires an unchanged transaction identity
    Given an interrupted fixture admission and a complete observed process identity
    When explicit fixture recovery supplies its lock identity, nonce, and ledger revision
    Then it reconciles only that transaction
    And it retains committed reservations until explicit revision-checked settlement
    And replaced, pinned, live, or uncertain locks prevent recovery

  Scenario: Reclamation planning protects every known owner
    Given current, previous, process and unit references, candidate leases, recovery pins, and backups
    When the planner evaluates old releases
    Then every referenced release remains protected
    And incomplete or changing observations block reclamation candidates
    And reclamation estimates never increase available admission capacity

  Scenario: Explicit transaction closeout preserves historical evidence
    Given trusted terminal records cover each legacy publication transaction
    And each record matches the candidate, owner, source, and retained evidence identities
    And the retained deployment gate has no kernel lock holder
    When the read-only collector reconciles those transactions
    Then historical backups and inputs remain unchanged
    And only the closed transaction loses its recovery protection
    And current, previous, references, candidate leases, recovery candidates, and pins remain protected

  Scenario: Failed execution is not transaction closeout
    Given a publication worker exited with a failed preflight receipt
    And its retained gate has no kernel lock holder
    When no trusted terminal closeout covers that transaction
    Then admission and reclamation remain blocked
    And the collector does not create closeout records or remove the gate

  Scenario: Changed or incomplete closeout evidence blocks planning
    Given a closeout index omits a transaction or has conflicting or replaced evidence
    When the collector checks identities before and after observation
    Then the snapshot is incomplete and reclamation has no candidates
    And concurrent restarts, live locks, and unknown lock observations preserve recovery protection

  Scenario: Retained backups preserve their reachable release contents
    Given each declared backup scope has a complete reference observation
    And a retained backup links to a historical release through an external alias
    When the collector checks backup references and the alias changes
    Then the snapshot becomes incomplete and reclamation remains blocked
    And missing external backup coverage never proves that a release is unreferenced

  Scenario: An ancestor recovery pin protects its deployment gate
    Given a manual pin covers the directory containing a retained deployment gate
    When complete closeout records would otherwise classify that gate as idle
    Then the pin preserves recovery protection and blocks reclamation

  Scenario: A successful activation does not delete historical releases
    Given a candidate passes its existing activation verification
    When activation returns its result
    Then it reports a dry-run reclamation plan
    And every historical release remains unchanged

  Scenario: Preflight uses integrations inside its own artifact
    Given a checkout or a sealed CM5 release with integration sources
    When runtime contract tests load an integration module or publisher
    Then they resolve that integration inside the same artifact
    And they do not depend on an ambient checkout outside the release
    And a missing Remote Bridge module cannot select an older copy outside the release
    And the Hydra service check loads the same Remote Bridge
    And the User App and Portfolio checks use the Widget components from the same artifact
    And the host receipt includes the Widget components and Hydra headers that those checks use
    And it includes the packaged Android manifest and P4 contract sources

  Scenario: Acceptance starts in an unrelated working directory
    Given a release with native assets and a configuration inventory
    And the enclosing checkout contains a different appearance and workflow
    When the operator checks configuration and the test matrix from another directory
    Then each check reads the selected artifact
    And missing appearance data cannot resolve to the enclosing checkout

  Scenario: A partial release cannot use unrelated source files
    Given a release with package metadata
    And an enclosing checkout with its own Android source tree
    When the operator checks the Android manifest
    Then the check uses only the release source tree
    And a missing or external tree fails the check

  Scenario: Host preflight follows the Shell and its integration inputs
    Given a checkout and a flat release contain the same Shell, Personal Agent, Remote Bridge, Agent Gateway and Service Runtime inputs
    When the operator checks their host test receipts
    Then both layouts have the same digest
    And a change to a tested integration or its service unit invalidates the receipt
    And unrelated integration files do not invalidate the receipt
    And a missing integration does not select an external copy
    And the recovery message names the installed preflight script

  Scenario: The host receipt covers the launchers and the configuration inventory
    Given a checkout and a flat release have the same host test inputs
    When a Shell launcher, a Futu publisher, or a service template changes
    Then preflight rejects the previous receipt in the changed layout
    And the receipt stays valid for the unchanged layout
    And private configuration files and generated caches do not change the digest

  Scenario: A host test cannot certify mixed versions
    Given the operator starts the host tests for one release
    When a tested file changes before the tests finish
    Then the command fails without a new receipt

  Scenario: Shell checks load the candidate Personal Agent and Agent Gateway
    Given another checkout contains different versions of the same integrations
    When a test starts in the candidate checkout or flat release
    Then Home, Hydra, Futu and the task pipeline use the candidate Personal Agent
    And Pi Sessions uses the candidate Agent Gateway
    And the Hydra compiler reads the candidate firmware headers
    And browser provisioning checks use the configuration reference in the candidate
    And Android checks use the packaged app sources without a Gradle project
    And the updater reads the candidate package manager version without a checkout
    And the Home report never attributes a release to an enclosing checkout
    And the Home report uses the source revision in the release metadata when available

  Scenario: Candidate production dependencies load before activation
    Given a release with pnpm-linked production dependencies
    When a required transitive package is missing from the candidate
    Then Node service dependency validation fails with the missing module diagnostic
    And validation runs before graphical smoke and activation
    And a complete dependency tree passes without contacting external services

  Scenario: Ambient dependencies cannot satisfy a candidate
    Given a candidate missing its production package
    And that package is available outside the candidate
    When release dependency validation runs
    Then it rejects the external package instead of accepting an incomplete release

  Scenario Outline: External transitive dependencies cannot satisfy a candidate
    Given a candidate with its direct production package inside the release
    And a required transitive package is available only through <source>
    When release dependency validation loads the production dependency tree
    Then Node rejects the release
    And a loaded external transitive module is reported by its real path
    And a runtime that ignores NODE_PATH reports the missing module instead

    Examples:
      | source                         |
      | an ambient NODE_PATH directory |
      | an external pnpm symlink       |

  Scenario: The host receipt covers the native UI
    Given a candidate has a Go module, native files and Node services
    When either the Go or Node suite fails
    Then no receipt is issued
    And any change to Go sources, embedded assets or module files invalidates the previous receipt
    And local build output does not change the digest

  Scenario: Native build inputs stay separate from local executables
    Given the checkout contains Go tests compiled in their package directories
    And the source includes the package frame, Pixel fonts and avatar assets
    When the host checks the receipt and stages a release
    Then the receipt and the release include the native build inputs
    And neither includes a local command or test executable
    And the installer preserves the staged target binary and dependencies

  Scenario: The staging host builds only the target binary
    Given a checkout has an unrelated host executable and a valid receipt
    When the operator stages the release for CM5
    Then the host cross-compiles a new Linux arm64 executable from the candidate
    And the executable version matches the Shell package in this checkout
    And it transfers only that executable into the candidate bin directory
    And the candidate contains the desktop fonts, layout and icon assets
    And a build failure prevents installation and removes temporary output

  Scenario: Generated desktop output stays on the build host
    Given a checkout contains local previews, coverage, logs and test executables
    And generated scripts from a previous desktop build remain in the retired renderer directory
    When the operator stages the checkout or copies the Shell into a release
    Then the release excludes that generated output
    And those old scripts do not change the native host receipt
    And it keeps the candidate executable, dependencies and runtime assets

  Scenario: The kiosk user runs the installer without bundled Corepack
    Given the Node distribution has no Corepack executable
    When the kiosk user runs the installer with standalone pnpm
    Then installation continues only if pnpm reports the exact release version
    And the installer does not install a global toolchain

  Scenario: The kiosk user runs the installer
    Given the installer already runs as the kiosk user
    When it locates Node and runs package commands
    Then it uses the kiosk environment and the declared pnpm wrapper
    And all Node projects in the repository inventory pin the same exact pnpm version
    And it does not invoke runuser

  Scenario: Standalone Linux verification checks the runtime libraries
    Given Linux has an incompatible GTK version or no WebKitGTK 6
    When the updater runs preflight or the operator verifies a sealed release
    Then the library check fails before the native smoke test
    And a macOS verification does not load Linux libraries

  Scenario: Another staging run already owns the target directory
    Given a staging ID belongs to an active publication
    When the host cannot reserve the staging directory
    Then it removes only its local scratch build
    And no remote cleanup runs

  Scenario: The native Shell and Node services belong to one release
    Given a candidate has an executable, a launcher and a service entry
    When any entry is missing, outside the candidate or inaccessible
    Then composition validation rejects the candidate
    And a version or architecture mismatch fails device preflight

  Scenario: Native startup cannot modify a sealed release
    Given a release has a prebuilt binary and an installed Node service
    When a launcher starts a normal or kiosk window
    Then it uses that release as the Shell root and keeps each argument
    And it does not build assets or download programs
    And smoke and version checks do not read local configuration
    And smoke requires a successful exit with the native success marker

  Scenario: A candidate carries the required Personal Agent and Hosted Pi components
    Given a candidate whose release contains the voice integration, its service units, and its installed production dependencies
    When composition validation runs
    Then the candidate passes with both required components present

  Scenario: A candidate missing a required component is rejected
    Given a candidate without the voice integration
    When composition validation runs
    Then it rejects the candidate naming voice as the missing required component
    And the active release is unchanged

  Scenario: A candidate missing Hosted Pi control is rejected
    Given a candidate carrying the voice integration but no Hosted Pi control service
    When composition validation runs
    Then it rejects the candidate naming Hosted Pi control as the missing required component

  Scenario: Required voice dependencies must live inside the candidate
    Given a candidate whose voice dependencies resolve outside the release
    When composition validation runs
    Then it rejects the candidate instead of accepting external dependencies

  Scenario: Device preflight uses the kiosk graphical session
    Given a staged candidate release
    And a kiosk user with an active graphical session
    When the updater runs release preflight
    Then the native verifier inherits the session display
    And MyGo tests connect to the kiosk user's D-Bus session
    And activation never depends on ambient SSH environment variables

  Scenario: Staged candidate carries its repository-local workflow sources
    Given a staged candidate release
    When the installer seals the candidate
    Then the candidate contains the staged peripherals, integrations, experiments, and agent skills trees
    And the candidate contains Android main sources for its boundary checks
    And device preflight resolves repository sources from inside the candidate
    And release commands use the candidate as ODK_RUNTIME_ROOT
    And preflight never reads ambient copies outside the candidate

  Scenario: Complete preflight has a separate aggregate command budget
    Given the device checks the native binary and production dependencies
    When the updater runs all preflight checks before activation
    Then the aggregate command has a 900-second limit
    And post-activation verification keeps its 60-second limit and single attempt
    And individual test and smoke deadlines remain unchanged

  Scenario: A stalled verifier cannot retain the update lock
    Given a candidate verifier and its child ignore SIGTERM
    When the command deadline expires
    Then the updater kills only the verifier process group
    And verification fails without a retry
    And the previous release is restored and the update lock is released

  Scenario: A late window load cannot replace a smoke timeout
    Given the native window or service has exceeded the smoke deadline
    When a late frame appears before the native process exits
    Then smoke exits with failure and omits ODK_SHELL_SMOKE_OK

  Scenario: A portable test host lacks the CM5 command supervisor
    Given a test host without GNU coreutils timeout on PATH
    When release command tests run
    Then the real CM5 process regression declares the missing prerequisite
    And the remaining release contract tests still run

  Scenario: Sealed runtime code stays readable by the kiosk user
    Given installed dependency files have owner-only read permissions
    When the release becomes root-owned and immutable
    Then every runtime file is readable by the kiosk user
    And directories and existing executables retain traversal or execution permissions
    And no release file or directory stays writable

  Scenario: A new integration dependency invalidates the host receipt
    Given a checkout and a release with the same integration dependencies
    When an operator changes a packaged dependency manifest, lockfile or Python version file
    Then the host rejects the old receipt for the changed tree only

  Scenario: Python environments stay on their host
    Given a developer installed the Futu dependencies in a local virtual environment
    When the host stages or directly packages integrations
    Then the package includes the poller, dependency manifest and lockfile
    And it excludes the virtual environment and Python bytecode caches

  Scenario: Private operator configuration never enters a release
    Given source directories contain private environment files and authentication state
    When the host stages or directly packages the release
    Then private inputs stay outside the artifact and original files stay unchanged
    And composition validation rejects any private input before sealing
    And newly created private inputs after preflight also prevent sealing
    And only root and the kiosk group can read sealed runtime code

  Scenario: The optional service manager seals only declared source files
    Given integrations contains the manager launcher and declared standard-library modules
    And manager development state includes environments, tests, credentials, and temporary files
    When either source staging or immutable installation copies integrations
    Then the manager contains only its launcher and declared modules
    And a missing or symlinked declared source fails before the integration copy
    And the other integrations remain available with existing private-file exclusions
    And this copy does not install uv or Docker or activate an external service

  Scenario: A kiosk preflight still observes a real flock holder
    Given a kiosk session cannot read init process namespace links
    When the closeout observer verifies an unfiltered kernel lock table
    Then it uses the readable namespace view of the same host
    And an active gate still blocks closeout until its holder exits
    And the observer still refuses a mismatched process view

  Scenario: An unrelated Linux lock changes during an idle gate check
    Given the holder of the test gate has exited
    When another file changes the kernel lock table before revalidation
    Then the observer rejects the changed snapshot
    And only a fresh observation with a stable lock table confirms the idle gate

  Scenario: The installer fixture creates its release directory before sealing
    Given the device installer creates RELEASE_DIR before copying integrations
    When the packaging test runs the extracted installer branch
    Then its fixture creates the same directory before the copy
    And only declared manager sources are sealed
    And private files remain excluded

  Scenario: A host receipt includes the shared agent gateway
    Given a candidate contains the gateway source and native protocol checks
    When gateway source or its tests change
    Then the candidate requires a new host receipt
    And the host checks run the gateway contracts through the packaged integration path
