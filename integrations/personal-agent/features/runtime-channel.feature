Feature: Bounded requests over runtime channels
  Scenario: Candidate feedback uses the authenticated proposal channel
    Given the owner selects done, later, useful, irrelevant, or incorrect for a displayed suggestion
    When the display sends its bounded feedback command
    Then the channel passes the exact proposal identity and decision to its owner
    And unknown decisions close the connection without executing a tool

  Scenario: Cancelling an unsubmitted recording restores input
    Given a Windows recording owns the shared CM5 voice turn
    When the owner cancels before transcription
    Then CM5 releases the recording and returns to idle without a request failure
    And later text input is accepted without replaying the cancelled audio
    And late audio and stale leases cannot submit a turn

  Scenario: Voice failures retain a bounded cause
    Given an authenticated Windows voice lease
    When its microphone fails or its transfer times out
    Then CM5 reports a microphone or timeout failure instead of a normal cancellation
    And invalid audio, invalid frames, and cleanup failures remain errors
    And displays select captions from validated cause codes without matching owner wording
    And a later input clears the previous cause code
    And provider diagnostics and credentials never enter public status

  Scenario: CM5 owns the shared Personal Agent
    Given CM5 runs the resident Personal Agent
    And the Windows display uses its authenticated local channel and a restricted SSH connection
    When either display sends a new owner request
    Then CM5 alone admits the request and generates its owner identity
    And both displays receive the same conversation, task, and briefing state
    And connection recovery subscribes without replaying an owner request
    And Windows does not initialize a model or transcribe audio

  Scenario: Reply projection failure preserves a completed reply
    Given the resident Personal Agent has completed a reply
    When OpenUI generation fails or returns invalid output
    Then the service publishes the original reply exactly
    And the service can display the original in a read-only OpenUI Text component
    And the resident records the failure phase without reply content

  Scenario: A completed reply keeps its original text beside its OpenUI presentation
    Given the resident Personal Agent completes an unbound reply
    When the service publishes its read-only card
    Then the status retains the original reply
    And the transport omits the card if it exceeds the status frame limit
    And replies bound to a task use their original acknowledgement without projection

  Scenario: Short replies and code replies generate OpenUI
    Given the resident Personal Agent completes a short reply or a reply with Markdown code
    When the resident requests a read-only OpenUI projection
    Then the model returns a component tree even for a single sentence
    And a code reply keeps its exact Markdown in one Text component
    And the projected text appears once in the message

  Scenario: Hy4 projects a table into a read-only card
    Given the resident uses Magpie Hy4 and an unbound reply contains a table
    When the resident requests a projection
    Then the projection explicitly disables provider reasoning
    And the projection requests a JSON object from the provider
    And the owner conversation retains its model settings
    And the projection instructions specify the accepted properties for each node
    And the card preserves exact labels and values from the reply

  Scenario: A model can omit an empty leaf array
    Given the resident model returns a known read-only leaf without children
    When the resident parses the reply projection
    Then the published node has an empty children array
    And the host validates the complete OpenUI tree before publication

  Scenario: Reply projection retry retains its source
    Given the first projection result is invalid
    When the resident Personal Agent retries projection
    Then the worker receives the same original reply
    And the format correction remains separate from the reply

  Scenario: A new OpenUI reply shows the result and exact readings with brief copy
    Given a completed reply contains readings and explanatory paragraphs
    When the first projected card exceeds the copy limits
    Then the resident asks for a shorter card with the same source reply
    And the new card keeps exact labels and values and any material qualification
    And previously saved cards remain readable

  Scenario: Batched input retains the limit for each command
    Given two valid commands arrive in one bounded transport batch
    When each command is smaller than the input frame limit
    Then both commands reach the service in their original order
    And an oversized command or unfinished frame closes its connection

  Scenario: Concurrent services publish only complete authentication tokens
    Given a service has opened its candidate token but has not written its bytes
    When another service requests the same host token
    Then both services receive the same complete token
    And neither service overwrites a published token

  Scenario: Authenticate a named pipe override
    Given a named pipe endpoint supplied on a Unix host
    When a client decides whether ownership authenticates the endpoint
    Then the channel requires a token

  Scenario: Cancel before opening a connection
    Given a request whose signal was already aborted
    When the runtime channel receives the request
    Then it reports cancellation without opening a connection

  Scenario: Refuse an incomplete response without waiting for the deadline
    Given a peer that sends no complete response line
    When the peer closes its connection
    Then the request fails immediately with a closed-channel reason
