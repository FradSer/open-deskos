Feature: CM5 acceptance reports the configured Pi Sessions source

  The report inspects the environment that the kiosk service loads.

  Scenario: A remote source is declared in runtime.env
    Given runtime.env declares ODK_PI_SSH_HOST
    And systemd does not repeat the variable in Environment
    When the CM5 acceptance report checks the remote source
    Then it reports whether that host answers SSH

  Scenario: CM5 isolated graphics checks retain Mali rendering
    Given the CM5 graphical session uses the Mali backend
    When a hidden offscreen acceptance window reads a WebGL frame
    Then its renderer identifies Mali and reads the expected pixel
    And no GPU process crashes or falls back to software WebGL
    And the desktop keeps its foreground window
