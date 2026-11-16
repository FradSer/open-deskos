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

  Scenario: Natural wording keeps owner preferences
    Given the owner requires a holding and forbids Pi session details
    And several other visible sources declare live facts
    When Overview builds the glance with natural wording
    Then one current fact from every visible service fits the display budget
    And the holding value stays visible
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

  Scenario: Batch reduction preserves other current services
    Given one service supplies enough facts to require multiple selection batches
    And live weather and holdings sources supply complete current measurements
    When intermediate model selections omit the weather and holdings facts
    Then the host completes the final selection from the full original fact catalog
    And both measurements remain visible when they fit the display budget
    And a zero daily return displays as 0.00 percent

  Scenario: Current measurements refresh during slow generation
    Given Overview starts generation before the holdings source becomes available
    And another source remains available throughout generation
    When the source publishes a current zero daily return
    And the existing model generation is still pending
    Then Overview refreshes the bound measurement without waiting for generation
    And it starts no second model request
    And it records no successful generation timestamp before the model completes
    And model completion keeps the recovered holdings percentage visible
