Feature: Anonymous virtual desktop control
  The XFCE Agent owns screenshots and input for one isolated virtual machine.
  The coordinator receives task results without desktop input authority.

  Scenario: A cancelled QMP request has a late reply
    Given the worker has two pending requests on its QMP connection
    When one caller cancels and its reply arrives after cancellation
    Then the other caller receives only its own reply
    And a QMP event cannot settle either request
    And a cancelled request that has not started writes nothing

  Scenario: Only a stalled queue head resets the QMP connection
    Given one command has a long deadline and the next command has a short deadline
    When the second command times out before the first reply
    Then the connection waits for the first reply
    And the next command gets its full time at the head of the queue
    When a command at the head fails to reply within its deadline
    Then the worker closes the connection and refuses further commands
    And the worker never replays an input on a new connection

  Scenario: Desktop input and release run in order
    Given the driver has a pending input operation
    When a second operation and a release arrive
    Then the driver waits for each previous operation to finish
    And it checks consent when each operation starts
    And it releases held input even after a failed operation

  Scenario: The screen pump has an outstanding capture
    Given the worker has requested a screenshot
    When another capture starts before the first one returns
    Then the driver refuses the second capture
    And shutdown drains the capture and discards its late frame

  Scenario: Stop a public input sequence
    Given the driver has sent the first key of a sequence
    When the VM changes or the driver closes
    Then the driver releases held keys and sends no further key press

  Scenario: Capture the virtual machine display
    Given a QEMU display with a known pixel pattern
    When the driver captures a frame
    Then the PNG contains the same display dimensions and pixels

  Scenario: Cancel an input while a key is held
    Given an input request that holds a key
    When the request is cancelled
    Then the driver releases every held key before it returns

  Scenario: Refuse stale or unsupported actions
    Given a fixed desktop viewport
    When an action contains invalid coordinates or an unsupported shortcut
    Then the driver sends no input to QEMU

  Scenario: Keep a private intervention out of model evidence
    Given an anonymous task that reaches a synthetic login page
    When the operator enters private mode
    Then model observation and evidence capture stop before operator input
    And the authenticated operator can still view and control the desktop
    And resume requires a new desktop epoch

  Scenario: Deliver input to a polled virtual USB device
    Given a guest that samples virtual keyboard and pointer state
    When a key or mouse button is pressed
    Then the press remains visible across a device poll
    And cancellation still releases the pressed input
