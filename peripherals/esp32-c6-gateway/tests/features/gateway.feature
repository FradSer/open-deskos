Feature: NanoC6 firmware packaging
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
