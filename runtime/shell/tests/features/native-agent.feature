Feature: Personal Agent in a native MyGo window
  The Shell displays public resident state in one scrollable conversation.
  The owner keeps direct keyboard and touch input without a peripheral.

  Scenario: An offline service retains the owner draft
    Given the resident reports an idle conversation
    When the owner enters text and the channel disconnects
    Then the native composer keeps the draft and reports the connection failure
    And the Shell sends nothing until the owner submits after recovery

  Scenario: A link drops before or after the delivery receipt
    Given the owner sends a draft on the display link
    When a disconnect and a delivery receipt arrive in either order
    Then the draft survives reconnection without a second send
    And a refusal permits a manual retry
    And unknown delivery keeps the send control disabled

  Scenario: Newer drafts and frames survive a slow command
    Given the owner sends a message
    When a newer draft or a newer resident frame arrives before acknowledgement
    Then the acknowledgement clears only its own unchanged draft
    And an unconfirmed delivery does not trigger an automatic retry

  Scenario: Voice uses measured input and host capabilities
    Given the resident advertises voice or keyboard input
    When a person requests voice input, submission, cancellation or stop
    Then only the available action reaches the resident
    And input levels reflect the reported measurement
    And cancellation and stop retain their pending states until host confirmation

  Scenario: The conversation preserves its source and action authority
    Given public history, streaming answers, task updates and suggestions
    When a new snapshot replaces part of that history
    Then the conversation retains unique turns and their chronological order
    And the owner can follow a source and reply with its exact revision
    And a suggestion can acknowledge visibility only after presentation
    And only a current host action permits a command

  Scenario: Generated content is native and generic
    Given structured content and Markdown in a public answer
    When the owner reads that answer
    Then native text, code, readings, attributes, selectors and buttons display the content
    And markup cannot open a remote resource or create command authority

  Scenario: Pi configuration is local to the current request
    Given the owner types a supported slash command
    When a sign-in prompt, model list or thinking level arrives
    Then an inline control sends only the selected configuration command
    And a closed control ignores late replies
    And a secret answer does not enter the conversation

  Scenario: Saved bots and rooms retain distinct conversations
    Given the resident supports bots and rooms
    When the owner creates a profile, edits it or selects a conversation
    Then the native view shows the current record and approved operations
    And each draft belongs to its conversation
    And receipts, stop commands and mentions target that conversation only

  Scenario: A bot request loses its receipt
    Given a pending bot or room change, message or stop request
    When the service disconnects and returns
    Then the owner keeps the draft and sees that delivery is unconfirmed
    And message controls wait for the current conversation before a manual retry
    And the Shell never replays an operation or applies a receipt from the previous connection

  Scenario: System uses the MyGo controls and text size
    Given the owner opens Personal Agent with the System appearance
    When the host changes its text size or color scheme
    Then the header status and composer controls match the MyGo controls
    And the header has no extra border or background
    And generated status labels follow the host size and wrap long text
    When the owner selects Pixel and then System
    Then the native styles return and the draft stays available

  Scenario: Native appearance and compact input
    Given a compact or wide Shell with default, Pixel, Instrument, Border Beam or Liquid Glass appearance
    When a long task title, multilingual message or unavailable state arrives
    Then the header and fixed composer stay inside the available space
    And the Command Menu and recovery buttons fit at twice the system text size
    And the disconnected status and draft notice stay readable at twice the system text size
    And a short pane omits repeated status text to keep reply and recovery actions visible
    And voice, keyboard, navigation and recovery controls keep accessible names
    And reduced motion leaves status readable without animation

  Scenario: A changed theme or page keeps the active draft
    Given the owner edits a message in the native window
    When the conversation disappears and returns
    Then the draft and the most recent public history reappear
    And the hidden conversation does not acknowledge suggestions

  Scenario: The resident supplies questions and a binding for each answer
    Given the resident supplies a question, labels, choice handles and an action
    When the owner selects a choice and submits the form
    Then the Shell uses only the current form handle and choice handles
    And a later request cannot update the replacement form
    And an expired form offers only the available refresh action

  Scenario: A recommendation changes authority
    Given the owner opens a confirmation or continuation
    When the resident revokes permission or replaces the action
    Then a previous confirmation cannot authorize the changed request
    And the visible outcome excludes technical receipts

  Scenario: Earlier messages load in place
    Given more than twelve retained turns and an unsent draft
    When the owner scrolls to the beginning or activates Load earlier messages
    Then another batch becomes readable without moving the first visible message
    And a new answer leaves the earlier messages and draft in place

  Scenario: A late recording callback belongs to its own request
    Given a recording has already ended
    When an earlier command fails after the owner starts a new recording
    Then the new command stays active without a retry
    And the view displays only the current recording state

  Scenario: The owner reads a private draft in the local conversation
    Given the owner confirms a private read-only proposal
    When the resident sends an owner-only turn and a receipt for conversation presentation
    Then the native conversation shows the draft once outside the proposal
    And replay of the receipt cannot create another draft
    And the draft has no remote thread or public reply actions
    And withdrawal of read access or a lost connection clears private turns

  Scenario: Independent notifications cross the resident channel
    Given the resident publishes an answer and an independent notification
    When the native Shell receives repeated status frames
    Then the conversation shows the notice once and keeps the answer
    And only the notice identifier and message cross the display boundary

  Scenario: A remote task loses its delivery receipt
    Given the owner replies to a specific task and source revision
    When a matching owner turn ends with an error before the receipt is saved
    Then the composer accepts a new draft without resending the previous reply
    And a different source or an earlier turn cannot release the submission

  Scenario: Pi configuration holds the local input channel
    Given the owner has an active Pi sign-in prompt or a pending configuration request
    When the owner uses the microphone, the Remote or the text composer
    Then the Shell sends no competing turn and keeps the draft
    And input works again when the configuration closes

  Scenario: A linked display has no local controls
    Given a display supports only public status, owner text and task replies
    When it receives a bot revision or the owner types a slash command
    Then it offers no bot, configuration, voice, approval or stop controls
    And it sends no local operation or configuration text

  Scenario: A second display holds the Pi configuration
    Given a direct or relayed display requests microphone input
    When the resident refuses the toggle because another display is signing in
    Then only the matching pending request ends
    And the conversation keeps its answer and draft
    And an earlier refusal cannot cancel a new request

  Scenario: Pi configuration or an active turn prevents competing approvals
    Given the owner has an open suggestion
    When the owner signs in or the resident starts a turn
    Then confirmation, feedback and follow-up controls pause
    And a refusal before dispatch lets the owner review the action again
    And an unknown delivery never enables a duplicate action

  Scenario: A form or recording request is refused before dispatch
    Given a form answer or recording submission is pending
    When the resident explicitly refuses the request
    Then the same owner can retry from the current control
    And a matching form refusal still applies while the connection is unavailable
    And an unconfirmed request stays locked after a view change

  Scenario: A reply action survives a temporary disconnect
    Given the owner presses a current reply action
    When the connection returns with the same action
    Then only an explicit refusal permits a retry
    And a replacement action remains available

  Scenario: A reply receipt arrives after the owner selects the same source again
    Given the owner sees the terminal response before its delivery receipt
    When the owner selects the same source again and edits the draft
    Then the earlier receipt cannot clear the new selection or draft
    And a source title change alone does not create a new selection

  Scenario: A metric uses one text baseline
    Given the label of a generated metric uses a smaller size than its value
    When the conversation presents both on one line
    Then the first lines share the same baseline
    And the value stays larger than its label with enlarged system text
    And the label and value stay on separate lines in a narrow view

  Scenario: Align the message field and send icon
    Given the owner uses the keyboard to compose a message
    When the empty field or draft occupies one line
    Then the line and send icon share a vertical center
    When the owner adds more lines, changes themes or increases text size
    Then the field keeps the draft and the caret in view
    And the send icon stays centered beside the field with a 44-unit touch target
