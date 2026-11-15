Feature: Calm and truthful Futu holdings styling
  Scenario: The App scrollbar appears only while holdings scroll
    Given the Futu App contains more holdings than fit in its list
    Then the scrollbar thumb and track are hidden while idle
    And no scrollbar arrow buttons are shown
    When the user scrolls with the wheel, touch, or keyboard
    Then the scrollbar thumb follows the theme shape in a reserved right gutter
    And holding values and column labels stay aligned outside that gutter
    And the thumb hides after scrolling stops without moving the columns
    When the user closes the App
    Then its scroll listener and hide timer are released


  Scenario: Holdings show prices and daily returns
    Given Futu supplies positions with prices, quantities, and daily returns
    When the built-in Widget and App show the positions
    Then each visible row shows the symbol, price, and signed daily return
    And the main reading shows the aggregate daily return
    And the same prices and returns are in the accessible names
    And an absent or invalid measurement uses an unavailable marker
    And quantities remain inside the source
    When Personal Agent reads Open DeskOS Data
    Then it receives only the direction and availability summary

  Scenario: Futu shares the neighboring widgets' content frame
    Given the Shell already supplies the widget inset
    When Futu is rendered beside Weather and Hydra
    Then its body does not apply a second inset
    And the primary reading and holdings use the available content width
  Scenario: Live holdings emphasize the main reading
    Given the Futu tile has live gains and losses
    When the tile is rendered
    Then the aggregate return uses the matching semantic trend color
    And holding returns have transparent backgrounds
    And supporting state text is readable

  Scenario: Compact holdings keep the aggregate as the primary reading
    Given a live portfolio in a Cell from 186 to 360 pixels
    When complete holding rows need two lines
    Then the aggregate return remains at least 36 pixels
    And its type is at least 1.8 times the holding type
    And fewer complete rows appear before the aggregate shrinks
    And the App retains all holdings

  Scenario: State captions stay whole in a narrow cell
    Given every reachable tile state in a cell too narrow for long captions
    Then each state caption renders on one line without an ellipsis
    And each caption still says what is true about the holdings

  Scenario: Holdings copy identifies missing data and the retry action
    Given the Futu source reports an empty portfolio, an invalid reading, or missing access
    When the Widget and App render the source state
    Then their labels distinguish those states
    When the source is unavailable and the App has no cached reading
    Then its status names Refresh as the retry action

  Scenario: Cached holdings do not look live
    Given a stale snapshot contains gains and losses
    When the tile is rendered
    Then both the aggregate return and holding returns use a neutral readable color
    And the stale label remains visible

  Scenario: Themes preserve compact readability
    Given the tile is displayed in Instrument, Pixel, or Border Beam
    When compact or wide geometry is used
    Then the title remains at least 16 pixels and state text remains at least 18 pixels
    And normal holdings scale from 20 to 24 pixels within their content lane
    And data remains contained
    And Pixel numerals have normal letter spacing

  Scenario: Holdings typography follows desktop reading roles
    Given the Widget and App render at the reference desk size
    Then the Widget heading uses the desktop body size
    And the App heading uses the desktop heading size
    And filter labels, controls, and status use at least the desktop body size
    When the App opens at a compact width
    Then the controls retain the compact body size and stay in the pane

  Scenario: A narrow Cell keeps complete readings
    Given a holding has a four-digit price and a double-digit daily return
    When the Widget renders in a narrow Cell
    Then each visible row keeps the symbol, price, and daily return
    And the rows fit without horizontal or vertical scrolling
    And the Widget directs the user to the App when more holdings are available
    When the theme changes without a resize
    Then the same fields remain readable

  Scenario: Mixed currency holdings have no combined daily return
    Given a holdings snapshot contains positions in more than one currency
    When the Widget or App shows the current or retained snapshot
    Then it identifies the mixed currencies and omits the combined return
    And each visible position retains its own price and daily return

  Scenario: Find and sort holdings in the App
    Given the Futu App shows a portfolio with symbols and company names
    When the user searches or changes the sort order
    Then the App shows the matching holdings
    And unknown directions stay after reported directions
    And the aggregate daily return still describes the full portfolio
    When the reading becomes stale or recovers
    Then the App keeps the search and order
    And an empty search result differs from an empty portfolio
    And the Widget continues to show up to three complete rows

  Scenario: Existing snapshot consumers keep the shared Futu protocol
    Given the Futu source supplies a snapshot through the existing holdings endpoint
    When the Widget or App renders that response
    Then one shared projection retains prices, daily percentages, and mixed-currency availability
    And existing endpoint consumers retain the snapshot fields

  Scenario: Compact holdings retain a useful scrolling list
    Given the holdings App opens at 320 by 480 pixels
    When its search and sorting controls occupy the header
    Then the holdings list retains at least two complete rows
    And keyboard and wheel input scroll the list
    And the App can scroll to its remaining controls
