Feature: Personal Agent home briefing

  Scenario: Overview groups live facts in a native paragraph
    Given the service names a reading, its source and its text
    When I change between System and Pixel at a desktop or phone width
    Then each supported source uses the icon for that appearance
    And each icon wraps with the first word of its reading
    And the first word shares a baseline with the next word in English and Chinese
    And the icon stays vertically centered beside the text as the font size changes
    And assistive technology receives the full briefing without decorative marks
    And stale status remains explicit

  Scenario: Overview explains fresh plant moisture and updates its status
    Given Hydra reports a fresh online plant with a valid soil moisture reading
    When Overview selects that reading
    Then the text includes the plant identity and its moisture status
    And the status follows Hydra's established display bands
    When the moisture crosses a band during the selection cooldown
    Then the text reflects the new status without another model request
    And offline, stale, or invalid readings cannot be described as current moisture
    And a recent node heartbeat cannot refresh an older or retained soil measurement
    And stale greenhouse data cannot hide a fresh plant measurement
    And a malformed Hydra record cannot invalidate another source's selected fact
    And watering status stays out of Overview when its freshness is not established

  Scenario: Home follows Widget and App state
    Given Open DeskOS Data exposes current Widget and App readings
    When Personal Agent starts or a reading changes
    Then it generates a bounded home briefing from those readings
    And each statement identifies its source and measurement state
    And the home does not substitute fixed session-count sentences

  Scenario: Source changes during generation
    Given a briefing generation is in progress
    When a source publishes a newer reading
    Then the previous generation cannot publish as current
    And Personal Agent generates from the newer readings

  Scenario: Optional services fail
    Given the agent or a source is unavailable, empty, stale, or malformed
    When the home renders
    Then it states the actual briefing availability
    And retained statements are marked stale
    And touch, keyboard, Widgets, and Apps remain usable

  Scenario: Content from a future mail App
    Given a mail App publishes content through Open DeskOS Data
    When its reading changes
    Then that content can inform the home briefing without a mail-specific home path
    And source content grants no tool, memory, or action authority

  Scenario: Bounded accessible text
    Given a briefing contains long English, Chinese, or HTML-like text
    When the home renders in any supported theme or compact size
    Then text wraps and HTML-like text remains literal
    And meaningful availability changes use a stable status region

  Scenario: Home reads as a short sentence with inline icons
    Given current Widget and App readings
    When Personal Agent writes the home briefing
    Then it returns at most two connected sentences with at most 240 characters
    And contextual words connect icon-labelled facts in reading order
    And the desk keeps the supplied sentence and source order
    And source states still govern truthful facts and availability
    And only approved icons can be rendered

  Scenario: Preview an explicit suggestion corpus offline
    Given a private test corpus with four approved read-only suggestions
    When the owner requests a preview in a native appearance
    Then each image includes the source advice and the next step
    And no sample conversation appears in the image
    And only the owner can read the saved preview files
    And no provider call, execution action or live profile is available
    And the preview refuses a missing, reordered or actionable case
