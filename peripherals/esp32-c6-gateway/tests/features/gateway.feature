Feature: NanoC6 firmware packaging
  Scenario: Run gateway checks from the repository without hardware
    Given the host has Node.js, Python and a C11 compiler
    When the operator runs the gateway test command
    Then the host checks USB framing, radio recovery, bundle metadata and the simulated serial device
    And the command does not open a physical port or require ESP-IDF

  Scenario: Build the gateway with the selected SDK
    Given ESP-IDF v6.1.1 targets esp32c6 with a clean build directory
    When the compiler builds the gateway with the managed cJSON component
    Then the USB serial driver configuration and ESP-NOW callbacks match the SDK declarations
    And the build produces the application, bootloader and partition table without a connected device
    And the flash addresses match the NanoC6 bundle layout

  Scenario: Package firmware built with the selected SDK
    Given the gateway build identifies ESP-IDF v6.1.1
    When the operator packages an ESP32-C6 build
    Then the bundle records the toolchain and project version
    And each binary retains its flash address and SHA-256 digest

  Scenario: Reject a different target or SDK
    Given the build targets another chip or a different ESP-IDF revision
    When the operator requests a NanoC6 bundle
    Then the command fails before it creates the destination

  Scenario: Reject a mixed or incomplete gateway build
    Given the project, version, flash plan or binaries do not match the gateway build
    When the operator requests a NanoC6 bundle
    Then the command fails before it creates the destination
    And an application from an older build fails even if its file name matches

  Scenario: Check the installed gateway against the selected bundle
    Given the operator selects a board and its candidate bundle
    When the board reports a different firmware or project version
    Then the check fails before it sends test commands
    And Python optimization cannot disable the checks or skip USB requests

  Scenario: Reject contradictory or unrelated USB replies
    Given a gateway reply has the expected request ID
    When the reply type or result conflicts with the command
    Then the acceptance check fails before it sends another command
    And only a ping reply with ok set to true counts as a successful ping
    And only an error reply with ok set to false proves rejection

  Scenario: Recover from a disconnected USB session
    Given an incomplete command or an oversized line is pending
    When USB disconnects and the host reconnects
    Then the gateway discards the pending input
    And it accepts the first complete command from the new session

  Scenario: A failed peer reset does not block USB
    Given the gateway has an encrypted peer
    When the radio cannot count, fetch or remove its peers
    Then the gateway rejects reconfiguration and continues to answer USB pings
    And the previous peer cannot send or receive data through the gateway
    And an operator can retry configuration after the radio recovers

  Scenario: A radio query fails during bench acceptance
    Given a connected gateway cannot report its channel or peer count
    When the host requests gateway status
    Then it receives an error instead of an unprovisioned radio status
