Feature: Recover exact plugin compositions through existing lifecycle owners
  Scenario: The Service test uses a short private socket path
    Given the host temporary directory is too long for a Unix socket
    When the fixture tests Service publication and grant revocation
    Then it uses a private directory with a short socket path
    And it removes that directory after the channel closes

  Scenario: Commit one verified selection before granting data access
    Given exact UI, Service, and data contract revisions have current operator approval
    When existing adapters prepare and activate those revisions
    Then host verification precedes the committed composition selection
    And data admission follows that commit with a new activation generation

  Scenario: Presentation-only changes retain compatible Service instances
    Given an active composition and its current Service generation
    When only an approved UI revision changes
    Then the Service is neither restarted nor assigned another producer generation
    And the new presentation receives a separate composition generation

  Scenario: Unknown effects require explicit observed recovery
    Given a durable operation record precedes a lifecycle call
    When the call fails without a definite not-applied result
    Then the operation remains unknown and blocks subsequent mutations
    And reconciliation observes exact owned resources without replaying lifecycle calls

  Scenario: Shared instances retain every reference contract
    Given two compositions share one exact Service revision and contract
    When one requests an incompatible revision or loses retained approval
    Then the shared change is refused before lifecycle dispatch
    And removing one composition revokes only its presentation and read grants
    And the shared Service stops only after its last owner is removed

  Scenario: Rollback revalidates current authority
    Given an earlier composition revision is retained for rollback
    When current approval no longer permits that revision
    Then rollback refuses activation
    And code history never restores credentials or provider state

  Scenario: Composition metadata remains private and declarative
    Given canonical owner-only state storage and exact lifecycle adapters
    When the coordinator persists its selection and operation journal
    Then the records contain only identities, revisions, generations, and operation state
    And unsafe storage or missing host approval and verification refuse mutation
