Feature: Keyboard, gamepad and Remote input in a native window

  Scenario: Change pages and select a widget
    Given the desk is active and visible
    When I press the primary button
    Then focus moves to a usable widget
    When I use a direction
    Then focus moves to a nearby enabled control
    When I press Back
    Then focus returns to page navigation
    And the Remote receives the new mode

  Scenario: Use shoulder buttons
    Given a widget has focus
    When I press the right shoulder
    Then I move to the next page
    When I press the left shoulder
    Then I move to the previous page

  Scenario: Hold a button
    Given a connected gamepad
    When I hold a direction
    Then the first move occurs immediately
    And moves repeat after 450 milliseconds at 130 millisecond intervals
    When I hold a shoulder, microphone, Back or primary button
    Then only one action occurs until I release the button

  Scenario: Restore the window or replace the controller
    Given a pressed button while the window is inactive or hidden
    When I return to the desk or change the controller
    Then the held control does nothing until I release and press it again

  Scenario: Keep input with its owner
    Given I edit text, open a dialog or leave the window
    When the Remote or gamepad sends an action
    Then the desk behind it does not change page or activate a widget
    And a microphone command cannot start a hidden recording

  Scenario: Navigate with the keyboard
    Given I have a keyboard
    When I press Left, Right, Home or End on the desk
    Then I change pages once for each key press
    And a held page key does not skip a page
    When a field is focused
    Then its movement keys still edit the draft
    When I open a list of sessions
    Then the arrows move between entries and Enter opens the selected session
    And Escape returns to the list

  Scenario: Swipe up on the Back handle
    Given an open app
    When I drag the Back handle upward
    Then the app follows my finger
    And it returns to its source after a sufficient upward drag and release
    And short, diagonal, downward or canceled drags keep the app open
    And scrolling the content keeps the app open

  Scenario: Swipe pages without opening a widget
    Given the desk and its page indicator
    When I swipe horizontally across the desk or its indicator
    Then one page change occurs after release
    And the drag does not activate a widget
    And vertical scrolling, short motions and canceled swipes keep the current page

  Scenario: Pinch an app on a touchscreen
    Given two touches in the same app
    When both move inward by a sufficient distance with a stable center
    Then release closes the app once and restores the source
    And translation, spreading and a short contraction do not close the app
    And another touch, cancellation, resize, loss of focus or a dialog cancels the return

  Scenario: Use a trackpad
    Given an open app without active touchscreen contacts
    When the trackpad sends an inward pinch
    Then a completed gesture uses the same return action
    And scroll events, modified gestures and unrelated pinches cannot close the app

  Scenario: End a touch gesture and use the mouse
    Given an interrupted pinch
    When all fingers lift
    Then an upward mouse drag can return through the handle
    And another touch that began outside the app cannot become a pinch by moving into it

  Scenario: Navigate with a precision trackpad
    Given a desktop view
    When a horizontal trackpad swipe ends
    Then the desk changes pages once
    And vertical scroll, momentum and cancellation do not change pages

  Scenario: A Remote microphone event follows the local input rules
    Given the Remote requests the microphone through its dedicated event
    When the window is inactive or hidden, a dialog is open, or a field has text focus
    Then the Shell starts no recording
    When the user accepts input on the compact desktop
    Then the Shell exposes the Agent before it starts a recording
    And a second request can finish an active recording

  Scenario: Reconnect from a narrow window
    Given the local service stopped and the Shell is 320 points wide
    When I select Reconnect
    Then the Shell retries once and keeps the desktop usable

  Scenario: Leave an installed App from the page indicator
    Given the desk shows an installed App
    When I swipe horizontally on the page indicator
    Then I can still reach the neighboring page
    When I tap the indicator, swipe up or press Up, Enter or Space on it
    Then the desk returns to Home
    And short, diagonal or canceled drags keep the installed App open

  Scenario: Read a long WeRead highlight from the keyboard
    Given the reading panel has focus and the pointer is elsewhere
    When I press Page Down, Page Up, Home or End
    Then the excerpt moves while the book details and desktop page stay in place
    And the reading does not refresh
    When I press Enter or Space
    Then the Shell requests a new highlight once
    And a different highlight starts at the top

  Scenario: Select a theme in a short window
    Given the owner opens Appearance in a landscape or narrow window
    When the theme list needs more space
    Then the owner can scroll to the last theme and select it
    And the Done button stays visible and usable after a resize or text scale change
