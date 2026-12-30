Feature: A Service Plugin's data keeps arriving for as long as the service does

  Scenario: Widgets and Overview respond to the same source update
    Given Overview and a Widget display an earlier measurement
    When their shared source publishes a new measurement
    Then the Shell notifies the Widget and Personal Agent with the same reading identity
    And the Widget reads the current source without waiting for its periodic timer
    And an update during that read schedules one more read
    And a released Widget ignores retained notifications and late reads

  Scenario: Continuous source updates cannot postpone Overview indefinitely
    Given Overview has selected a source fact
    When source updates arrive more frequently than once per second
    Then Overview checks the latest reading within one second of the first update
    And numeric updates do not request another model selection during its cooldown

  # The shell listens for the plugin and the plugin publishes; nothing here polls
  # a provider. These scenarios are about the seam staying answerable over time:
  # a listener that failed to bind is not a running listener, a declaration that
  # moved is followed, and a plugin that went away stops claiming to be live.

  Scenario: A service that could not listen is asked again
    Given a declared service whose endpoint cannot be bound
    When the obstacle is gone and the Shell refreshes its services
    Then the Shell listens on that endpoint
    And a plugin connecting there is answered

  Scenario: One service that cannot listen does not silence the others
    Given two declared services and an endpoint that cannot be bound for the first
    When the Shell refreshes its services
    Then the second service is listening
    And the refresh still states why the first one is not

  Scenario: A declaration that moved is followed
    Given a declared service the Shell is already listening for
    When its declaration names a different endpoint
    Then the Shell listens on the new endpoint
    And the previous endpoint is no longer served

  Scenario: A plugin that went away stops claiming to be live
    Given a service that published a snapshot
    When the plugin's connection closes
    Then the service reports its last measurement as stale rather than live
    And that measurement is still available to be shown dimmed

  Scenario: A plugin that comes back is live again
    Given a service whose plugin connection closed
    When the plugin reconnects and publishes again
    Then the service reports live

  Scenario: One desk that dropped does not stop the others
    Given a poller feeding two desks and one desk's connection has been reset
    When the poller publishes a snapshot
    Then the desk that is still reachable receives it
    And the reset desk is reported as the failure it is

  Scenario: A removed catalog declaration is withdrawn from the Shell
    Given the Shell has refreshed an installed service declaration
    When that declaration is absent from a later readable catalog
    Then the Shell stops listening for that service
    And Open DeskOS Data no longer lists the removed service

  Scenario: Shell services stop when the application quits
    Given the Shell has started its Remote, Hydra, and service sources
    When the desktop service receives a shutdown request
    Then each source stops exactly once

  Scenario: Failed Futu listener release retains cleanup ownership
    Given a default or signed selected Futu service with an active listener
    When endpoint withdrawal fails during Host shutdown
    Then the service retains its listener and required catalog for cleanup retry
    And Host startup refuses to allocate another implementation
    And concurrent listener stops wait for the same close operation
    When endpoint withdrawal succeeds on retry
    Then shutdown releases the listener and catalog
    And a later Host start can listen again

  Scenario: A pending service listen cannot resurrect after quit
    Given the Shell is starting a declared service listener
    When the application stops before that listener finishes
    Then the listener closes as soon as it finishes
    And the stopped Shell has no service listener

  Scenario: An explicit service start restarts after stop
    Given the Shell has stopped its service listener
    When the Shell explicitly starts the service again
    Then the service listener is available again

  Scenario: An unreadable catalog cannot prove a service was removed
    Given the Shell has refreshed an installed service declaration
    When a later catalog read fails
    Then the last successfully read service declaration remains available

  Scenario: Replacement coordinators preserve service delivery
    Given default or independent refresh, notification, and frame status plugins
    When the Shell selects them through its desktop service composition
    Then refreshes retain provider order and reconcile Open DeskOS Data readings
    And a failed provider or diagnostic does not silence another provider
    And overlapping refresh requests share the active operation
    And shutdown waits for that operation before releasing providers
    And notifications retain reading identities and provider results
    And initial frame messages retain their destinations and unavailable states
    And stopped plugins reject updates from retained ports and callbacks

  Scenario: An incompatible OpenD gateway invalidates the last reading
    Given a poller has published a reading over a Unix socket or authenticated Windows pipe
    When the poller reports a rejected OpenD handshake
    Then the Shell shows an unavailable service without a current reading
    And replaying the last successful reading cannot clear that error
    And a delayed snapshot retains its measurement time and stays unavailable
    And only a fresh data record restores the live state

  Scenario: A service reports its measurement time
    Given the poller places the time in its snapshot
    When a data record arrives
    Then the Shell uses the record time if present and otherwise uses the snapshot time
    And an invalid timestamp cannot replace the last accepted measurement
    And the Shell rejects a time outside the range of a JavaScript Date in either field

  Scenario: The poller clock runs ahead of the Shell clock
    Given the poller sent a measurement dated one hour ahead
    When no newer measurement arrives for more than three minutes
    Then the Shell reports the old measurement as stale
    And a new measurement after a clock correction can restore the live state

  Scenario: A clock correction cannot make an old measurement current
    Given the Shell received a normal measurement and then several measurements dated one hour ahead
    When the poller reports an error or disconnects
    Then replaying the normal measurement cannot restore the live state
    And a new measurement from the corrected clock can restore it
    When the Shell clock reaches the time of each earlier fast measurement
    Then replaying any of those measurements still cannot clear an error
    And a new measurement between those times restores the live state

  Scenario: A replacement listener waits for a new measurement
    Given a service has a live reading
    When its revision or endpoint changes
    Then the Shell stops showing the previous reading as live
    And it reports syncing even if it cannot resolve the new endpoint yet
    And a new connection cannot restore it by replaying the previous measurement
    And a new measurement restores the live state
