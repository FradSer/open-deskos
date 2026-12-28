Feature: Devices in a native MyGo window
  The owner manages the NanoC6 gateway and Hydra from Devices.
  The host owns controller commands, tokens and authorization.

  Scenario: Gateway status and checks stay separate from Remote readiness
    Given the gateway is available and the S3 is synchronizing
    When the owner checks the gateway
    Then one ping reaches the Bridge
    And a late reply does not replace the latest disconnected status

  Scenario: Association uses only a paired controller
    Given the device service lists the paired controllers
    When the owner associates a controller or removes its association
    Then the Shell cancels outstanding control before it changes the association
    And a controller that disappeared before the change cannot be selected

  Scenario: A review is local to the active Devices window
    Given the service reports live telemetry and permits remote control
    When the owner reviews watering or a stop request
    Then the Shell displays only the matching host summary
    And only a second action before expiry can confirm that token
    And the Shell does not send a second confirmation or expose the token

  Scenario: Presence ends on navigation or window deactivation
    Given a review is pending in the active Devices window
    When the window becomes inactive, the connection closes or the owner leaves Devices
    Then the Shell clears the confirmation and stops its visibility heartbeat
    And a late response cannot restore the confirmation

  Scenario: Control follows the latest source
    Given a live Hydra association
    When the controller, token, sequence support or control availability changes
    Then the earlier confirmation cannot send a command
    And the owner can still read available telemetry

  Scenario: A four-hour plan uses increasing offsets
    Given the controller supports plans
    When the owner sets the plant, season, offsets, intents and day or night labels
    Then the Shell reviews one to four entries within the next 240 minutes
    And a routine pause reviews an empty plan
    And the Shell reports acknowledgements separately from physical execution

  Scenario: Active controls fit a compact display
    Given a narrow active Devices panel with telemetry and a four-hour plan
    When the owner scrolls between the gateway, plan and review controls
    Then every primary action remains inside the panel width
    And control labels and touch targets remain available in light and dark modes

  Scenario: Read Remote and P4 status without capture
    Given the desktop service can check the configured camera path
    When the State Bar updates or I refresh Devices
    Then I can distinguish Remote USB, wireless, synchronizing and disconnected states
    And I can see whether the P4 camera was detected
    And a cached frame time stays separate from the device status
    And the status request never opens the camera or returns frame data

  Scenario: Keep input available when a peripheral disappears
    Given a Remote and a P4 camera were detected
    When the device path disappears or the service disconnects
    Then the old device state cannot indicate a current connection
    And I can still navigate with the keyboard and touch controls
