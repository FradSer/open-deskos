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

  Scenario: Reading retains its design from before the interface experiment
    Given the Reading Widget displays a source excerpt with an author and cover
    When the Widget renders at a supported Cell size
    Then the original adaptive excerpt type and bottom book details remain
    And the author appears below the book title with the cover on the right
    And the normal Shell preview includes both fields from its synthetic source
    And a rule separates the excerpt from the book details
    And no separate instrument heading precedes the excerpt
    And complete text can still shrink or scroll when space is limited

  Scenario: Hidden weread acceptance renders at each requested viewport
    Given the comparison window stays hidden on a supported Shell Host
    When each of the five standard sizes loads a new Shell document
    Then rendering continues without showing the host window
    And the document uses the requested width and height after loading
    And its device scale and page zoom are one before measurements
    And Linux comparisons select software rendering before Electron is ready
    And existing per-operation deadlines and density tolerances remain unchanged

  Scenario: WeRead replacement preserves standard density and long excerpt access
    Given default and trusted selected surfaces display the existing shared density excerpt and title without optional metadata or cover
    When fonts settle at each standard viewport size and theme
    Then both satisfy the existing shared WeRead density profile
    And their fill, occupied area, and empty-band measurements agree
    And the existing long excerpt scenarios retain keyboard access to all text

  Scenario: Actual Main jointly starts independent WeRead source and surface
    Given signed source and surface selections share one external publisher policy
    When actual Main starts after surface update, rollback, and removal
    Then selected and executed revisions agree in separate Electron processes
    And the actual preload and mounted Widget preserve highlight text and metadata
    And later processes retain cache bytes without provider credentials or API requests
    And shutdown releases source IPC, discovery IPC, and signed asset routes

  Scenario: Signed WeRead surface revisions preserve separate process consumers
    Given independent source and surface selections share one external publisher policy
    When the Native CLI updates, rolls back, and removes the surface selection
    Then each selection executes in a different Electron process
    And selected and executed surface revisions agree
    And rendered states, covers, and keyboard scrolling remain unchanged
    And invalid updates preserve configuration and unaffected preferences
    And removal restores the default surface while retaining signed source and surface versions
    And the process writes its complete consumer report before exit
    And later processes read retained highlights without provider credentials or cache changes

  Scenario: Signed WeRead surfaces load captured verified code and styles
    Given the Native CLI installs an independent surface with publisher policy and explicit trust
    When actual Renderer discovery captures its signed entry and stylesheet
    And stored code and styles change before browser loading
    Then actual preload consumers retain text, decoded cover pixels, and keyboard scrolling
    And the independent surface executes without the default mount
    And shutdown removes discovery IPC and releases the signed asset protocol

  Scenario: Independent WeRead surfaces preserve display and resource behavior
    Given default and independent WeRead surfaces use shared layout and stylesheet assets
    When source responses, cover decoding, themes, fitting, and ticks update the Widget
    Then excerpts, metadata, decoded covers, and keyboard scroll behavior remain unchanged
    And release cancels fitting and image callbacks and disconnects resize observation
    And failed observer release remains retryable
    And late reading responses cannot change a remounted Widget
    And actual trusted Renderer discovery loads the independent implementation without the default mount

  Scenario: Released WeRead instances cannot change a remounted Widget
    Given a mounted WeRead Widget has pending reading and cover responses
    When the renderer releases the Widget and mounts it again
    Then it disconnects the old resize observer and cancels scheduled fitting
    And old reading success or failure cannot replace the new content
    And old cover callbacks cannot draw or hide the new cover
    And the new Widget receives its own resize observer and reading updates
    And the shared Main provider retains its service-owned lifecycle

  Scenario: WeRead release retries failed observer cleanup
    Given disconnecting the WeRead resize observer fails once
    When the renderer retries release
    Then it retries the retained observer cleanup
    And late reading responses remain unable to change the released Widget

  Scenario: WeRead draws only the currently selected cover
    Given two cover loads finish in reverse order
    When the newest cover has rendered
    Then the older cover cannot replace or hide it
    And removing the cover prevents previous callbacks from showing it again

  Scenario: Pending cover decoding survives repeated ticks
    Given the current cover image has not finished loading
    When the shared tick repeats without a source or theme change
    Then the Widget retains that image load until it completes
    And a theme change supersedes it once
    And a failed load for a changed theme remains eligible for retry

  Scenario: Long excerpts remain readable at the minimum text size
    Given a complete WeRead excerpt exceeds the available cell height at fourteen pixels
    When the Widget fits the excerpt
    Then its excerpt area permits vertical scrolling to the last character
    And the book metadata and cover remain inside the Widget
    And the complete source text remains unchanged

  Scenario: Focused excerpt retains keyboard scroll ownership
    Given a focused WeRead excerpt exceeds its visible height
    When the reader presses End and then Home
    Then the excerpt reaches its last character and returns to its start
    And the Shell stays on the Reading page
    And Escape and horizontal navigation retain their Shell behavior

  Scenario: Excerpt fitting uses the resolved layout gap
    Given the WeRead copy has a resolved row gap larger than the fitting fallback
    When the Widget fits its excerpt beside the book metadata and cover
    Then fitting reserves the actual row gap before it selects the readable text size
    And the excerpt remains vertically contained without changing its text

  Scenario: Home keeps chatbot and settings while Reading hosts WeRead
    Given the home layout is loaded
    Then it contains the chatbot and settings widgets
    And the reading page hosts the WeRead widget spanning three columns and two rows

  Scenario: WeRead widget shows the latest personal highlight
    Given the WeRead API returns recent highlights
    When the WeRead widget refreshes
    Then it displays the book title and latest highlighted text

  Scenario: WeRead widget rotates through recent highlights
    Given the WeRead widget has shown the latest highlight
    When the WeRead widget refreshes again before resync
    Then it displays the next recent highlight instead of repeating the same one

  Scenario: WeRead meta splits into title, author, and date lines
    Given the WeRead widget shows a highlight with title, author, and creation date
    When the WeRead widget renders it on the reading page
    Then the title and author appear on separate lines without book-title brackets
    And the creation date appears below without an underline
    And the cover renders beside the meta block preserving its original aspect

  Scenario: WeRead metadata retains a clear hierarchy
    Given the WeRead widget is rendered in a wide grid
    Then the title remains larger than the author
    And the author and date share one size separated by spacing

  Scenario: WeRead hero text dominates with calm spacing
    Given the WeRead widget is rendered in a wide grid
    Then the highlight text owns the top with clear size contrast against the title
    And a hairline separates the text from the meta row

  Scenario: WeRead widget reports missing credentials honestly
    Given the WeRead API key is unavailable
    When the WeRead widget refreshes
    Then it displays that WeRead is not configured

  Scenario: WeRead content stays readable inside its tile at every density
    Given the WeRead widget is rendered in a wide or compact grid
    Then its identity, status, title, and highlight remain inside the tile bounds
    And the content is vertically balanced without fabricated highlight data

  Scenario: WeRead highlight scales to fit the tile without clipping
    Given a highlight whose text is longer than the tile can show at base size
    When the WeRead widget renders it on the reading page
    Then the quote font size shrinks until its content fits or reaches the readable minimum
    And the font size never drops below the readable minimum
    And any remaining excerpt overflow stays scrollable without hiding the book metadata

  Scenario: Reading excerpt has a restrained display scale
    Given a short highlight on the wide three-column by two-row Reading page
    When the widget fits its text
    Then a wide excerpt can use up to 64 pixels when it fits the available height
    And compact excerpts use at most 48 pixels
    And the cover appears to the right of the book details
    And the source cover remains subordinate to the excerpt
    And the book title stays larger than its author and date

  Scenario: Reading uses at most three responsive text sizes
    Given a highlight with a title, author, and date
    When the reading widget changes width
    Then the excerpt font size adapts to the available space
    And the title has one supporting size
    And the author and date share the same smallest size

  Scenario: The App fits its own reading area
    Given the Widget fits an excerpt above its decoded book cover
    When the App has more room for the same excerpt
    Then its excerpt grows independently of the Widget size
    And fitting reserves the App metadata and cover measurements
    And its primary text stays at least 24 pixels

  Scenario: Reading excerpt uses the shared widget inset
    Given the reading widget is displayed on the desktop
    Then the excerpt and source row use the shared widget inset
    And neither side reserves more than 28 pixels of padding

  Scenario: Book attribution remains legible at desk distance
    Given the reading widget is approximately 1100 pixels wide
    Then the book title is approximately 44 pixels
    And the author and date share an approximately 30 pixel size
    And the right-side cover is at most 88 pixels wide outside Liquid Glass
    And Liquid Glass caps the cover width at 120 pixels
    And the cover keeps its original aspect ratio in the Widget and App

  Scenario: The Pixel theme owns the book cover filter
    Given the Widget and App have decoded a book cover
    When the active theme changes to Pixel
    Then both covers use the theme's 2 pixel blocks
    And the Widget keeps the decoded cover without loading it again
    When a new cover fails to load
    Then the Widget retries it on the next source refresh

  Scenario: Linux complete weread comparison has a bounded workload budget
    Given the complete comparison loads thirty size and theme combinations
    When it runs on Linux
    Then its fixture has a 90 second aggregate watchdog
    And its child process has a 100 second deadline
    And its ordinary parent has a 130 second deadline including preparation
    And its four-process surface revision parent has a 420 second deadline
    And source-only revision fixtures retain their 45 second watchdog
    And each readiness check retains its four second deadline
    And other hosts retain their existing aggregate deadlines

  Scenario: The App launcher leaves a long excerpt available to pointer scrolling
    Given the excerpt exceeds its readable Widget region
    When a pointer is over the excerpt
    Then the excerpt receives pointer and wheel input above the App launcher
    And its scrollbar signals the additional content
    And the book details still open the WeRead App
