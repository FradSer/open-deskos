Feature: Device-local speech-to-text bridge
  Scenario: OpenAI-compatible transcription on loopback
    Given the bridge serves a local transcription model on 127.0.0.1
    When a multipart WAV upload arrives at the inference path with or without a bearer
    Then it returns version one JSON with a non-empty text field
    And a bearer that arrives is ignored rather than checked
    And oversized audio never exhausts device memory

  Scenario: One port declaration serves the bridge and the Personal Agent
    Given the operator sets ODK_STT_PORT in the shared runtime.env file
    When the Personal Agent uses the OpenAI provider without an explicit transcription URL
    Then it derives its loopback endpoint from that same value

  Scenario: Provisioning checks the decimal port when the declaration has a leading zero
    Given ODK_STT_PORT is 01784
    When the script checks the bridge on 127.0.0.1
    Then it accepts the listener on port 1784

  Scenario: Provisioning rejects invalid ports before any installation
    Given ODK_STT_PORT is empty, malformed, below 1 or above 65535
    When provisioning validates the declaration
    Then it fails before any root or installation operation
    And the error omits the supplied value

  Scenario: Provisioning upgrades an installed speech server
    Given the bridge contains an older whisper-server and a local model
    When an authorized operator runs provisioning twice
    Then it builds the pinned whisper.cpp revision once
    And it restarts the service only after it replaces the server
    And both runs keep the existing model

  Scenario: Loopback-only exposure
    Given the bridge is provisioned as a user service
    When its listening socket is inspected
    Then it binds 127.0.0.1 only and never a wildcard or external interface
    And the Personal Agent reaches it over plain HTTP loopback without cloud credentials
    And provisioning fails if there is no matching listener
