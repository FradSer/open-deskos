Feature: Personal Agent installs declarative Skills and MCP packages
  Scenario: Inspect a staged package independently of the installed inventory
    Given the owner names a staged package that is absent from the installed inventory
    When the model selects installation without selecting an inventory search
    Then the host supplies candidate inspection and installation for that turn
    And the package context does not direct the model to the installed inventory
    And the model can still select inventory search on a later turn
    And the retained package metadata contains no instructions for earlier operations

  Scenario: Inspection and installation return distinct receipts
    Given a staged Skill or MCP package
    When the owner inspects and installs the same revision
    Then the inspection receipt identifies the staged revision
    And the installation receipt identifies the installed revision
    And neither receipt claims that the package ran

  Scenario: A Skill installation uses an immutable source snapshot
    Given a local Skill directory with valid metadata and bounded text resources
    When the owner installs that directory
    Then the catalog retains its exact content under a content-derived revision
    And later source edits cannot change the installed Skill
    And reading a resource cannot escape the installed package
    And installation does not execute Skill scripts
    And Code Mode passes the inspected id and revision as data without regenerating revision strings

  Scenario: A package update can be removed or rolled back
    Given an installed package and a previous valid revision
    When the owner selects a previous revision or removes the package
    Then the selected installed revision changes atomically
    And previous source snapshots remain available
    And an invalid update preserves the active revision

  Scenario: MCP installation declares an explicit transport
    Given an owner-supplied MCP manifest
    When the catalog validates its transport and credential references
    Then it accepts stdio or Streamable HTTP configuration
    And it rejects native Pi extension declarations and embedded credentials
    And installation does not start a process or contact a server

  Scenario: Catalog state rejects filesystem aliases
    Given a linked, shared, corrupt, or oversized package snapshot
    When the catalog reads or changes that package
    Then it refuses the operation without changing the active revision

  Scenario: Installation alone does not establish a live connection
    Given the owner asks to install a staged connector
    When the host returns its installed revision
    Then the assistant reports the installed identifier
    And it must have separate evidence to report a connection or a test

  Scenario: An installed MCP server executes through the maintained client
    Given an installed stdio or Streamable HTTP MCP manifest
    When a task discovers tools and calls a declared tool
    Then the client validates arguments against the discovered JSON Schema
    And it validates successful structured results against output schemas from all discovery pages
    And provider credentials do not enter the server environment
    And known connector credentials do not enter returned results
    And closing the connector releases its transport and child process

  Scenario: MCP interruption never replays a call
    Given an MCP tool has started a side effect
    When its connection fails or its task is cancelled
    Then the caller receives an unknown-outcome failure
    And the client does not repeat the tool call

  Scenario: Untrusted MCP data remains bounded
    Given a server returns excessive schemas or response bytes
    When the client receives those data
    Then it reports incomplete discovery or an oversized result
    And it does not execute an undiscovered tool

  Scenario: MCP schema changes invalidate the cached discovery
    Given a connected MCP server changes its declared tools
    When the client receives a tool-list change notification
    Then the next discovery reads the new tool declarations
    And incomplete old discovery cannot replace the new schemas
    And a late old response cannot change validation of current tool results

  Scenario: Task-only MCP tools are rejected before execution
    Given a tool requires the MCP task execution protocol
    When the Personal Agent requests a synchronous call
    Then it reports unsupported task execution before dispatch
    And no tool side effect occurs

  Scenario: One connector request stays under one owner turn
    Given the owner has selected an installed MCP capability
    When the model answers without attempting a tool or asks a question
    Then the host preserves that answer without a correction prompt
    And the host never replays an attempted call

  Scenario: Connector admission can expire
    Given an admitted owner turn with a connector
    When the owner changes, the catalog changes, or cancellation arrives
    Then the host rejects stale execution and publication

  Scenario: The host binds inspected package revisions for this turn only
    Given a selected installer or connector follows a successful inspection
    When the assistant submits an operation without copying the revision
    Then the host uses the exact revision from this inspection
    And a changed version or a later turn cannot inherit that binding
    And including the revision cannot replay the same operation

  Scenario: A local prerequisite fails before dispatch
    Given a model requests installation or an MCP call before inspection
    When the model completes the required inspection in this turn
    Then it can submit the operation once with the inspected revision
    And a dispatched operation stays reserved across errors and changes to revision fields
