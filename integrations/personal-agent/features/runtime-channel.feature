Feature: Bounded requests over runtime channels
  Scenario: A display resends an accepted message after a lost receipt
    Given the resident has accepted text or a reply action from a display
    When the display reconnects and resends the same request within 30 minutes
    Then the resident returns the original admission without repeating the task
    And it refuses different content or a different display for the same request
    And the display can retry a request that the resident could not admit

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
    And a failed widgetRenderer call cannot replace the answer

  Scenario: A completed reply keeps its original text beside its OpenUI presentation
    Given the resident Personal Agent completes an unbound reply
    When the service publishes its read-only card
    Then the status retains the original reply
    And the transport omits the card if it exceeds the status frame limit
    And replies bound to a task use their original acknowledgement without projection

  Scenario: Only a completed widgetRenderer call supplies a conversation card
    Given the model selects widgetRenderer from the installed catalog
    When the model submits a read-only card and the exact final answer
    Then the resident validates the card against that answer
    And the service displays the answer once without a separate layout request
    And the card cannot replace a revised answer or carry over to another turn

  Scenario: A display tool cannot displace a reviewed capability receipt
    Given one reviewed capability returns its current receipt and confirmation
    When the model also requests a valid or invalid widget in this turn
    Then the owner receives the original receipt, including its confirmation and expiration
    And a second business capability still prevents a single receipt from replacing the whole answer

  Scenario: A widget preserves the association between a label and its value
    Given the final reply includes several labeled values
    When widgetRenderer copies a Reading or Metric from that reply
    Then each label and its value must come from the same source pair
    And an invented label or a value from a different pair leaves the original reply intact

  Scenario: Text alone makes no request for a card
    Given the model returns Markdown with a table, code, headings, or lists
    When no widgetRenderer call completes
    Then the resident publishes the original text without a layout request

  Scenario: Retained updates use the selected provider settings
    Given the owner selected a model and a thinking level
    When a retained update requires a projection
    Then the worker uses the same provider settings
    And the projection preserves the source values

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
    Given a retained update contains readings and explanatory paragraphs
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

  Scenario: Only the model can correct invalid layout JSON
    Given the model omits a closing delimiter or supplies a different one
    When the resident reads the proposed layout
    Then the host rejects the incomplete document without adding or changing syntax
    And an invalid correction preserves the original reply
