Feature: Mali GPU acceleration for the CM5 shell

  The CM5 exposes the Mali-G610 through the Rockchip kbase driver and the ARM
  libmali userspace blob. MyGo uses the graphics stack that GTK exposes.
  Physical display, accelerator and native window checks require separate evidence.

  Scenario: Mali installation includes the corrected Xorg channel formats
    Given the CM5 uses the supported Debian Xorg package
    When the operator installs Mali userspace
    Then the installer builds glamor from the matching source with its Debian security patches
    And GLES uses BGRA for the 24-bit and 32-bit formats
    And Xorg loads the local module without replacing the distribution module

  Scenario: Installation can run again and removal restores the Xorg configuration
    Given the installer has saved the original modesetting configuration
    When the operator installs Mali userspace again
    Then the original backup remains unchanged
    When the operator removes Mali userspace
    Then Xorg uses its original configuration and distribution module

  Scenario: An Xorg update requires a matching module
    Given the installed Xorg package differs from the supported source version
    When the operator installs or verifies Mali userspace
    Then verification fails before a module from another version is accepted

  Scenario: A historical Xorg log cannot prove a running module
    Given no current Xorg session exists
    And a previous log records the corrected module
    When the operator verifies Mali userspace
    Then verification requires a running Xorg session

  Scenario: A different running module cannot reuse a historical load message
    Given a current Xorg process exists
    And its mapped files do not include the installed corrected module
    When the operator verifies Mali userspace
    Then the historical load message cannot pass verification

  Scenario: User acceptance reads protected Xorg mappings through a fixed host verifier
    Given the kiosk user cannot read the root Xorg mappings
    And the installer provisioned a root-owned verifier without argument permissions
    When the kiosk user verifies the corrected module
    Then the verifier reads fresh mappings of the actual Xorg executable
    And its bounded receipt identifies the boot, process start, and module digest
    And no general privileged command is authorized

  Scenario: An unavailable privileged observation cannot diagnose a missing module
    Given the kiosk user cannot invoke the fixed host verifier
    When the kiosk user verifies the corrected module
    Then verification fails with an unavailable observation diagnostic
    And it does not recommend a graphical restart without mapping evidence

  Scenario: Removal revokes the fixed host observer
    Given the installer provisioned its exact verifier policy and two host files
    When the operator removes Mali userspace
    Then removal revokes that policy before it removes the two host files
    And other policies and parent directories remain unchanged
    And a changed policy or failed revocation prevents completed removal
    Given an observer parent has an unsafe type, owner, or mode
    When the operator removes the observer
    Then removal reports the unsafe parent and remains incomplete
    And the policy and host files remain unchanged

  Scenario: Unavailable Xorg logs cannot diagnose a module restart
    Given the fixed host verifier confirmed current mappings
    When the Xorg log is absent or its read fails
    Then verification fails with an unavailable log diagnostic
    And a readable log without the load line reports missing log evidence

  Scenario: Installation finds the kiosk graphical session after terminal sessions
    Given the kiosk user's first session has no Display
    And an inactive closing session still publishes an old Display
    And a later session publishes a Display
    When installation selects the graphical environment
    Then it uses the first nonempty Display from that user's active X11 sessions
    And it does not invent a Display when none is published

  Scenario: The CM5 launcher resets HDMI color conversion
    Given the Shell runs on an X11 CM5 with Mali userspace
    And HDMI-1 supports the Rockchip color properties
    When the kiosk starts
    Then HDMI-1 uses RGB with 8-bit channels
    And a DPMS cycle resets color conversion before screen blanking is disabled

  Scenario: Native startup uses the host graphics stack
    Given the Shell runs on an X11 or Wayland session
    When the launcher starts the native executable
    Then MyGo selects the rendering path
    And the launcher preserves an explicit software rendering override
    And no startup step deletes another application's profile locks
