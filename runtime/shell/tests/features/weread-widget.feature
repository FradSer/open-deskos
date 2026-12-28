Feature: WeRead highlight widget
  Scenario: Imported book covers keep a bounded raster image
    Given a book cover response uses the generic binary media type
    When its bytes identify a supported raster image within one mebibyte
    Then the source provides local image data with the detected raster media type
    And non-image bytes and larger responses remain hidden

  Scenario: Rotation covers the synchronized library instead of a few recent books
    Given notebook access returns many books with uneven highlight counts
    When the source synchronizes the library
    Then its catalog includes up to one hundred notebooks
    And each synchronization reads at most sixteen books with four concurrent bookmark requests
    And later synchronizations visit books that were not recently synchronized
    And each batch preserves the retained highlights from other books
    And it retains up to two hundred highlights distributed across those books
    And each available book appears before the rotation repeats a book
    And the latest-highlight reading still returns the newest retained excerpt

  Scenario: Cached highlights retain locally readable book covers without notebook access
    Given a retained highlight has its original remote book cover URL
    And notebook access is not configured
    When the Widget requests that retained highlight
    Then the source resolves the cover into local image data
    And it sends no authenticated notebook request
    And the book, excerpt, and timestamp stay unchanged
    And a failed cover request remains eligible for retry
    When Pixel is selected
    Then the Widget and App covers use the shared two-pixel media filter

  Scenario: The latest highlight for a saved Intent stays separate from display rotation
    Given the WeRead source has newer and older highlights
    When an Intent reads the latest highlight through Open DeskOS Data
    Then the reading returns the newest available excerpt
    And the read does not rotate the excerpt shown on the Widget

  Scenario: WeRead widget shows the latest personal highlight
    Given the WeRead API returns recent highlights
    When the WeRead widget refreshes
    Then it displays the book title and latest highlighted text

  Scenario: WeRead widget rotates through recent highlights
    Given the WeRead widget has shown the latest highlight
    When the WeRead widget refreshes again before resync
    Then it displays the next recent highlight instead of repeating the same one

  Scenario: WeRead widget reports missing credentials honestly
    Given the WeRead API key is unavailable
    When the WeRead widget refreshes
    Then it displays that WeRead is not configured
