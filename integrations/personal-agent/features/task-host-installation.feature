Feature: Managed Pi host installation
  Scenario: A configured Linux host owns tasks independently of voice recording
    Given a non-root account with Pi credentials and an explicit task configuration
    When the managed task user service starts
    Then it launches the task daemon independently of the Personal Agent service
    And private task data uses restrictive permissions
    And active runtime releases remain read-only

  Scenario: The Linux installer stages the task service on the stable path
    Given a CM5 whose active release is reached through the stable runtime symlink
    When the installer completes
    Then the task service unit points at the stable integration directory and not at a dated release
    And it is enabled only once the host has a task configuration
    And it stays staged and stopped without one

  Scenario: The task daemon runs through the stable installation path
    Given an installed integration reached through a stable release symlink
    When the task service starts the daemon through that symlink
    Then the daemon serves its control socket instead of exiting successfully without one
    And importing the module without running it starts no daemon

  Scenario: Check both installed helpers after the task service becomes available
    Given the listener has opened its socket and the task service is still starting
    When the installation check tests the resident and standalone helpers
    Then each check waits for its daemon to publish the endpoint
    And the first list request from each helper must succeed

  Scenario: A configured Mac host owns tasks independently of SSH requests
    Given a logged-in Mac account with Pi credentials and an explicit task configuration
    When its launch agent starts
    Then it launches the same task daemon independently of SSH client lifetime
    And task configuration and executable locations are explicit operator substitutions

  Scenario: Task host resources use the common plugin lifecycle
    Given the task listener, service, and endpoint publisher plugins
    When the host starts
    Then the listener starts before service initialization
    And the endpoint publishes only after service initialization
    When the host stops
    Then the endpoint is withdrawn before the listener closes
    And the listener closes before the task service
    And each resource closes once
    And cleanup failure cannot skip remaining resources

  Scenario: Endpoint publication failure preserves task control
    Given a running listener and task service
    When endpoint publication fails
    Then task requests remain available
    And the existing publication warning is reported

  Scenario: Stop cancels pending task initialization
    Given task service initialization is pending
    When the host stops
    Then the late service closes without publishing an endpoint
    And the CLI accepts shutdown signals before plugin startup
    And constructing a daemon does not start its resources

  Scenario: Selected task service retains cancelled tasks across disable and enable
    Given the default or selected service runs a task with the existing task engine
    When the service plugin is disabled
    Then the active task is cancelled and its record is saved
    And the listener remains available without a task service
    When the service plugin is enabled again
    Then status reads the saved cancelled task without executing it again
    And endpoint publication follows service availability

  Scenario: Staging a Mac Hosted Pi host writes private runnable files
    Given a full Open DeskOS checkout and an empty Mac home
    When an operator stages the Mac Hosted Pi host with a stable Node bin and two development roots
    Then a private Hosted Pi configuration names both roots, a private state directory and a private socket
    And a private control helper names the stable installation, Node and configuration paths
    And a LaunchAgent names the same stable installation and Node paths
    And no LaunchAgent is loaded and no daemon is started

  Scenario: Staging keeps one private runtime directory
    Given a full Open DeskOS checkout and an empty Mac home
    When an operator stages the Mac Hosted Pi host
    Then the LaunchAgent declares one absolute private runtime directory
    And that runtime directory exists with owner-only permissions

  Scenario: A staging plan writes no files
    Given a full Open DeskOS checkout and an empty Mac home
    When an operator requests a staging plan
    Then the plan names every staged file and a loadable CM5 target
    And no file is written under the Mac home

  Scenario: The Mac staging plan verifies the selected home with BSD or GNU stat
    Given the first stat command prints partial output and fails
    When the host checks the owner of the selected home
    Then only a successful stat result identifies the owner
    And an unknown or different owner stops staging before any file is written

  Scenario: Staging preserves an existing private configuration
    Given a Mac home with an existing private Hosted Pi configuration
    When an operator stages that home without force
    Then staging is refused before writing any generated file
    And the existing configuration is unchanged
    When an operator stages that home with force
    Then the configuration names the newly declared roots

  Scenario: Staging refuses a volatile Node path
    Given a Node bin under a version manager's per-shell directory
    When an operator stages the Mac Hosted Pi host
    Then staging is refused before writing any generated file
    And the refusal names that exact unstable path

  Scenario: Staging refuses invalid inputs
    Given no checkout, a relative path, a missing development root or duplicate roots
    When an operator stages the Mac Hosted Pi host
    Then staging is refused before writing any generated file

  Scenario: Substitution leaves no unresolved template tokens
    Given a full Open DeskOS checkout and an empty Mac home
    When an operator stages the Mac Hosted Pi host
    Then the LaunchAgent and helper contain no template tokens
    And the LaunchAgent passes plutil lint when plutil is available

  Scenario: Staging escapes XML and shell metacharacters
    Given a Mac home whose path contains an ampersand, a quote, a dollar sign and a number sign
    When an operator stages the Mac Hosted Pi host
    Then the LaunchAgent passes plutil lint when plutil is available
    And the helper is valid shell script and the private configuration keeps the exact roots

  Scenario: A failed LaunchAgent lint writes no generated file
    Given a Mac host whose plutil lint refuses the candidate
    When an operator stages the Mac Hosted Pi host
    Then staging is refused before any generated file reaches its final path
    And no temporary candidate remains

  Scenario: A staged Mac host answers one bounded control request
    Given a staged Mac Hosted Pi host
    When a version 1 list request is sent through its staged helper
    Then one correlated version 1 response is returned
    And the response reports an empty session list

  Scenario: A staged Mac host admits a new task and a further instruction
    Given a staged Mac Hosted Pi host with a deterministic offline task adapter
    When a new task starts at an absolute project through the staged helper
    Then the same task settles its first turn and accepts a further instruction
    And a list scoped to that project reports the same task

  Scenario: The CM5 target sample names the staged Mac helper
    Given the published CM5 target sample
    When the Personal Agent loads that sample as its target list
    Then it reports a Mac target with a remote host, an absolute helper and an absolute development root
