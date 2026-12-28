Feature: Active product components use replaceable plugin contracts
  Scenario: Startup selection preserves Shell service diagnosis
    Given default and selected Shell service diagnosis plugins use the existing composition and authenticated transport
    When public and CLI consumers request plugin states and declared health
    Then both implementations preserve runtime identities and exclude private health fields
    And invalid health and asynchronous rejections remain contained
    And unknown identities and state-changing requests remain refused
    And disabled health providers do not refresh or expose stale probes
    And shutdown removes the diagnosis endpoint

  Scenario: Startup selection preserves the UI control channel
    Given default and selected control plugins share the existing command policy and authenticated transport
    When the same public and CLI consumers request inventory and runtime changes
    Then both implementations preserve UI receipts and saved preferences
    And invalid channel tokens cannot dispatch UI commands
    And stopping control releases its endpoint and report listener
    And enabling control restores one listener with a fresh lifetime
    And replies retained from the stopped lifetime cannot certify new requests

  Scenario: Startup selection preserves UI diagnosis
    Given default and selected diagnosis plugins use the existing UI runtime report contract
    When the same public and CLI consumers request UI states
    Then reports accept only the current native client and matching request
    And invalid reports exclude private data
    And request limits and unavailable reasons remain unchanged
    And disabling diagnosis cancels pending probes and removes its listener
    And enabling diagnosis creates a fresh provider without changing UI state

  Scenario: Startup selection preserves the plugin management channel
    Given default and selected management plugins use the existing command policy and authenticated transport
    When the same consumers request inventory and runtime enable or disable
    Then lifecycle receipts and saved preferences remain unchanged
    And protected targets and invalid authentication cannot change plugin state
    And disabling management releases its listener without stopping managed plugins
    And enabling management restores the channel with a fresh signal

  Scenario: Runtime replacement preserves plugin contracts and resource ownership
    Given a running Host has a provider, its declared consumers, and independent plugins
    When a trusted controller replaces the provider with a compatible factory
    Then consumers release before the previous provider
    And the new provider starts before fresh consumers
    And independent plugins and saved enable preferences remain unchanged
    And incompatible contracts fail before cancellation or resource release
    When release fails or shutdown interrupts replacement
    Then no replacement factory starts before retained resources release
    When replacement startup fails and its resources release
    Then the previous factory and consumers return
    And failed replacement cleanup remains owned instead of starting another factory
    When disable and enable requests wait behind replacement release before shutdown
    Then neither queued request can allocate another factory after shutdown starts
    And a later startup applies the final enable preference

  Scenario: Independent Open DeskOS Link replacements preserve shared Pi consumers
    Given default, linked, and signed Open DeskOS Link sources use the declared raw transport
    When consumers request snapshots, machines, hosted sessions, and session events
    Then the wire messages and available or unavailable results remain unchanged
    And Pi Session Events preserves reported events and local fallback
    And source shutdown drains all pending requests before releasing its port
    And cancelling one request leaves independent requests available
    And cancellation after transport completion still suppresses public results
    And no replacement constructs the default client or imports Shell modules
    And owned Unix socket frames preserve CJK events and pending connection closure

  Scenario: Signed Camera revisions preserve source consumers and saved preferences
    Given a signed independent Camera source serves live or unavailable controlled frames
    When the Native CLI updates, rolls back, or removes the selected revision
    Then the running source remains unchanged until complete Host shutdown
    And a new Host executes the selected source revision or restored default
    And IPC frames, cached health, enable state, and unrelated preferences remain unchanged
    And unsigned updates preserve configuration bytes and both signed revisions remain verified after removal

  Scenario: Signed independent Camera preserves shared source consumers
    Given the Native CLI installs an independent Camera bundle with explicit trust and grants
    When the actual loader selects captured code and Shell service consumers request controlled frames
    Then frame values, health, throttling, failures, cancellation, and restart match the default source
    And the signed source uses the declared capture provider without constructing the default source
    And stored entry changes after discovery cannot change captured execution

  Scenario: Camera implementations use the same declared capture provider
    Given a Camera capability exposes bounded frame capture without constructing its default source
    When default and independent sources consume controlled raw JPEG bytes
    Then each implementation owns frame validation, cached state, throttling, and capture lifetime
    And provider construction performs no capture
    And existing command arguments, dimensions, frame values, and unavailable states remain unchanged

  Scenario: Camera replacement waits for owned captures before releasing its source
    Given default and independent Camera sources have a pending controlled capture
    When the Camera plugin is disabled
    Then shutdown waits for each owned capture to settle
    And capture ownership is registered before provider callbacks can request shutdown
    And late capture success cannot publish a frame or restore healthy state
    And no new capture starts after shutdown begins
    And enable constructs a new source only after the previous capture releases

  Scenario: Signed Weather revisions preserve consumer and selection behavior
    Given a signed independent Weather source serves cached or live consumers
    When the Native CLI updates, rolls back, or removes its selection
    Then the running source remains unchanged until complete Host shutdown and new composition
    And the newly composed source executes the selected revision or the restored default
    And IPC, Open DeskOS Data, cached health, cache bytes, and unrelated preferences remain unchanged
    And an unsigned update preserves configuration bytes and the running source
    And removal preserves both verified revisions

  Scenario: Weather source behavior belongs to its selected implementation
    Given default and independent Weather sources receive the same controlled provider and location inputs
    When the existing source scenarios and public consumers run against both implementations
    Then locations, labels, temperatures, cache, states, timeout, concurrent reads, and cancellation remain unchanged
    And the replacement owns request and cache behavior without importing the default Weather source
    And shared device-location and reading helpers remain explicit dependencies

  Scenario: Signed independent Weather preserves source consumers
    Given the Native CLI installs the independent Weather bundle with explicit trust and grants
    When the Host supplies Weather IPC, Open DeskOS Data, and cached health
    Then the signed implementation preserves the shared consumer and cancellation scenarios
    And executed source markers prove selection without the default source constructor
    And changes to stored files after discovery cannot change captured behavior


  Scenario: Signed WeRead revisions preserve consumer and selection behavior
    Given a signed independent WeRead source serves cached or live consumers
    When the Native CLI updates, rolls back, or removes its selection
    Then the running source remains unchanged until complete Host shutdown and new composition
    And the newly composed source executes the selected revision or the restored default
    And IPC, Open DeskOS Data, cached health, cache bytes, and unrelated preferences remain unchanged
    And an unsigned update preserves configuration bytes and the running source
    And removal preserves both verified revisions

  Scenario: Signed independent WeRead preserves source consumers
    Given default, linked, and signed independent WeRead sources receive the same isolated provider responses
    When consumers request highlights, readings, or cached health
    Then selection, synchronization, cover limits, cache data, availability, and cancellation remain unchanged
    And the signed source uses captured entry and projection modules without the default source constructor
    And corruption before discovery restores the actual default consumers
    And removal preserves verified revisions and restores the default after complete shutdown

  Scenario: Signed installed-package runtime preserves package consumers
    Given default and independently signed installed-package runtime factories use the same verified package revisions
    When consumers list packages, fetch documents, or publish declared data
    Then both factories preserve service responses, document policy, appearance, and data publication
    And the signed factory starts its captured runtime without the injected default start function
    And disable releases methods, active frames, and the owned listener before enable starts another runtime
    And unchanged package publications survive the restart

  Scenario: Signed Open DeskOS Data preserves declarations and published package values
    Given default and independently signed Open DeskOS Data factories consume the same declared reading ports
    When source plugins stop, restart, or change their readings
    Then consumers receive the same identities, values, availability, and source ownership
    And unchanged package publications survive dependency restarts
    And changed package revisions invalidate previous publications
    And cancelled catalog results cannot restore removed readings
    And the signed factory constructs its registry without the injected default factory
    And the existing read-only Open DeskOS Data Link refuses mutation commands

  Scenario: Signed App Manager owns its state and preserves intent behavior
    Given the default and independently signed App Managers use the same App catalog
    When consumers list Apps, switch foreground Apps, or roll back failed transitions
    Then both implementations return the same states, errors, traces, and transition records
    And the signed factory constructs its manager without the default injected factory
    And captured manager modules survive stored-file mutation after discovery
    And disable removes IPC handlers before enable creates a fresh manager
    And rejected or removed selections start the default composition

  Scenario: Signed Futu service replacement preserves consumer behavior
    Given the default and independent signed Futu service factories use the same local publisher protocol
    When installed service declarations and publisher states change
    Then IPC and Open DeskOS Data retain the same values, percentages, provenance, and availability
    And health excludes private holdings, errors, and authentication details
    And disable closes the owned listener before enable creates another source
    And removed or corrupt selections restore the default factory


  Scenario: Authenticated runtime management controls the native Shell UI
    Given the service connects to one native client
    When the CLI discovers or changes a UI plugin
    Then the client confirms its current state with a matching receipt
    And startup preferences remain unchanged
    And foreign clients and invalid receipts cannot certify a change
    And timeout or shutdown reports an uncertain outcome without replay

  Scenario: Runtime management resolves declared ownership before mutation
    Given independent authenticated runtime management channels publish plugin identities
    When the owner enables or disables a plugin through the runtime CLI
    Then the CLI selects its unique online runtime instead of its identity prefix
    And duplicate ownership or invalid inventories prevent mutation
    And inventory requests contain no voice, input, or private error data

  Scenario: Unified runtime management controls resident components
    Given Personal Agent has an independent authenticated management channel
    When the owner disables or enables a resident component through the runtime CLI
    Then its dependents follow the existing lifecycle graph
    And runtime changes preserve service and voice channel identity
    And service or channel changes leave management available for recovery
    And startup preferences and voice protocol records remain unchanged
    And control self-disable and foreign identities are refused
    Given saved preferences disable a resident provider or its startup fails
    When its independent management channel starts successfully
    Then management remains available to retry or enable that provider
    Given runtime initialization observes its cancellation signal
    When management disables that runtime during startup
    Then initialization drains and the runtime remains disabled

  Scenario: Resident runtime stop preserves its providers and drains voice work
    Given a Personal Agent runtime depends on a resident service and channel
    When the owner disables that runtime
    Then the Agent stops and active voice work drains
    And the service and channel remain owned by their running plugins
    And reactivation restores voice work with a new cancellation signal
    And late recording completion cannot submit a later capture
    And complete resident shutdown retains its existing resource release order

  Scenario: Unified runtime management controls only Remote Bridge transports
    Given the Bridge listener and independent transport plugins are running
    When the owner uses the runtime CLI to disable or enable one transport
    Then that transport completes lifecycle cleanup before the response
    And other transports and the Bridge listener remain available
    And listener and control identities cannot be stopped through this channel
    And existing input records and startup preferences remain unchanged

  Scenario: Explicit runtime management changes only the selected Shell service plugin
    Given an authenticated Shell service plugin control channel
    When the owner enables or disables a plugin with the runtime CLI option
    Then the host applies its dependency and cleanup rules before reporting success
    And startup preferences remain unchanged
    And unknown identities and control-channel self-disable are refused
    And failed cleanup reports failure without exposing private errors
    And lost responses report an uncertain outcome without automatic replay

  Scenario: Independent Pi source factories preserve consumer behavior
    Given default or independently linked Pi Sessions and Pi Events factories
    When consumers use their existing IPC and Open DeskOS Data endpoints
    Then reported sessions, local fallback, and Hosted Pi identity remain unchanged
    And event fallback follows the existing unavailable reasons
    And disabling one Pi source preserves the shared Open DeskOS Link and the other source
    And restart waits for retained reads and suppresses late results
    And removing the development links restores the default factories without deleting their source

  Scenario: Pi Events implements its public lifecycle without the default source factory
    Given the replacement receives Open DeskOS Link and a declared local event reader
    When reported event reads finish, fail, or require local fallback
    Then the replacement preserves complete responses and the existing fallback reasons
    And it imports no Shell modules and never invokes the default source constructor
    And cancellation drains reported and local reads before another instance starts

  Scenario: Pi Sessions implements aggregation without the default source factory
    Given a Pi Sessions factory with configured scan and Open DeskOS Link capabilities but no Shell module imports
    When consumers scan local, SSH, reported, or Hosted Pi sessions
    Then it preserves source precedence, identity deduplication, workspace summaries, and Open DeskOS Data projection
    And concurrent scans share one active request and later scans refresh
    And a reentrant provider shares that request and synchronous provider failures retain their rejection
    And cancellation drains every owned request even after a parallel request fails

  Scenario: Signed independent Pi Events preserves event consumers
    Given the Native CLI installs the event factory with publisher policy, trust, and exact grants
    When the Shell service loads its captured signed entry and event consumers read reported or local events
    Then it preserves the shared request, fallback, parser, error, and cancellation scenarios
    And changing stored entry bytes after discovery cannot change captured execution
    And corruption before discovery restores default event consumers through reported selection rejection

  Scenario: Signed independent Pi Sessions and Events preserve shared consumers
    Given the Native CLI installs both independent factories with publisher policy, trust, and exact grants
    When the Shell service loads both captured entries and consumers scan sessions and read events
    Then both factories preserve the shared aggregation, reading, request, error, and cancellation scenarios
    And changing stored entry bytes after discovery cannot change either captured factory
    And rejecting one corrupted selection restores only that default factory and preserves its independent peer
    And removal restores both defaults without deleting retained revision files

  Scenario: Signed Pi revisions preserve consumers after restart
    Given both independent Pi factories are installed with signed revision-specific execution markers
    When the Native CLI updates one factory or rolls it back
    Then its running instance and signed peer remain unchanged until complete Host shutdown
    And a new composition executes the selected entry and preserves session, event, and Open DeskOS Data responses
    And an unsigned entry update preserves configuration bytes and running consumers
    And removal restores defaults after shutdown without deleting either verified revision

  Scenario: A damaged independent link does not prevent replacement repair
    Given a selected development link has a missing declaration
    When the owner links an independent valid Shell service replacement
    Then the CLI reports the damaged plugin identity
    And it preserves that plugin preference and source files
    And it validates the remaining replacement dependency graph without executing entries
    And a replacement that requires the damaged provider fails without changing configuration

  Scenario: Pi cancellation closes only its owned Open DeskOS Link connections
    Given a shared Open DeskOS Link client has independent pending requests
    When a Pi reading plugin is cancelled
    Then its request connections close before its read completes
    And unrelated requests remain usable
    And protocol records retain their existing fields and authentication
    When the Open DeskOS Link plugin stops
    Then all its requests close before replacement
    And stopped or pre-cancelled requests create no new connection

  Scenario: Pi SSH cancellation retains the child until close
    Given a Pi Sessions source owns a running SSH collector process
    When its plugin is stopped or its parent signal is cancelled
    Then cancellation reaches the child process
    And an early abort callback does not certify child release
    And source stop completes only after the child closes
    And late collector data remains unavailable
    And normal snapshot and SSH failure responses remain unchanged

  Scenario: Pi reading plugins retain pending request ownership
    Given a Pi Sessions or Pi Events plugin has pending reads
    When the owner disables that plugin
    Then no new read or fallback scan starts
    And late responses report unavailable instead of live data
    And cleanup waits for every owned request before replacement
    And parallel requests remain owned when another request fails
    And existing callable ports and normal response contracts remain unchanged

  Scenario: A replacement consumes a linked extension without changing its public ports
    Given a trusted extension provides an internal versioned port
    And a replacement retains its built-in public port contract and requires that extension
    When the owner links the replacement and the Shell starts the complete composition
    Then linking validates the complete selected graph without executing entries
    And the extension starts before the replacement
    And existing IPC and Open DeskOS Data consumers receive the replacement values
    And missing dependencies, cycles, and conflicting ports fail before execution
    And rejected extensions cannot silently leave an invalid fallback graph

  Scenario: A damaged development link preserves independent startup selections
    Given independently linked service or appearance plugins
    And one selected link has an unavailable directory or invalid declaration
    When the Shell discovers startup plugins
    Then it reports that plugin identity without executing its entry
    And other valid linked plugins remain selected
    And failed discovery does not retain a reading namespace
    And strict discovery still rejects the invalid selection
    And global composition still rejects dependency and port conflicts

  Scenario: Diagnosis discovers Personal Agent through a runtime provider
    Given the Personal Agent channel plugin provides the resident client
    When diagnosis requests the personal-agent runtime port
    Then the provider returns the current resident plugin composition
    And an older or unavailable channel reports unavailable
    And stopping the provider prevents further requests

  Scenario: Plugin configuration mutations preserve complete state
    Given the configuration contains plugin preferences and development links
    When a write fails or another configuration writer holds the lock
    Then the previous complete configuration remains readable
    And the CLI reports failure without replacing another writer's state

  Scenario: Removing a development link preserves its source
    Given a development plugin is linked with a saved disable preference
    When its owner removes the plugin identity
    Then the next startup does not load its module
    And its source files and disable preference remain unchanged

  Scenario: Explicitly trusted development factories join Shell service composition
    Given a local development plugin declares its entry and requested capabilities
    When its owner links the directory with explicit trust and grants
    Then the next Shell service startup discovers its versioned ports
    And linking does not execute its module
    And disabled plugins do not execute their modules
    And new capabilities require new explicit grants
    And existing built-in behavior remains unchanged without development links

  Scenario: Service plugins report health for each declared service
    Given Futu has declared services with independent live or nonlive states
    When the diagnosis channel reads its health port
    Then each service keeps its health state and timestamp
    And aggregate health cannot hide a failed service behind a healthy service
    And holdings, credentials, and source error messages remain outside diagnosis
    And health reads do not refresh service declarations or listeners

  Scenario: Plugins report source health separately from lifecycle
    Given a running source plugin provides a synchronous health snapshot port
    When the authenticated diagnosis channel reads that port
    Then it reports source health separately from the running lifecycle state
    And diagnosis does not refresh the source or disclose its reading payload
    And a failed probe cannot prevent diagnosis of other plugins
    And disabling the source withdraws its health snapshot

  Scenario: Source plugins own independent reading factories
    Given a source plugin supplies its reading factory
    When the Host creates or replaces that source
    Then its reading port uses the same source instance as its IPC handlers
    And adding that factory requires no central source-name branch
    And existing source projections retain their values, states, and timestamps
    And an invalid reading factory fails before its ports become public
    And factory failure releases its IPC handlers and owned source

  Scenario: CLI and Host validate the same plugin declarations
    Given a local plugin manifest with identity, version, host, ports, and permissions
    When the CLI validates it or the Host registers its factory
    Then both use the same declaration rules
    And validation does not execute its entry module
    And validation grants no capabilities or trust
    And dependency availability remains a Host startup check

  Scenario: Saved plugin preferences control the next Shell startup
    Given the Plugin CLI has disabled a plugin in the local configuration
    When the Shell starts
    Then the service and UI use the same disabled plugin snapshot
    And environment disables remain effective even for a saved enabled plugin
    And invalid configuration is reported without preventing the Shell window
    And the CLI refuses to overwrite invalid configuration

  Scenario: The default composition preserves existing functions
    Given all packaged plugins use their default configuration
    When a supported Shell Host starts
    Then the existing pages, themes, readings, actions, and wire protocols remain available
    And installed package revisions and placement remain unchanged

  Scenario: Dependencies determine plugin startup
    Given plugins declare versioned provided and required ports
    When the host starts the composition
    Then providers start before their consumers
    And duplicate ports, missing required ports, and cycles fail before resources start

  Scenario: A plugin receives only its declared capabilities
    Given the host has granted specific capabilities
    When a plugin starts
    Then it receives only capabilities named in its manifest
    And it can resolve only its declared ports
    And a missing grant is reported as a plugin failure

  Scenario: Optional plugin faults remain isolated
    Given one plugin fails during creation or startup
    When the host completes startup
    Then unrelated plugins continue to run
    And required consumers report the unavailable dependency
    And optional consumers receive an unavailable port
    And allocated resources are released

  Scenario: Stop cancels startup and releases resources
    Given a plugin is awaiting an asynchronous startup operation
    When the host receives stop
    Then its cancellation signal is delivered immediately
    And completed resources are released once
    And no later plugin starts

  Scenario: A plugin can be disabled and enabled
    Given a running plugin has required and optional consumers
    When the host disables that plugin
    Then its consumers release their previous resources first
    And unrelated plugins retain their current instances
    And required consumers report unavailable
    And optional consumers restart without the port
    When the host enables that plugin
    Then its consumers use the new instance

  Scenario: Product extension points preserve existing contracts
    Given the default source, service, surface, theme, Agent, transport, and device plugins
    When one implementation is replaced through its declared contract
    Then its existing data, interaction, and protocol contracts remain unchanged
    And other components do not require business-specific changes

  Scenario: Host shutdown survives cleanup failures
    Given one plugin fails during shutdown
    When the host stops
    Then every other plugin still releases its resources
    And consumers stop before their providers
    And repeated stop requests retry failed phases without repeating successful phases

  Scenario: A failed consumer cleanup retains its providers
    Given a consumer still owns resources after shutdown fails
    When the host attempts to release its provider
    Then the provider retains its resources and withdraws its public ports
    And only the consumer cleanup can resolve its retained dependencies
    And replacement cannot create another instance over retained resources
    When a later shutdown completes consumer cleanup
    Then the provider releases its resources

  Scenario: Stop failure prevents destructive cleanup
    Given a plugin cannot finish stopping its work
    When the host requests shutdown
    Then destroy and registered cleanup wait for successful stop
    And independent plugins can complete their shutdown

  Scenario: Shell exit waits for plugin shutdown
    Given a Shell plugin has an asynchronous cleanup operation
    When the native Shell closes its child input
    Then the host postpones exit until plugin shutdown settles
    And repeated exit requests share the same shutdown operation
    And a pending startup receives cancellation before another plugin can start
    And the service reports shutdown failure with a nonzero exit status

  Scenario: Open DeskOS Data follows the active source instances
    Given Open DeskOS Data uses optional source ports and the installed package catalog
    When a source is disabled and enabled
    Then Open DeskOS Data releases its previous source reference
    And the next composition reads the new source instance
    And package synchronization completes before periodic service refresh starts

  Scenario: Service catalog refresh preserves ownership
    Given installed revisions declare service endpoints
    When the catalog changes
    Then the last declaration owns a duplicate service identifier
    And a successful refresh withdraws removed declarations
    And an unreadable catalog retains the last successful declarations

  Scenario: Appearance declarations preserve package themes
    Given packaged appearance declarations
    When the native Shell requests a package document with a Pixel theme
    Then the document includes Pixel tokens, font faces, and scoped styles
    And the same validated palette applies to installed packages

  Scenario: Signed Shell service startup uses verified bytes and existing lifecycle contracts
    Given the operator selected a signed Shell service revision with explicit grants
    When the Shell service reads its startup configuration and external publisher policy
    Then discovery verifies captured package bytes without executing entries
    And the selected factory and relative modules execute from captured verified bytes
    And stored mutations after discovery cannot change those executed modules
    And disabled or unauthorized selections execute no native entry
    And rejected revisions leave the default Shell service composition available
    And native and development selections cannot claim overlapping reading namespaces
    And quitting during discovery prevents factory startup
    And selected instances retain existing resource cleanup and reading contracts

  Scenario: Signed appearance replacements supply palette data only
    Given a signed appearance declaration from a trusted publisher
    When the service checks the selected revision
    Then the Shell receives its validated palette
    And an executable UI entry cannot replace a theme or surface
    And disabled or invalid selections retain the packaged appearance

  Scenario: Native CLI operations verify explicit publisher policy without executing entries
    Given the operator supplies a local signed bundle and an explicit public keyring
    When the operator installs or updates through the native Plugin CLI
    Then exact grants and explicit trust are required before selection changes
    And the CLI uses the Host state directory for verified revisions
    When the operator inspects or rolls back the selection
    Then the CLI verifies the selected revisions against the supplied publisher policy
    And malformed arguments or invalid signatures preserve the selected configuration
    And removal preserves stored revisions and source files
    And none of these commands execute plugin entries

  Scenario: Native revision selections retain authorization and recoverable history
    Given signed native revisions have verified identities and explicit operator grants
    When the operator installs or updates a native selection
    Then the atomic configuration records the selected revision and its authorization
    And update preserves public interfaces and the previous authorized revision
    When the operator rolls back
    Then the previous revision is verified again before selection changes
    And failed verification, conflicting ownership, or concurrent selection changes preserve the current selection
    And removal preserves source files, stored revisions, and unrelated preferences

  Scenario: Signed native revisions retain exact verified package bytes
    Given a Shell native bundle has an authorized publisher signature and a complete file inventory
    When the Host stores that bundle without executing its entry
    Then the revision contains the verified manifest, entry, and assets
    And source edits do not change the stored revision
    And every later revision read verifies the signature and file hashes again
    And unknown publishers, unauthorized identities, altered bytes, links, and unlisted files are rejected
    And a failed candidate does not change existing revisions or startup preferences

  Scenario: Plugin diagnosis reads the active host
    Given the Shell exposes its authenticated local diagnosis channel
    When the Plugin CLI requests diagnosis
    Then the response contains current Shell service plugin lifecycle states
    And saved preferences remain separate from runtime states
    And an unknown plugin or absent channel cannot report healthy
    And diagnosis cannot change plugin state
    When the diagnosis plugin stops
    Then its listener and client connections are released

  Scenario: Open DeskOS Data Link retains a listener after cleanup failure
    Given the link owns a listener or is awaiting listener startup
    When shutdown cannot close that listener
    Then the link retains its listener and its required data provider
    And a replacement link cannot start over retained resources
    When a later shutdown can close the listener
    Then the listener closes before its provider is released

  Scenario: A new source contributes readings through its declared port
    Given a source plugin provides a declared Open DeskOS Data reading port
    When the Shell service composition includes that declaration
    Then Open DeskOS Data registers its reading without a source-specific branch
    And disabling the source withdraws that reading
    And enabling the source binds its replacement instance
    And installed package publications remain unchanged


  Scenario: Invalid reading declarations preserve the retained registry
    Given the registry contains source readings and published package values
    When a source, service, or package contribution has an invalid or conflicting declaration
    Then that contribution fails before existing readings change
    And package values remain owned by their installed revisions

  Scenario: Service plugins own their reading projections
    Given service plugins provide declared reading factories
    When their service declarations change
    Then Open DeskOS Data reconciles their readings through the generic service contract
    And a disabled service provider withdraws only its owned readings
    And Futu holdings retain their existing state and percentage projection
    And other service providers can refresh when Futu is disabled
    And repeated ticks share one active refresh
    And shutdown waits for active refresh before releasing its provider
    And conflicting or invalid service declarations leave the registry unchanged
  Scenario: Invalid health snapshots consume asynchronous component failures
    Given a health snapshot has invalid root fields or too many components
    And its component structure contains rejected promises
    When the host reads the plugin health
    Then diagnosis reports an invalid health snapshot
    And no component rejection escapes into the Shell

  Scenario: Plugins route service notifications and initial Shell status
    Given the default Shell service plugin composition
    When a source publishes changed reading identities
    Then the notification plugin forwards those identities to the current Personal Agent
    When the native Shell connects
    Then the status plugin broadcasts the current Personal Agent status
    And that client receives the current Remote Link status
    When either provider is disabled
    Then new clients receive the existing unavailable or disconnected fallback
    When a provider is enabled again
    Then consumers use its replacement instance
    When either consumer plugin stops
    Then its retained callbacks cannot publish further messages
    And stopping the notification plugin does not stop the Personal Agent

  Scenario: Trusted composition replaces a built-in plugin implementation
    Given a replacement preserves its built-in identity, host, kind, and provided ports
    When the Shell service composition receives that replacement
    Then it registers only the replacement implementation for that identity
    And Open DeskOS Data and IPC use the replacement source instance
    And disabling and enabling it creates a new instance with the same reading identity
    When a replacement changes its external ports or has an invalid dependency graph
    Then composition fails before any plugin factory runs
    When an added development plugin conflicts with a valid replacement composition
    Then the composition retains the replacement and excludes the conflicting additions

  Scenario: Weather replacements preserve readings and resource ownership
    Given the default Weather source or an independent trusted replacement
    When IPC and Open DeskOS Data read live, stale, unavailable, or unconfigured snapshots
    Then both consumers retain the same reading identity, values, and availability
    And cached health does not initiate a provider request
    When the Weather plugin stops during a weather or location request
    Then it cancels owned requests and waits for their completion
    And late responses cannot write cache data or notify consumers
    And an enabled replacement starts with a new source instance
    And cleanup failure prevents another instance from acquiring its resources

  Scenario: A development link explicitly replaces a built-in Shell service plugin
    Given a trusted local replacement preserves its built-in identity and external ports
    When the owner links it with the replace option and all capability grants
    Then linking records the replacement without executing its module
    And the next Shell service composition selects that implementation once
    And the replacement can retain its owned built-in reading identities
    And it cannot claim another built-in source reading
    When the owner removes that link
    Then the next composition restores the original implementation
    When a saved replacement changes its external contract
    Then startup excludes it before module execution

  Scenario: Camera plugin health reads only the cached source state
    Given a Camera source has an existing cached state
    When diagnosis reads the Camera plugin health
    Then it does not refresh the source or access camera hardware
    And a live cache reports healthy with the captured time and cached-frame reason
    And an unavailable cache reports failed source health
    And missing or unknown source state remains unknown
    And the response contains no image, device path, or capture error

  Scenario: Existing Camera replacements remain compatible with optional diagnosis
    Given a saved Camera replacement provides the previous Camera source port
    When the built-in Camera adds its health port
    Then the replacement still passes composition validation
    And its undeclared health remains unknown
    And no unrelated or missing functional port becomes compatible

  Scenario: A linked Camera replacement preserves cached frame behavior
    Given the default Camera and an independently linked replacement use controlled frame providers
    When clients request frames through the existing IPC channel
    Then both return the same live or unavailable frame fields
    And both retain the minimum capture interval and reject invalid frame bytes
    And health reads the cached state without capturing frames
    When the plugin is disabled and enabled again
    Then its handler is removed and a new source starts with unavailable state
    When the replacement link is removed
    Then the default Camera factory is selected on the next startup

  Scenario: A service diagnosis request uses a negotiated publishing connection
    Given an authenticated declared service negotiated runtime diagnosis
    When the Shell requests its runtime report
    Then only the matching bounded response completes that request
    And normal service snapshots retain their existing behavior
    When the peer disconnects or does not answer before the deadline
    Then diagnosis fails without retaining pending requests
    Given an older service did not negotiate diagnosis
    When the Shell requests diagnosis
    Then no diagnosis command is sent to that service

  Scenario: A selected available runtime plugin is independent of unavailable runtimes
    Given the requested Python plugin reports its current running state
    And unrelated runtime channels are unavailable
    When the operator diagnoses that plugin identity
    Then the CLI preserves the full diagnostic response
    And its exit status depends on the selected plugin

  Scenario: A linked WeRead replacement preserves highlight consumers
    Given default WeRead and an independently linked source use controlled API responses and cache files
    When clients request highlights through IPC and Open DeskOS Data
    Then both preserve highlight selection, book cooldown, cover limits, cache reuse, and resync timing
    And both preserve empty, error, and unconfigured states
    When the plugin is disabled and enabled again
    Then its handler and reading are removed and restored with a new source
    When the replacement link is removed
    Then the default source is selected on the next startup

  Scenario: WeRead replacement waits for requests owned by the previous source
    Given WeRead has pending notebook or cover requests
    When its plugin is disabled and enabled again
    Then it aborts requests and waits for their settlement before creating another source
    And late responses do not publish state or write cache files
    Given one bookmark request fails while another remains pending
    When the plugin stops
    Then it retains the pending request until that request settles

  Scenario: Concurrent WeRead consumers retain completion order
    Given IPC and Open DeskOS Data request different cached highlights concurrently
    When their cover responses complete in reverse request order
    Then each consumer receives its selected highlight
    And the last completion remains the cached source state
    And concurrent requests are not combined into one selection

  Scenario: System channel clients retain failed stop responsibility
    Given a Personal Agent or Remote Link client fails during stop
    When the operator disables and enables that plugin
    Then the host retries the actual client stop before creating another instance
    And independent channel plugins remain running
    When client stop succeeds
    Then registered cleanup does not stop the released client again

  Scenario: Hydra retains its MQTT client until shutdown completes
    Given Hydra owns a connected MQTT client
    When its plugin stops
    Then shutdown waits for the MQTT completion callback
    And late MQTT events cannot change readings or publish updates
    And stopped snapshots cannot reopen the client
    When MQTT shutdown fails
    Then the source retains the client and blocks replacement
    And another shutdown request cannot certify release through the SDK shortcut

  Scenario: Hydra replacements preserve real SDK traffic through a controlled local endpoint
    Given default, linked, and signed Hydra sources use the canonical installed MQTT SDK
    And a task-owned endpoint listens only on loopback at an ephemeral port
    When sources subscribe and receive retained and live MQTT packets
    Then IPC, Open DeskOS Data, and cached health preserve values and availability
    And every source subscribes to its configured root
    When the Host stops
    Then the SDK connection and owned endpoint close before temporary state is removed
    When cancellation interrupts a callback that cannot finish
    Then fixture cleanup still closes its owned endpoint and reports cancellation
    And failed endpoint closure preserves temporary state

  Scenario: Independent Hydra sources receive the canonical MQTT connector capability
    Given the Shell service grants the Hydra source capability with a canonical MQTT connection primitive
    When an independent linked or signed source starts without a test-only connection option
    Then it uses that primitive without constructing the default source
    And MQTT resolution, connection options, parsing, consumers, and connection ownership retain their contracts

  Scenario: Signed Hydra revisions preserve consumers and saved preferences
    Given signed independent Hydra sources provide controlled live, stale, unavailable, or unconfigured readings
    When the Native CLI updates, rolls back, rejects an unsigned update, or removes the selection
    Then the running source remains unchanged until complete Host shutdown
    And the next Host executes the selected version or restored default
    And IPC, Open DeskOS Data, cached health, enable preferences, and unrelated preferences preserve their values
    And shutdown closes each controlled client before another source starts
    And both retained signed revisions remain verified and unchanged

  Scenario: Linked and signed Hydra replacements preserve read-only MQTT consumers
    Given default Hydra and independent linked and signed sources use controlled MQTT clients
    When clients receive retained and live readings through the same topic contract
    Then IPC and Open DeskOS Data preserve values, timestamps, stale states, diagnostics, and availability
    And connection retries retain the existing interval and subscription settings
    And signed source execution uses captured verified bytes without the default parser or factory
    And atomic summaries, invalid messages, soil limits, and watering status preserve the protocol contract
    When the plugin stops
    Then both implementations wait for release and retain failed ownership
    When the replacement link is removed
    Then the next startup restores the default factory

  Scenario: Hydra health does not start a connection retry
    Given Hydra connection creation failed and its retry interval has expired
    When the operator reads plugin health
    Then health reports cached availability without creating a connection
    When a normal consumer requests a snapshot
    Then connection creation follows the existing retry policy

  Scenario: A linked appearance declaration replaces its packaged identity
    Given a trusted linked appearance declares its existing theme port and local tokens
    When the Shell starts
    Then the service and native UI select the same validated declaration
    And theme selection, saved preferences, fonts, and installed package context retain their contracts
    And no external script or stylesheet executes
    When the declaration is invalid or its link is removed
    Then the default appearance remains available

  Scenario: Quota plugins retain their pending request ownership
    Given a Quota plugin has pending provider reads
    When the operator disables that plugin
    Then its signal cancels provider requests and cleanup waits for their settlement
    And no new read or replacement instance starts before cleanup completes
    And late responses cannot return live quota data

  Scenario: An external Quota replacement preserves consumers
    Given the default Quota plugin and an independently linked replacement use controlled provider responses
    When clients read quota through IPC and Open DeskOS Data
    Then both retain account identities, quota windows, percentages, reset times, and availability states
    When the replacement link is removed
    Then the next startup restores the default Quota plugin

  Scenario: An independent Quota implementation uses only declared capabilities
    Given a Quota replacement cannot import Shell implementation modules
    When its declared provider returns quota values or fails during concurrent reads
    Then it preserves public source and reading ports without private dependencies
    And omitted measurements remain omitted instead of becoming inferred values
    And shutdown drains every retained read and suppresses late successes and failures
    And same-turn cancellation prevents queued provider requests
    And a signed selection preserves behavior after stored entry bytes change following discovery

  Scenario: Signed Quota revisions preserve consumers through release operations
    Given a signed independent Quota factory runs with declared provider responses
    When the operator updates, rolls back, or removes its stored selection
    Then the running instance changes only after the composition restarts
    And every selected revision preserves IPC responses and Open DeskOS Data readings
    And an unsigned update preserves the previous selection and running instance
    And removal restores the default factory without deleting retained revision bytes

  Scenario: Shared enable preferences reach each JavaScript runtime
    Given the Plugin CLI saves enable preferences in the common plugin configuration
    When Personal Agent, Hosted Pi, or Remote Bridge starts or inspects its declarations
    Then each runtime applies the same saved disable preferences and environment exclusions
    And a disabled plugin does not execute its factory or start dependent components
    And unrelated plugins retain their existing behavior
    When the operator enables that plugin through the same CLI
    Then the next startup restores it unless an environment exclusion remains
    And the command does not change the running runtime

  Scenario: Authenticated Shell service activation uses the current signed selection
    Given a running Shell service plugin has a trusted signed revision selected on disk
    When the operator activates that identity through the existing authenticated control channel
    Then the Shell service reads the current configuration and publisher policy again
    And the Shell service captures verified bytes before releasing the previous factory
    And consumers restart through the existing Host replacement contract
    And the receipt identifies the selected revision and running version
    And activation does not change saved preferences
    When trust, grants, integrity, host, or enabled state prevents activation
    Then activation fails without releasing the running implementation
    And private errors do not appear in the control response

  Scenario: Shell service activation preserves recovery and shutdown ownership
    Given activation waits for signed capture or resource release
    When shutdown aborts the control capability
    Then activation cannot construct another factory
    And the request does not report success
    When a candidate fails during startup
    Then the existing Host cleanup and rollback rules apply
    And activation reports failure even if the previous factory recovers

  Scenario: Authenticated Shell service restoration selects the built-in implementation
    Given a running Shell service plugin uses an independent signed implementation
    When the operator restores its built-in default through the authenticated control channel
    Then the Host releases affected consumers before replacing the factory
    And the default and its consumers preserve their public behavior
    And the receipt identifies the built-in version without claiming a signed revision
    And saved selections and publisher policy remain unchanged
    And restoration does not require a valid external publisher policy
    When old resources cannot release or default startup fails
    Then restoration reports failure and retains the existing Host recovery rules
    And the control plugin and extension-only identities cannot select an invented default

  Scenario: Default restoration recomposes a valid changed startup contract
    Given a trusted startup replacement has different dependency or compatible port declarations from its built-in default
    When the operator restores the default
    Then the Host validates the candidate dependency graph before releasing any resource
    And consumers of old or new provided ports restart with the selected default
    And a failed default restores the previous graph after complete candidate cleanup
    And cycles, missing required ports, and duplicate providers fail before cancellation
    And malformed saved configuration cannot prevent the authenticated default restoration command

  Scenario: Runtime replacement preserves declared in-memory state
    Given affected instances declare compatible synchronous state handoff hooks
    When a Host replaces their factories
    Then it captures detached state before old resources release
    And it restores state before candidate startup and port publication
    And failed candidates cannot mutate the retained recovery snapshot
    And rollback restores the previous factory with the same state
    And failed release retains the snapshot for explicit recovery
    And ordinary disable and enable starts fresh state

  Scenario: Invalid asynchronous state hooks remain owned until settlement
    Given a state hook returns unfinished asynchronous work
    When the Host refuses that unsupported hook
    Then it waits for that work before releasing the instance or starting recovery
    And the refusal keeps the original recovery state intact

  Scenario: Stateful consumers retain state when a legacy provider changes
    Given a provider has no state handoff hooks
    And its consumer declares compatible synchronous state handoff hooks
    When the Host replaces the provider or recovers from failed candidate startup
    Then the consumer retains its state and receives the current provider
    And a complete Host restart creates fresh consumer state

  Scenario: Selected diagnosis preserves the existing public consumer
    Given the default or an independent Futu diagnosis plugin uses the same source port
    When the public diagnosis channel requests the Futu publisher
    Then both implementations return the same available runtime and plugin state
    And diagnosis does not change source readings
    And unavailable sources and failed probes retain their existing reasons

  Scenario: Diagnosis replacement preserves source lifetime
    Given a selected diagnosis plugin has an active source request
    When the Host disables diagnosis
    Then the request receives the cancelled plugin signal
    And retained diagnosis ports use that cancelled signal
    And the source remains available to other consumers
    When the Host enables diagnosis
    Then another request uses a fresh signal

  Scenario: Selected diagnosis reaches the existing Python publisher
    Given the actual Python publisher reports through the owned Futu source
    When the default or independent diagnosis plugin handles public and CLI requests
    Then both consumers report the running Python publisher
    And the same source retains its live reading
    And the publisher closes without a service error

  Scenario: Selected diagnosis preserves public consumers and task control
    Given the default or independent diagnosis plugin uses the actual task composition
    When public and CLI consumers request Hosted Pi diagnosis
    Then both consumers report the same running task service
    And ordinary task requests still work before and after diagnosis shutdown
    And unavailable legacy diagnosis does not disclose private errors

  Scenario: Selected diagnosis preserves probe ownership
    Given endpoint discovery changes from unavailable to an active task socket
    When the selected diagnosis plugin starts a request and the Host stops
    Then the pending request and retained port report stopped
    And the task socket remains available

  Scenario: Selected resident diagnosis preserves client authority
    Given the default or independent resident diagnosis plugin uses the authenticated Personal Agent client
    When public and CLI consumers request runtime diagnosis
    Then both consumers retain current runtime states and exclude private errors
    And diagnosis does not toggle the resident service
    And disabling diagnosis cancels its request without stopping ordinary client control
    And legacy clients retain their explicit diagnosis limits

  Scenario: Selected Remote Bridge diagnosis preserves input authority
    Given the default or independent bridge diagnosis plugin uses the existing Remote Link client
    When public and CLI consumers request single-adapter or multiple-transport diagnosis
    Then both consumers retain current transport states and exclude private errors
    And diagnosis sends no transport input or Shell state
    And stopping diagnosis leaves the input client owned by its provider

  Scenario: Repeated native staging verifies an existing revision
    Given a signed revision already exists in the native store
    When publication encounters a directory collision reported as a permission error
    Then staging succeeds only after verification of the existing revision
    And a missing or corrupt destination cannot produce success
