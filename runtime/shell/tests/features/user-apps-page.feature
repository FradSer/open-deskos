Feature: Installed packages belong on the desktop
  Scenario: Keep an unchanged document alive
    Given the current desktop contains installed Widgets and Apps
    When I resize the desktop or move another Widget
    Then the unchanged Widget keeps its frame and state
    And the Agent and neighboring built-in views keep their state
    When I switch to the installed App and a different package updates
    Then the installed App keeps its draft
    When the active revision changes
    Then the Shell releases its old frame and mounts only the new revision

  Scenario: Restore the desk after removal
    Given an installed App is active
    When the service removes that App
    Then the Shell releases its frame and selects Home
    And an unavailable placement remains visible in Built-in views
