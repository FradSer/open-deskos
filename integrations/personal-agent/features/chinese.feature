Feature: Chinese and mixed-language voice transcription
  Scenario: The provider identifies the spoken language by default
    Given no speech recognition language override
    When captured audio is sent for transcription
    Then the standard multipart request omits the language hint
    And the local whisper service receives "auto"

  Scenario: Operators select an upstream language code
    Given ODK_PERSONAL_AGENT_STT_LANGUAGE is a two or three lowercase letter language code
    When captured audio is sent for transcription
    Then the explicit language is included unchanged

  Scenario: Automatic language detection is explicit for local whisper.cpp
    Given ODK_PERSONAL_AGENT_STT_LANGUAGE is "auto"
    When captured audio is sent to a loopback HTTP or HTTPS URL with pathname /inference
    Then the multipart language is "auto"
    And multipart translate is "false" to preserve the spoken language

  Scenario: Standard OpenAI-compatible endpoints do not receive whisper.cpp options
    Given ODK_PERSONAL_AGENT_STT_LANGUAGE is "auto"
    When captured audio is sent to a non-loopback endpoint or a different pathname
    Then the multipart language and translate fields are omitted

  Scenario: Invalid language configuration is rejected safely
    Given an invalid ODK_PERSONAL_AGENT_STT_LANGUAGE value including "zh-CN"
    When transcription configuration is validated
    Then transcription is rejected before file access or network requests
    And the error does not include the configured value
    And startup guidance recommends a two or three letter code or auto without region suffixes

  Scenario: Complete validated transcripts preserve the provider script
    Given a provider returns Traditional Chinese mixed with English names and punctuation
    When the complete valid transcript is received
    Then all original characters remain unchanged after trimming the outer whitespace
    And English spelling, case, punctuation and line breaks remain unchanged
    And the voice display and agent receive the same transcript within the display bound

  Scenario: English transcription is not translated or rewritten
    Given a provider returns only English with product names and punctuation
    When the complete valid transcript is received
    Then the original English is preserved

  Scenario: Unconfigured recognition uses only the recording
    Given no ODK_PERSONAL_AGENT_STT_PROMPT override
    When the resident submits audio
    Then the request includes no preset examples or product names

  Scenario: Operators can replace or disable transcription context
    Given ODK_PERSONAL_AGENT_STT_PROMPT is configured with at most 1024 characters
    When startup configures transcription and audio is submitted
    Then the exact configured prompt is used
    And an explicitly empty prompt omits the multipart prompt field

  Scenario: Oversized transcription context is rejected safely
    Given ODK_PERSONAL_AGENT_STT_PROMPT exceeds 1024 characters
    When startup or transcription validates configuration
    Then a safe configuration error rejects the prompt before transcription I/O
    And the error does not include the configured value

  Scenario: The assistant follows the owner language
    Given a spoken or typed request
    When the resident builds the agent instructions
    Then the assistant uses the language of the owner

  Scenario: Chinese requests and replies retain mixed project names
    Given a Chinese transcript mentioning Open DeskOS and pi-session-control
    When the Personal Agent service forwards the request and receives a Chinese reply
    Then the request and reply retain their original Chinese and project names

  Scenario: Provider errors do not reveal private content
    Given a failed transport or malformed transcription response containing private data
    When transcription fails
    Then only a generic transcription error is returned
