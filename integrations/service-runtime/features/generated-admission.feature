Feature: Admit generated Services from private build and execution evidence
  Scenario: Admit one exact reviewed artifact and private binding
    Given a private trusted builder key and its signed source-to-image statement
    And a separate current operator approval for the same revision and binding digest
    When the runtime admits a generated Docker Service
    Then the artifact, platform, profile, and source inventory match the statement
    And the approved capability set contains only data publication

  Scenario: Package evidence cannot establish its own trust
    Given a candidate supplies a signature without a private trusted builder key
    When the runtime evaluates its admission
    Then admission fails without exposing private file paths or values

  Scenario: Revalidate authority before every activation
    Given a Service previously passed admission
    When its approval expires, is revoked, changes binding, or loses its builder key
    Then another admission fails without using cached authority
    And rollback cannot restore revoked authority

  Scenario: Reject private authority in generated execution configuration
    Given a generated Service requests environment values, arbitrary mounts, or raw provider capability
    When its admission is checked
    Then admission fails before execution
    And signed build evidence cannot expand its approved capabilities

  Scenario: Private evidence uses canonical protected files
    Given an evidence directory or file is shared, linked, malformed, or oversized
    When the runtime reads admission evidence
    Then admission fails without following aliases or repairing permissions
