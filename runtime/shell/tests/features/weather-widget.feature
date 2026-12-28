Feature: Weather instrument on the Home grid

  Scenario: Device relocation preserves the identity of Weather readings
    Given a Weather request is pending for the first device location
    When a refresh resolves a different device location
    Then the earlier response cannot publish or persist a reading for the new location
    And the new request waits for the earlier request to settle
    And its result and cache use the coordinates and label that started that request
    And an older location lookup cannot replace a newer lookup result
    And cancellation while waiting prevents the new request from starting
    And concurrent device lookups preserve a shared reading
    And a later ordinary refresh cannot suppress an explicitly forced refresh

  Scenario: Weather hides refresh metadata without hiding failures
    Given the weather source publishes a reading with an update timestamp
    When the tile renders
    Then no refresh time is displayed in any state
    And a successful reading has no source-status label
    When only a stale cached reading remains
    Then the tile shows Stale without a time
    And its temperature and range stay visible
    When the source recovers
    Then the stale notice disappears without adding a Live label

  Scenario: The tile reports a provider-backed reading
    Given ODK_WEATHER_LAT and ODK_WEATHER_LON configure a location
    When the provider answers with a current temperature, a weather code and a daily range
    Then the tile shows the rounded current temperature with its unit
    And it shows the provider's condition name and sky glyph
    And it shows the daily high and low with tabular numerals
    And no success badge is displayed
    And the place name is the configured one, never a guessed city

  Scenario: A restart shows the last reading before the provider answers
    Given a reading was cached by an earlier run
    When the Shell restarts and the tile mounts
    Then the cached reading is the first answer, marked Stale without a reading time
    And the provider read continues in the background and replaces it
    And the tile never presents an empty instrument while a cached reading exists

  Scenario: A cache keeps the tile truthful across restarts and provider outages
    Given a successful reading was cached
    When the provider fails on the next refresh
    Then the last reading stays visible
    And a Stale notice appears instead of a success badge
    And the snapshot carries the time the reading was taken

  Scenario: Without a location the tile does not invent one
    Given no location is configured
    When the tile mounts
    Then it shows placeholders rather than a temperature
    And the state badge reads Unconfigured
    And the header reads Weather without inventing a place
    And its copy says the location is not set in the desk's own voice
    And the snapshot carries the setting name for the Agent to act on
    And it performs no network request

  Scenario: The tile waits instead of claiming a failure
    Given the tile has mounted and no snapshot has arrived yet
    When the first frame is rendered
    Then it shows placeholders and a Waiting badge
    And it does not claim the source is unavailable
    And no reading, condition, or range is asserted
    When the reply arrives
    Then the tile shows the state the snapshot carries

  Scenario: A long place name cannot push the reading out of the tile
    Given a configured place name longer than a tile can carry, including CJK
    When the source publishes its snapshot
    Then the place is bounded and whitespace collapsed before it reaches the desk
    And an over-long place falls back to the configured coordinates
    And the tile's rows stay inside its frame

  Scenario: A provider failure with no cache is reported as unavailable
    Given no cached reading exists
    When the provider request fails or times out
    Then the tile shows placeholders with the instrument's unit, not an empty unit
    And the state badge reads Unavailable
    And the condition names the missing reading rather than the weather
    And the header still names the place whose reading failed
    And the provider failure stays readable without being shouted on the tile

  Scenario: The provider seam stays bounded
    Given a configured location
    When a refresh runs
    Then the request carries a bounded timeout and is aborted on expiry
    And concurrent refreshes share one in-flight request
    And a reading younger than the refresh interval is served from memory
    And the cached file is written with owner-only permissions
    And malformed provider payloads are rejected instead of rendered

  Scenario: Every provider response shape reaches a truthful state
    Given the provider returns a complete reading, a partial reading, an out-of-range
      temperature, a slow response, or an error
    When the tile renders
    Then each shape maps to a normal reading or a Stale, Unavailable, or Unconfigured notice
    And no state renders a temperature it cannot substantiate

  Scenario: A landing location replaces the tile without contradicting the desk
    Given an installed user Widget occupies the cell the built-in tile now declares
    When the Shell composes the Home grid
    Then the installed Widget reports a placement error instead of sharing the cell
    And the built-in tile renders alone in that cell
    And the desktop status names the widget that needs moving or removing

  Scenario: A host that was given a location never asks a location service
    Given ODK_WEATHER_LAT and ODK_WEATHER_LON are set in the desk's environment
    When the weather source starts
    Then it uses the configured latitude and longitude and place label
    And the device-location provider is never called
    And the snapshot reports the location came from configuration
    And the configured host stays usable while offline

  Scenario: A host without a configured location asks a location service once
    Given no weather location is configured on this host
    When the weather source resolves a location
    Then it calls the device-location provider once with a bounded timeout
    And it caches the provider's latitude, longitude and city
    And it uses the returned coordinates with the provider's city as the place label
    And the snapshot reports the location came from the device

  Scenario: A location answer without a city invents no name
    Given no weather location is configured on this host
    When the device-location provider answers with coordinates but no city
    Then the place label falls back to the coordinate rule
    And no city name is invented

  Scenario: A failed location lookup never guesses a city
    Given no weather location is configured on this host
    When the device-location provider fails, times out, or returns nonsense
    Then the source keeps a truthful unavailable state with a reason
    And no guessed city reaches the desk

  Scenario: A fresh cached location is reused
    Given the device-location provider answered within the refresh interval
    When the weather refreshes
    Then the provider is not called again
    And the cached coordinates and city remain in force

  Scenario: The weather state says where the location came from
    Given the weather source publishes any snapshot
    Then the snapshot names configured or device as the location origin
    And an unconfigured host reports no location origin

  Scenario: An explicit desk location overrides an IP exit city
    Given the desk location is configured as Wuhan
    And the IP location provider would return Taipei
    When the weather source refreshes
    Then the weather request uses the Wuhan coordinates
    And the device-location provider is never called

  Scenario: Weather cache belongs to its coordinates
    Given a cached weather reading for Taipei
    When the desk location changes to Wuhan
    Then the Taipei reading is not shown as Wuhan weather
    And a provider failure leaves Wuhan unavailable

  Scenario: The Weather App shows a short forecast from the current source
    Given the configured location has three daily forecasts
    When the Weather App shows current conditions
    Then it lists the dates, conditions, and low and high temperatures
    And the Widget keeps its current conditions and today's range
    And a cached forecast is identified as previous after a source failure
    And an older cache without forecasts still shows today's range
