Feature: Build a fixed generated Python template from captured bytes
  Scenario: Capture exact source before contacting the local builder
    Given a Python template descriptor with a bounded exact source inventory
    When the operator requests a generated build
    Then links, extra files, custom Dockerfiles, dependencies, and changed hashes are refused
    And subsequent source changes cannot change the captured build inputs

  Scenario: Build without source execution or remote image resolution
    Given a protected builder configuration and an immutable cached Python base
    When the host builds the fixed template
    Then a stopped local container supplies only the fixed Python runtime paths
    And a scratch COPY-only recipe receives the captured files through standard input
    And no package code, build hook, dependency installer, or remote pull runs
    And private configuration and signing keys never enter build input or command arguments

  Scenario: Sign only a verified artifact without granting execution
    Given the fixed recipe produces an immutable image for the configured platform
    When a container runs the host-owned Python self-check without executing package code
    Then the output package and signed build statement bind the actual image and captured inventory
    And the build statement stays in protected private storage
    And no execution approval, activation, or provider access occurs

  Scenario: Preserve failures without publishing false build evidence
    Given the cached base, export, build, runtime check, or cleanup fails
    When the builder reports the failure
    Then no successful signed statement or service package is published
    And the public failure contains no private paths, credentials, or provider output
