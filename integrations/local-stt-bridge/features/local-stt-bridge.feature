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

  Scenario: Reject an unexpected installed model
    Given the installed model does not match the expected SHA-256 digest
    When an authorized operator runs provisioning
    Then provisioning fails before it changes the server or service
    And it keeps the installed file

  Scenario: An operator selects the small model for local speech
    Given the default base model is installed
    When an authorized operator selects the small model twice
    Then the script verifies the selected model on both runs
    And it changes the service to use the small model and restarts it once
    And it keeps the base model for a later switch
    And unsupported model names fail before installation

  Scenario: Recover an interrupted model change
    Given the bridge runs the base model
    And installation stopped after it wrote the small model unit
    When the operator runs the installation again
    Then the service uses the selected model before the sample upload
    And another run with the same selection does not restart the service
    And selecting the active base model after an interruption does not cause a restart
    And other unit changes still require a restart

  Scenario: Apply a changed bridge port with an unchanged unit
    Given the operator sets a different port in the shared environment
    When the operator runs the installation for that port
    Then it restarts the running service once
    And an equivalent decimal port does not cause another restart
    And a process with a different model or port cannot receive the sample

  Scenario: Verify local speech with the same limits as the resident
    Given a synthetic WAV file and a healthy loopback listener
    When provisioning verifies transcription
    Then the health and audio requests bypass HTTP proxies
    And the sample uses automatic language detection without translation
    And the request deadline is 45 seconds
    And only a JSON object with non-blank text passes

  Scenario: Reject a misleading health response
    Given an HTTP service replies with an unrelated field that contains "ok"
    When provisioning verifies the listener
    Then it rejects the service without uploading the sample

  Scenario: Loopback-only exposure
    Given the bridge is provisioned as a user service
    When its listening socket is inspected
    Then it binds 127.0.0.1 only and never a wildcard or external interface
    And the Personal Agent reaches it over plain HTTP loopback without cloud credentials
    And provisioning fails if there is no matching listener
    And a listener owned by another process cannot receive the sample

  Scenario: Transcribe short Mandarin commands without a vocabulary
    Given the operator selects SenseVoiceSmall on a Linux arm64 host
    And the Personal Agent uses automatic language identification without a prompt
    When the bridge receives synthetic Mandarin and English WAV files on loopback
    Then it transcribes the spoken language without rewriting words or numbers
    And it distinguishes 土壤湿度 from 土壤温度 and 适度 at different speech rates
    And the bridge rejects unsupported recognition settings and malformed or oversized audio
    And it never sends audio to a cloud service

  Scenario: Use one model for requests in different languages
    Given the bridge has loaded one SenseVoiceSmall model
    When the resident requests Mandarin and the next request asks for English
    Then the recognizer uses the language of each request
    And a request without a language uses automatic identification
    And the server releases the previous recognizer before it loads the next language

  Scenario: Reject invalid PCM and incomplete RIFF chunks before recognition
    Given a recording uses an inconsistent PCM rate or alignment, duplicate chunks or a truncated trailer
    When the bridge receives the recording
    Then it rejects the file without transcription
    And complete metadata chunks remain valid

  Scenario: Keep one bounded queue when clients disconnect
    Given one transcription is active and clients submit more audio
    When clients disconnect before their requests start
    Then the bridge skips their recordings and keeps at most four accepted requests
    And an unexpected recognizer exit stops the service for a supervised restart

  Scenario: Switch between SenseVoiceSmall and whisper.cpp
    Given the operator has an existing local whisper.cpp model
    When the operator installs the optional SenseVoiceSmall model twice
    Then provisioning verifies the model, token table and runtime before use
    And it restarts the bridge once and keeps the whisper.cpp files
    And a retry after an interrupted Node executable change uses the selected executable
    And an unchanged process or an unexpected launcher cannot receive the sample or confirm an update
    And the operator can select the original model without another download

  Scenario: Install SenseVoiceSmall with a restrictive umask
    Given the installer runs with umask 077
    When the operator installs SenseVoiceSmall for the first time
    Then the kiosk user can traverse the new bridge directory
    And a later installation preserves the permissions of an existing directory
    And provisioning stops before service changes if the kiosk user cannot traverse that directory

  Scenario: Replace Node at the same path
    Given SenseVoiceSmall runs with a previous Node executable
    When the operator replaces Node at the same path and runs provisioning twice
    Then provisioning restarts the service once
    And only the new executable can receive the sample or confirm the update

  Scenario: Cancel an interrupted switch to SenseVoiceSmall
    Given provisioning wrote the SenseVoiceSmall unit while whisper.cpp was running
    And provisioning stopped before the service restart
    When the operator selects the active whisper.cpp model again
    Then provisioning restores the unit without a restart
    And other service settings still require a restart when they change
