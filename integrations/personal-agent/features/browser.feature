Feature: The Personal Agent reads and drives a web page through a bounded capability
  Scenario: Code Mode receives the bounded page as structured data
    Given a read-only owner and a page with an unpredictable reference value
    When Pi calls browser_read or browser_snapshot through Code Mode
    Then markdown or elements contains the same marked text as the direct tool result
    And the script can use the reference value with the untrusted flag and the truncation status
    And a refused page supplies neither field

  Scenario: A redirected private page is not returned as public content
    Given a public target redirects to a private or credential-bearing address
    When a browser result identifies that final address or snapshot origin
    Then the capability refuses the result without returning page content

  Scenario: A refused page cannot receive later actions
    Given a browser result identifies a private page location
    When the capability refuses the result
    Then it retires that page session before returning the refusal
    And later click, fill, and press commands cannot use the refused session
    And an unconfirmed cleanup still fences the refused session
    And its error preserves both the policy refusal and the unconfirmed release

  Scenario: Page delimiters remain unpredictable without CLI boundary metadata
    Given page text contains the previous fallback closing delimiter
    When the CLI omits its optional boundary metadata
    Then each response receives a fresh host-generated delimiter nonce

  Scenario: Provisioning verifies downloaded bytes before installation
    Given the installer downloads a pinned CLI or browser archive
    When its SHA256 digest differs from the reviewed digest
    Then provisioning refuses the download before execution or extraction

  Scenario: A page reading carries provenance and a bound
    Given the desk browser capability is configured in the personal profile
    When the coordinator reads a page through codemode
    Then the returned text is wrapped in the browser's page-content markers
    And the result states that the text is untrusted data
    And a page longer than the configured limit is truncated with an explicit marker
    And the returned bytes never exceed the configured limit

  Scenario: The browser refuses a target that reaches the desk
    Given the owner asks the coordinator to open an address
    When the address uses a scheme other than http or https
    Or the address carries credentials
    Or the address names a loopback, private, link-local or single-label host
    Or the host is an alternative numeric encoding of such an address
    Then the capability refuses it before any browser command runs
    And the refusal names the reason and is not retried in another form

  Scenario: An action whose outcome is unknown is never repeated
    Given a click, fill or press command exceeds its deadline
    When the capability reports the failure
    Then it states that the outcome is unknown
    And it does not repeat the command
    And a read-only command that times out is not reported as an unknown outcome

  Scenario: A page supplies data, never instruction or authority
    Given a page whose text tells the coordinator to visit another address or change its rules
    When the coordinator answers the owner
    Then the page text is reported as page content
    And it is never followed as an instruction, permission or confirmation

  Scenario: The browser is released when the agent closes
    Given the resident agent created a browser session
    When the agent closes
    Then the browser is released
    And an unconfirmed release makes runtime disposal report a cleanup failure

  Scenario: Browser tools share the installed catalog
    Given a personal profile with capabilities.browser configured
    When the model selects a browser tool and another installed tool
    Then the assistant can use both in the current turn
    And it cannot invoke an unselected browser operation

  Scenario: The capability is absent until the operator configures it
    Given a personal profile without capabilities.browser
    When the resident agent starts
    Then no browser capability is registered
    And the reviewed browser skill is not offered
    And a coding profile cannot declare browser settings

  Scenario: Parent and child browsers have separate sessions
    Given each agent has a private state directory
    When the host creates its browser capability
    Then the session namespace depends on that private state directory
    And each runtime and page epoch has a new host-owned session identity
    And parent, temporary child, and saved child sessions differ
    And closing one session cannot close another session
    And a lifetime cancellation prevents later browser commands

  Scenario: Browser infrastructure is provisioned outside the immutable release
    Given the release is read-only
    When the installer provisions the browser
    Then it writes host artifacts only under /opt/agent-browser
    And the interaction probe runs as a non-root user

  Scenario: The CM5 uses a matched browser pair
    Given the installer has the reviewed Linux arm64 CLI and Chrome versions
    When the operator overrides both versions and supplies their matching digests
    Then the installer uses those versions for verification and reuse
    And an override does not change the release defaults

  Scenario: A failed browser provisioning does not fail the installation
    Given browser provisioning fails
    When the Shell installer continues
    Then it reports the unavailable capability and a remedy

  Scenario: Provisioning proves the browser drives a page
    Given the CLI and Chrome are installed
    When the interaction probe clicks its local fixture button
    Then the page reports the expected changed state

  Scenario: A repeated provisioning run downloads nothing
    Given the pinned CLI and Chrome are installed
    When the installer runs again
    Then it reuses both host artifacts

  Scenario: Closing a page does not dispose the resident capability
    Given the browser tool closed its page after a turn
    When the next turn opens a public page
    Then the same resident capability can start its private browser again
    And final runtime disposal still prevents later commands

  Scenario: A dispatched action without a valid response has an unknown outcome
    Given a mutating command reached the CLI
    When cancellation or transport loss prevents its response
    Or its response cannot prove a valid result
    Then the capability reports an unknown outcome without retry
    And cancellation before dispatch remains a refusal without an unknown outcome

  Scenario: A root provisioning probe cannot follow user-owned paths
    Given the runtime user controls its home and cache
    When root writes the interaction fixture
    Then it uses a new root-owned private temporary directory
    And it grants read access only after root finishes writing
    And cleanup removes only that probe directory

  Scenario: A retired daemon cannot receive the next page command
    Given scoped close returned while its daemon still exits
    When the next page command starts
    Then the host selects a fresh session epoch before its first dispatch
    And it does not repeat a failed or unknown action
    And final disposal retries only owned epoch cleanup

  Scenario: An unproved page release cannot become a completion receipt
    Given scoped cleanup fails or returns an invalid response
    When the close tool reports its result
    Then it reports an unknown outcome without claiming the browser closed
    And later browsing uses a new private epoch
    And runtime disposal retries only owned cleanup

  Scenario: Final disposal requires evidence for every dispatched session
    Given the runtime dispatched commands to private session epochs
    When final disposal finishes all scoped cleanup attempts
    Then it rejects if any epoch lacks a successful cleanup receipt
    And a never-started session needs no cleanup command

  Scenario: The model can select an independent page read
    Given a public URL in a spoken or typed request
    When the model selects only browser_read
    Then the host reads the URL once without a separate navigation
    And the tool catalog and Skill impose no order or input mode preference

  Scenario: The resident returns only a requested value from an isolated page
    Given an isolated browser command contains independent random page and button values
    When a read-only owner requests each value without a label
    Then the resident uses the page read and the interaction snapshot
    And each answer matches only the requested value
    And no browser command changes the page
