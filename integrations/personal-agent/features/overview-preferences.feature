Feature: Owner-configured Overview preferences
  The resident Personal Agent reads one owner preference file.
  The file changes selection, never the displayed facts.

  Scenario: Owner prose compiles into validated source rules
    Given the owner keeps a user-level Markdown preference file
    And it states "Always show: holdings" as an active directive
    When the host compiles the owner preferences
    Then the holdings source gains one required display slot
    And no prose enters the selection prompt or the model context
    And the displayed value stays bound to the current local reading

  Scenario: Unknown or superseded prose cannot grant a source
    Given the owner Markdown states an unknown directive
    Or marks a directive as superseded
    When the host compiles the owner preferences
    Then that directive grants no source and no tool
    And the privacy-safe default policy remains in force
    And the host reports the unapplied directive honestly

  Scenario: A required source stays visible
    Given the owner requires the Futu holding in Overview
    And a live Futu reading declares the daily change
    When Overview selects its current facts
    Then the compiled Overview includes the Futu daily change
    And the displayed value comes from the current local reading

  Scenario: Existing owner rules survive the Markdown upgrade
    Given the owner has only the legacy JSON preference file
    And it requires the Futu source
    When the resident Agent loads the owner preferences
    Then the current Futu poller retains its required display slot
    And an existing Markdown file takes precedence over legacy rules

  Scenario: The owner excludes WeRead from Overview generation
    Given the owner states "Always show: Futu" and "Exclude: WeRead"
    And WeRead publishes a Widget source and a latest-book source
    When Overview reads sources and generates its summary
    Then neither WeRead source is read or sent to the model
    And previous WeRead facts cannot enter generation or local recovery
    And the required Futu percentage stays visible

  Scenario: Pi sessions never disclose their work
    Given the owner forbids Pi session details in Overview
    And five Pi sessions report goals, projects and activity
    When Overview selects its current facts
    Then no Overview text contains a session goal, project or activity
    And an aggregate count of running sessions remains available
    And individual session states do not enter the model request

  Scenario: Privacy takes precedence over owner display slots
    Given the owner sets "Always show: holdings" and "Never disclose: Futu"
    And either supported Futu source ID supplies a live percentage
    When Overview selects and binds facts
    Then the percentage cannot enter the model request or a reserved slot
    And "Exclude: Futu" also covers both source IDs

  Scenario: An owner display directive can use another fact from the same source
    Given the owner states "Always show: WeRead"
    And the book title exceeds the display budget but its reading progress fits
    When Overview binds the current facts
    Then the reading progress is visible even if the model chose no facts
    And the title cannot displace a model selection that fits alongside the progress

  Scenario: A malformed preference file keeps the default policy
    Given the owner preference file contains an invalid rule
    When the resident agent loads the preference file
    Then Pi session details stay private
    And no source gains a required display slot

  Scenario: Every installation names the client without device configuration
    Given a fresh host has no configured Pi model gateway headers
    When the resident agent makes a chat, completion or judgment request
    Then the request identifies its client as Open deskOS
    And the header escapes the space so the Usage view shows Open deskOS

  Scenario: Only the owner can reserve a fact
    Given the owner requires a holding and forbids Pi session details
    And several other visible sources declare live facts
    When the model chooses no optional facts or the provider fails
    Then only the owner-selected holding stays visible if its current value fits
    And the frame distinguishes a successful selection from a provider failure
    And no Pi session goal, project or activity appears
    And an aggregate session count remains available

  Scenario: Overview reads as prose, not as raw measurement timestamps
    Given a live source declares a deadline as an ISO timestamp
    And another live source declares a daily change
    When Overview selects its current facts
    Then no compiled Overview text contains the raw ISO timestamp
    And the deadline is analysis context rather than a displayed fact
    And the daily change stays visible with its current local value

  Scenario: Overview displays measurements with two decimal places
    Given live sources declare numeric measurements, percentages, and counts
    When Overview compiles those facts
    Then measurements round to two decimal places and include trailing zeros
    And counts display as whole numbers
    And a change of 0.37 percent stays visible as a change
    And positive signed percentages keep their plus sign
    And negative signed percentages keep their minus sign
    And a percentage that rounds to zero carries no sign
    And the units and percentage scale stay unchanged

  Scenario: Batch reduction preserves only the model's selections
    Given one service supplies enough facts to require multiple selection batches
    And live weather and holdings sources supply complete current measurements
    When intermediate model selections omit the weather and holdings facts
    Then the host excludes those measurements from the final selection
    And an empty final selection remains empty

  Scenario: The model orders and groups distinct facts
    Given several facts share one source or service
    And a different service claims high priority
    When the model selects distinct facts from the same service
    Then the host keeps the selected facts in the supplied order and groups
    And the source appears once in each item's citations
    And the host adds no facts to fill spare space

  Scenario: A recovered source cannot choose a new fact
    Given Overview starts generation before the holdings source becomes available
    And another source remains available throughout generation
    When the source publishes a current zero daily return
    And the existing model generation is still pending
    Then Overview does not select that percentage on its own
    And it starts no second model request
    And it records no successful generation timestamp before the model completes
    And only a model selection or owner directive can show that percentage

  Scenario: Every Overview generator must bind its selection to current facts
    Given a visible source supplies a current measurement
    And the owner has no required facts
    When a generator returns free text that cites the source
    Then Overview rejects the text even if it includes a valid icon
    And a statement without segments fails validation
    And Overview reports a generation error with no selection timestamp

  Scenario: The host confirms a selected measurement before publication
    Given a model selects a current measurement
    When the source updates the value during generation without a push
    Then Overview displays only the confirmed value
    And the host makes no second model request

  Scenario: A catalog change can withdraw a source before its first read
    Given Overview requests a catalog that contains an eligible source
    When the owner hides that source before the catalog arrives
    Then Overview checks the catalog again without reading the withdrawn source

  Scenario: A withdrawn source cannot enter Overview during a retry
    Given a catalog update invalidates the first source check
    When another update hides the source during the second check
    Then Overview discards the obsolete readings before generation and display
    And it can select facts again after the catalog settles

  Scenario: A catalog update supersedes measurements during generation
    Given Overview refreshes measurements while the model selects facts
    When the owner hides a source before the refresh completes
    Then Overview cannot display the obsolete readings or coverage

  Scenario: A synthetic Overview run uses the configured Pi model without connected readings
    Given the operator selects synthetic sources for live model acceptance
    When the verifier generates Overview from the synthetic source inventory
    Then it reads no connected device or owner preference file
    And it confirms the updated value of an explicitly required synthetic measurement
    And it confirms the required reading progress when an oversized title cannot fit
    And the evidence identifies the model, requests, and selected bindings without statement text

  Scenario: A mistyped Overview acceptance option cannot enable connected sources
    Given the operator supplied an unknown source option with the run flag
    When the verifier checks its arguments
    Then it exits with an error before requesting any readings

  Scenario: Only current catalog entries can form a sentence
    Given a template contains a valid reference with unmeasured state words
    When the host resolves the template or restores it after a refresh
    Then the host rejects the invented statement
    And the host rejects duplicate or untied citations and private facts

  Scenario: A field order cannot select a different measurement
    Given a source includes unrelated fields before the fields in a compound fact
    When the model selects the compound fact
    Then the host binds the declared measurement and its related fields
    And an unrelated field cannot replace the selected measurement

  Scenario: Overview prompts and validation use the same limits
    Given the model needs to correct an invalid selection
    When it receives the request again
    Then both requests permit at most two items with eight facts each

  Scenario: Both Overview items share a single display budget
    Given the model selected two items that each fit separately but overflow together
    When the host asks the model to repair the selection
    Then the correction explains that the previous selection exceeded the shared limit
    And it gives the combined limit without copying source text or selecting a substitute
    And it describes a single fact as a valid smaller selection
    And the model can choose fewer facts from either item

  Scenario: A displayable fact can use the full Overview budget
    Given one fact fits the display but its rounded cost exceeds the limit
    When the model receives the candidate list
    Then the advertised cost of that fact fits the shared limit
    And the host validates the final text with its actual length

  Scenario: Display validation has one input format for all services
    Given the model selected two percentage readings from independent sources
    When the host validates the display
    Then each source keeps its own measurement and identity
    And a manually written value cannot pass validation with a matching icon
