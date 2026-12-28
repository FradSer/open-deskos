Feature: Independent App Manager replacement
  The public manager contract preserves navigation and lifecycle behavior.

  Scenario: Isolated macOS navigation checks release their native process
    Given a signed or development manager uses a parent-owned browser profile
    When the browser validates navigation or rejects an omitted rollback
    Then optional best-effort maintenance is deferred by the initial process arguments
    And the original assertions and thirty-five-second deadline remain active
    And successful checks exit normally with zero
    And rejected rollback checks exit normally with one

  Scenario: Independent signed navigation owns its algorithm
    Given an App Manager bundle with its own state transitions and static catalog
    When the actual CLI installs it and the Host selects its captured modules
    Then navigation uses no default manager factory
    And later stored module changes do not change the captured implementation
    And existing IPC results and ordered traces stay compatible

  Scenario: Independent development navigation uses the public Host
    Given an independent App Manager directory in private test state
    When the actual CLI links it with explicit replacement and grants
    Then the Host selects its own navigation algorithm
    And disable removes its IPC handlers
    And enable reconstructs the existing fresh state

  Scenario: Lifecycle sequences preserve state and recovery
    Given default and independent managers with the same catalog
    When lifecycle, installation, and rollback operations run in deterministic sequences
    Then results, visible catalog, individual states, and foreground stay equal
    And malformed actions retain their existing errors

  Scenario: Product navigation rules hold independently
    Given either manager with UI Apps and a service
    When another UI App starts directly while the foreground is occupied
    Then the manager refuses it without changing the foreground
    When dispatch opens another App and mounting requires rollback
    Then valid recovery restores the previous foreground and target state
    And invalid recovery leaves all state unchanged
    And starting a service preserves the UI foreground
    And returned capability arrays cannot change the catalog
