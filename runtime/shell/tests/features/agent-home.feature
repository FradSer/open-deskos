Feature: Personal Agent home briefing

  Scenario: Overview prose separates its connectors from its facts
    Given a live briefing joins two facts with the word and
    When Today renders the Overview sentence
    Then the connector uses the subdued secondary tier
    And each fact keeps the primary reading tier
    And the connector and facts remain distinct colors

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
    And reordering plants preserves the selected plant identity
    And an ambiguous plant identity cannot bind another plant's reading
    And an unavailable plant measurement has a clear availability status
    When a fresh measurement returns during the cooldown
    Then Overview shows its current moisture status

  Scenario: Overview presents the state alongside an Agent goal
    Given a Pi session reports a goal and its current state
    When Overview selects the goal
    Then it includes the current state with the goal
    And it updates that state without another model request
    And a Pi session reports its lifecycle with product terms
    And an unrelated source cannot assign its state to a goal
    And a resident Agent goal includes its current task state

  Scenario: A selected source recovers beside another source
    Given Overview selects a Pi goal and a Weather fact
    When Pi becomes unavailable during the selection cooldown
    Then the current Weather fact remains visible
    When Pi returns with the selected goal and a new state
    Then both selected facts return without another model request
    And hidden or removed sources cannot restore their old facts
    And the same recovery applies when the source disconnects during generation
    And a hidden or removed source needs a new selection after it returns

  Scenario: A temporary producer catalog failure preserves a selection
    Given Overview selects an Agent goal and a Weather fact
    When the Agent producer catalog cannot be read
    Then the Weather fact remains visible without the Agent goal
    When the producer catalog and goal become available again
    Then both facts return without another model request
    When the producer catalog confirms the Agent goal was removed
    Then its old selection cannot return

  Scenario: A source changes during the final confirmation
    Given Overview selects a local Weather fact
    When a source update arrives during the confirmation read
    Then Overview does not present the captured old reading as current
    And a later refresh can show the new reading

  Scenario: A judgment endpoint has an independent address
    Given dialogue and judgment use the same configured provider
    When a separate judgment address is configured
    Then classification uses the judgment address
    And dialogue retains its configured address and authentication

  Scenario: Overview uses no Jev judgment
    Given optional Jev is enabled and all visible sources provide current facts
    When the resident Agent generates Overview
    Then no Jev classification request serves Overview selection
    And the configured generation model receives every current fact
    And a Jev failure cannot mark Overview generation as failed
    And other Jev consumers remain independent

  Scenario: Overview survives a failing selection model
    Given current sources provide facts
    When the selection model fails
    Then Overview reports the failure and retains only compatible earlier selections and explicit pins
    And it records no successful generation timestamp
    And the failure does not stop later refreshes

  Scenario: Pi sessions are summarized by count
    Given several Pi sessions report the same state
    When Overview builds the glance
    Then it states how many sessions share that state once
    And it does not repeat the same state for every session

  Scenario: Selection considers all eligible readings across a large inventory
    Given visible sources provide more than one generation batch of facts
    When the generation model selects their current facts
    Then the model can omit services and select several distinct facts from one service
    And the host keeps the chosen order and display budget
    And each selected fact still binds to its local source

  Scenario: An empty model selection remains empty without owner pins
    Given visible sources provide current facts
    When the selection model returns no items
    Then Overview respects the empty selection and records the successful generation
    And only an explicit owner pin can add a permitted fact

  Scenario: Concise holdings copy still generates
    Given a holding reports a daily change
    When Overview binds its concise fact without the source label
    Then the fact passes local validation and appears in Overview

  Scenario: Concise copy carries the fact, not the source label
    Given a plant, the weather and a holding are selected
    When Overview renders their text
    Then the plant reads as its name, moisture status and percentage
    And the weather reads as its temperature, condition and place
    And the holding reads as its daily change
    And the quota window states its allowance once without repeating labels or the service name
    And the leading icon still identifies each service
    And the moisture status word and its percentage carry the firmware severity colour
    And critical and low remaining percentages use the Widget red while healthy percentages use the Widget green
    And greenhouse humidity carries a severity colour without blue
    And each value and severity word uses the shared Widget and App accent tokens

  Scenario: Generated Overview colors match Widgets and Apps
    Given Overview binds live gains, losses, soil moisture, quota, and task states
    When Instrument, Pixel, Border Beam, or Liquid Glass renders those facts
    Then positive and healthy values use the same green as Widget and App readings
    And negative, critical, and warning values use the same red as Widget and App readings
    And changing the shared accent tokens updates all three surfaces together
    And zero and retained portfolio values remain neutral
    And source icons keep their existing category colors

  Scenario: Overview limits private data sent for model selection
    Given Overview receives private facts from visible sources
    When models evaluate the facts
    Then the requests omit private identifiers and source text
    And the selected fact binds to the current local source

  Scenario: Overview limits model generation while current readings keep updating
    Given Overview has completed an initial model selection
    When Pi activity and other source values change repeatedly
    Then each model selection waits at least fifteen minutes after the previous attempt finishes
    And compatible selected facts bind to current values and task identities during the cooldown
    And deferred selection does not restart the generation indicator
    And removed or hidden facts cannot remain displayed
    And unchanged selection context retains the fifteen-minute template lifetime

  Scenario: Failed Overview generation backs off without freezing source readings
    Given the Overview model request fails
    When source pushes and periodic checks continue
    Then retries wait fifteen minutes after the first failure and thirty minutes after each later failure
    And source changes cannot bypass that retry deadline
    And current bound facts keep the error state and a zero success timestamp
    And successful generation restores the normal fifteen-minute minimum

  Scenario: Pi verification metadata cannot replace a useful report
    Given Pi reports include task names, content, and verification metadata
    When Overview selects facts or recovers from a generation failure
    Then verification metadata remains available for analysis
    And verification metadata cannot appear as a separate Overview fact
    And report content keeps its reported attribution without raw verification codes
    And local and reported terminal states retain their verification qualifiers
    And absent verification uses reported attribution without raw backend codes

  Scenario: Generation status stays inside the Overview indicator
    Given Overview can retain current source-bound readings
    When generation fails or current state cannot be confirmed
    Then the existing spinner shows a static failure mark
    And its accessible label explains automatic recovery
    And the paragraph contains no generation error text
    And an empty failure leaves the paragraph empty
    And replacing or restoring the service retains the indicator status
    And the Markdown content container retains its accessible status role

  Scenario: Each service supplies at most one Overview fact
    Given Pi supplies session fields and several remote reports
    And resident Agent tasks share their own service
    When all facts participate in selection or recovery
    Then only the first selected fact from each service is displayed
    And declared producer readings pass through the single data registry
    And different services with the same icon remain independent
    And ignored duplicate facts cannot fail generation or enter later selection rounds
    And a selected analysis-only fact receives the bounded format correction
    And that correction lists only displayable choices with their original selectors

  Scenario: Overview supports safe Markdown
    Given a selected source contains emphasis, lists, code, and links
    When Overview renders the source-bound text
    Then Markdown uses local semantic styling in each theme
    And HTML remains literal and images cannot load
    And links remain display-only text
    And temperatures and signed percentages retain their formatting

  Scenario: All connected sources can inform Overview
    Given more than 64 visible data sources with different declared priorities
    When Overview reads current desk information
    Then every visible source participates in bounded batches
    And no source has a reserved display position
    And one failed source does not exclude healthy sources

  Scenario: Pi Agent activity informs the same selection
    Given Pi sessions expose goals, activity, and waiting states
    And resident agents expose running tasks and completion verification
    When an agent waits, fails, or reports a result
    Then Overview evaluates that change with all other current facts
    And reported completion does not establish verified completion

  Scenario: A real model evaluates the complete Overview inventory
    Given an explicitly authorized live provider and isolated agent state
    When the live verifier supplies more than 64 sources and Agent state changes
    Then every source fact reaches a tool-free model session
    And failed, waiting, and running Agent tasks can enter Overview
    And connected device readings pass the same selection and binding checks
    And the verifier records source coverage separately from synthetic scenarios
    And compact inventories use one request within the input byte budget
    And independent batches run concurrently within the shared deadline

  Scenario: Overview selection retains native Pi configuration
    Given a configured model and thinking level
    When Overview starts an isolated selection
    Then Pi resolves capabilities and output limits for the selected model
    And the resident settings remain unchanged

  Scenario: Busy Pi activity does not starve Overview
    Given a model selection is pending while Pi activity changes
    When the selection completes
    Then selected facts bind to current activity and verification qualifiers
    And changed selection context schedules another selection
    And removed facts and hidden sources cannot remain displayed
    And reordered sessions retain their selected task identities

  Scenario: Fresh facts survive generation failure
    Given Overview has an earlier generated summary
    And current source values have changed
    When summary generation fails
    Then Overview can show current source-bound facts with an error state
    And it does not restore a fixed portfolio, weather, and Pi combination
  Scenario: Conversation history mounts in bounded batches
    Given the resident snapshot contains remote updates, owner turns, and session replies
    When the conversation opens
    Then only the latest twelve timeline items create message nodes
    And older items remain data until the user scrolls upward or uses Home at the top
    When an earlier batch is added
    Then the previously visible message keeps its screen position
    And existing message nodes and the unsent draft remain unchanged
    And thread selection, exact reply references, and live messages remain usable
    And a deferred reply follows its exact source when the canonical thread changes
    And later snapshots retain already received owner turns and replies within their existing 128-entry bounds
    And an expired reply keeps a shared message while its owner turn still retains it
    And new live turns expire old owner pairs without duplicate or orphan message nodes
    And a received legacy remote update without a timestamp can enter the latest batch
    And the composer stays outside the single scroll region
    And loading history sends no task request or model request

  Scenario: Actual child execution reaches the conversation through the resident channel
    Given an isolated resident uses Durable execution with an offline provider
    And a saved reporter has a book avatar
    And the geometry fixture releases its status and consumer readiness handlers
    And only the actual Shell main frame can acknowledge consumer readiness
    When the user submits a task through the composer
    Then keyboard input enables Send only after a nonempty draft is entered
    And an empty draft remains disabled after admission and reconnection
    And the service socket and Shell client deliver the running identity to the conversation
    And interrupted transport shows unavailable activity until the channel recovers
    And cancellation and completion remove inactive activity
    And a resident restart preserves the saved identity for another task
    And success and expected failures require the actual normal fixture close

  Scenario: Running saved children have identities in the conversation
    Given the resident reports saved child tasks with built-in avatars
    When a child starts, runs, or receives cancellation
    Then the conversation shows its saved name, avatar, and actual state
    And the composer remains outside the single conversation scroll region
    And long names wrap in narrow windows and large text
    And unavailable transport cannot leave an old task labelled Running
    And released status callbacks cannot change the conversation

  Scenario: The Agent capsule keeps the name clear above its status
    Given the Agent uses its default name and is idle
    When the capsule renders in a supported theme at desktop or compact widths
    Then the complete default name stays on one line
    And the name stays on the horizontal center of the capsule
    And the visible name and status group stays on the vertical center
    And the capsule keeps its outline when the status line is shown or hidden
    And the capsule keeps a touch target of at least 44 pixels
    When a long name or status is displayed
    Then the name truncates inside the capsule without wrapping
    And the status truncates below the name inside the same capsule without moving the conversation
    And the accessible name retains the complete Agent name and status

  Scenario: Text input focus follows the composer capsule
    Given the resident Agent composer is visible in a supported theme
    When the user focuses its text input with the keyboard or pointer
    Then a visible focus outline follows the outer composer shape
    And the text input has no separate rectangular outline
    And the microphone and send buttons retain their own keyboard focus indicators

  Scenario: Overview copy fits inside the established card
    Given Overview has a fixed grid-row footprint
    When briefing length or the available copy area changes
    Then only briefing text and inline icons resize together
    And weekday, date, card geometry, and Widget placement stay unchanged
    And copy fits within the remaining area above its readable floor
    And longer content remains reachable at that floor
    And short copy grows above 48 pixels when the available space permits
    And dense copy shrinks and short copy grows again after an update
    And resizing between handheld and desktop sizes refits the same Overview
    And replacement and restored Dashboard implementations keep this behavior

  Scenario: Overview uses its row without an empty band above Widgets
    Given Overview stays above the three-column two-row Widget grid
    When short or dense briefing text renders at handheld or desktop sizes
    Then Overview uses the full allocated row above the Widget viewport
    And its last line leaves at most twelve pixels inside that row
    And the date stays at the top while copy resizes independently
    And Widget dimensions, gaps, pagination, and page positions stay unchanged
    And replacement and restored Dashboard implementations retain the same spacing

  Scenario: Home preserves the saved name in a read-only capsule
    Given the Agent has a previously saved name
    When the Agent panel renders
    Then the title displays the saved name without changing the stored identity
    And the capsule has no arrow or identity editor
    And the capsule has no pointer or keyboard editing interaction

  Scenario: Conversation uses separate spaced message bubbles
    Given the Agent has a name and a conversation with replies
    When replies stream, notifications arrive, or the identity changes
    Then the name appears visually only in the panel heading
    And each Agent reply has a background container
    And short and long Agent replies share the same width
    And each independent notification has its own message container
    And consecutive messages have a visible 24 pixel gap
    And the heading and input icons stay synchronized with the accessible identity
    And conversation messages have no avatars or timestamps
    And streaming updates preserve the message containers

  Scenario: Message surfaces remain distinct and readable in every theme
    Given the conversation contains owner messages, ordinary replies, and generated replies
    When the Shell renders each supported theme at handheld and compact sizes
    Then Agent bubbles use a visibly elevated neutral fill
    And owner messages use a distinct brighter fill
    And each bubble has a visible inset edge without changing its layout
    And primary and supporting message text have at least 4.5 to 1 contrast
    And replies keep their 24 pixel type, padding, and Reply placement
    And the floating header remains transparent around its outlined name capsule
    And increased contrast strengthens message edges
    And forced colors use the system canvas and text colors

  Scenario: The Overview date stays legible on the handheld
    Given the Shell renders Overview at 1280 by 800
    When the weekday and date share the Overview header
    Then the weekday is at least 38 pixels and the date is at least 18 pixels

  Scenario: Native fade snapshots observe each rendered mask state
    Given the conversation scrolls below its stationary heading
    When a native screenshot compares the top fade with an unmasked conversation
    Then each mask state reaches two renderer frames before native capture
    And the computed mask matches the state under test
    And native capture also completes while forced colors are active
    And no capture marker remains in the document
    And the original pixel difference threshold remains required

  Scenario: Normal design previews contain consistent populated readings
    Given an isolated preview uses synthetic desk data
    When the preview captures a supported theme
    Then every Home Widget shows representative content
    And Overview facts agree with the Widget readings
    And Camera uses a decoded synthetic frame without hardware capture
    And a fixture-only Pomodoro reading is identified as simulated
    And the complete timer reading stays centered with space inside its dial
    And the Agent shows one representative conversation
    And failure scenarios remain separate from normal preview captures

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
    Then Markdown wraps and HTML-like text remains literal
    And meaningful availability changes use a stable status region

  Scenario: Home reads as a short sentence with inline icons
    Given current Widget and App readings
    When Personal Agent writes the home briefing
    Then it returns at most two connected sentences with at most 240 characters
    And contextual words connect icon-labelled facts in reading order
    And the renderer shows one paragraph with muted context and bright facts
    And source states still govern truthful facts and availability
    And only approved icons can be rendered

  Scenario: Overview has no attribution metadata or source controls
    Given the home shows a generated briefing
    When Overview renders in a supported theme
    Then it has no Personal Agent attribution or update timestamp
    And it has no Sources disclosure or focusable source controls
    And the briefing paragraph announces availability changes

  Scenario: Restrained source color and changing readings
    Given the home contains temperature and Pi session facts
    When their current readings change
    Then Personal Agent receives the new values and regenerates the sentence
    And live fact icons use restrained source color while text stays neutral
    And retained facts lose live color during refresh or failure

  Scenario: Plugins declare fields without reserved home positions
    Given Futu declares legacy required metadata and another plugin declares hidden data
    When Personal Agent generates the home
    Then current facts compete without category or priority slots
    And hidden readings do not enter generation
    And all other readings participate through their declared fields

  Scenario: Compact temperature units
    Given a temperature fact uses degrees Celsius
    When the home renders in Pixel
    Then its unit stays compact without a full pixel cell between the degree and C

  Scenario: Model correction preserves fact identity
    Given a generated selection contains an unknown or repeated fact selector
    When Personal Agent corrects the response
    Then the correction uses only the captured fact catalog
    And no source gains a mandatory position

  Scenario: Futu shows only its daily percentage
    Given Futu publishes a daily percentage change
    When Personal Agent generates the home
    Then a selected Futu fact contributes only its signed daily percentage
    And live gains and losses use the shared Widget and App accent colors
    And zero and retained percentages use neutral color

  Scenario: Weekday and date share a visual center
    Given the home header has room for the weekday and date
    When the home renders in a supported theme
    Then the weekday and date align vertically at their centers

  Scenario: Source color extends beyond gain and loss
    Given live weather, Pi sessions, and plant facts
    When the home renders
    Then their icons use distinct restrained semantic colors
    And portfolio icons use a muted green beside directional percentages
    And retained source icons keep their category colors

  Scenario: Home accents avoid blue
    Given live weather and Pi session facts
    When the home renders
    Then weather uses a muted warm gold icon
    And Pi sessions use a muted rose icon
    And no source accent uses blue

  Scenario: Plugin values bind independently of generated layout
    Given Personal Agent generates a template with plugin field references
    When temperature, session counts, or daily percentage change
    Then the host binds current plugin values into the same template
    And ordinary numeric changes need no second model generation
    And meaningful activity and availability changes require selection again
    And literal generated numbers and unknown field references are rejected
    And a source availability change requires a matching template

  Scenario: Weather label and Pixel Celsius remain readable
    Given a live weather fact on the home
    When the fact wraps in a supported theme
    Then Weather stays complete beside its icon
    And the Pixel theme uses a square degree mark and pixel C
    And the temperature keeps its unit without extra spacing

  Scenario: Home uses available width and stable source icon colors
    Given a home paragraph with weather, Pi sessions, and an unavailable portfolio
    When the home renders or retains its previous reading
    Then the paragraph uses the full content width
    And source icons retain distinct restrained colors
    And unavailable and retained values keep explicit state text

  Scenario: Released Dashboard callbacks cannot change a later placement
    Given Dashboard subscribes to briefing updates and the shared Tick
    When its placement releases and the same container mounts again
    Then callbacks captured from the released placement cannot change either placement
    And the current placement still accepts briefing and date updates
    And failed unsubscribe retains cleanup ownership until retry

  Scenario: An independent Dashboard preserves briefing behavior during runtime replacement
    Given Today displays safe Markdown briefing segments and truthful availability
    When a development or signed independent Dashboard replaces the default page
    Then the same page container displays equivalent values and source states
    And Instrument, Pixel, and Border Beam retain equivalent rendered content
    And date updates and briefing availability remain available
    And the foreground App stays mounted and Back returns to the same selected page
    And built-in recovery preserves the document and neighboring placements

  Scenario: Dashboard compatibility rejects changed state text
    Given an independent Dashboard loads through the development or signed installation path
    When its empty briefing message differs from the current product behavior
    Then the rendered comparison fails at the changed message
    And fixture cleanup releases the selected implementation before profile removal

  Scenario: Authenticated Dashboard activation preserves the complete Main composition
    Given production Main enables every plugin with private state and controlled external inputs
    And the Shell starts with a built-in or signed Dashboard
    And the actual Bot client has no external transport during injected briefing comparisons
    When the CLI activates signed Dashboard revisions and restores the built-in page
    Then the same Today container renders compatible briefings in all three themes
    And briefing and Tick subscription counts remain stable
    And the foreground App, selected page, and peer ports remain unchanged
    And recovery works with malformed configuration and revoked publisher trust
    And shutdown releases subscriptions, handlers, protocol routes, and private listeners

  Scenario: Production Dashboard acceptance rejects missing briefing ownership
    Given a signed Dashboard candidate omits its briefing subscription
    When the authenticated activation path selects the candidate
    Then the subscription ownership assertion fails after activation
    And the fixture closes before its private profile is removed

  Scenario: Hidden Dashboard comparisons retain declared rendering inputs
    Given a hidden host window has different native bounds or display scaling
    When the fixture prepares its comparison document
    Then its renderer viewport is 1920 by 1280 at unit scale before measurement
    And offscreen rendering supplies frames without showing the window
    And Linux uses isolated software rendering
    And briefing, placement, pointer, release, recovery, and deadline assertions remain required

  Scenario: Agent and briefing stay beside paged Widgets
    Given the Shell has current desk readings and a Personal Agent session
    When the user changes a Widget page by touch or keyboard
    Then Overview stays at the top of the left desk pane
    And the Personal Agent stays in the right pane
    And only the Widgets below Overview and the selected page marker change
    And the date stays on the same line as the weekday
    And display-only Widgets have a subtle outer border

  Scenario: Text and voice share the resident conversation
    Given Personal Agent is available
    When the user sends text or records a spoken request
    Then the resident session streams its reply into one conversation scroll area
    And the composer stays at the bottom
    And the configured name and icon identify the header, replies, and composer
    And unavailable or uncertain delivery keeps the draft with an explicit error
    And typing arrow keys does not change the Widget page

  Scenario: State Bar distinguishes missing evidence
    Given a peripheral source has not reported its state
    When the State Bar renders
    Then its accessible state says Unknown rather than Disconnected
    And unavailable and disconnected sources have distinct accessible text
    And status icons show no corner badges
    And network reachability does not claim a confirmed Wi-Fi connection

  Scenario: A streaming turn survives transport recovery
    Given the resident Agent has a partial response
    When the service becomes unavailable and resumes the same response
    Then the conversation keeps one user message and one response
    And a completed turn permits the same question in a new turn

  Scenario: A late text receipt preserves the final service state
    Given a typed request completes before its receipt arrives
    When the receipt confirms delivery
    Then the Agent keeps the completed response and quiet idle header

  Scenario: Stop replaces Send during an eligible response
    Given the resident offers Stop for the displayed owner turn
    When the user activates Stop response in the composer
    Then the Shell sends only that turn identifier and keeps the draft and partial reply
    And the composer waits for the resident to confirm the outcome
    And an old button or a late receipt cannot stop or change the next turn
    And a recording still has separate Send and Cancel controls

  Scenario: A focused Stop control expires when the resident finishes
    Given the user has keyboard focus on Stop response
    When the resident finishes before the user activates the control
    Then focus returns to the composer without submitting the draft
    And the retired control cannot affect the next response

  Scenario: The resident microphone stops and starts voice turns
    Given the Agent is recording a voice request
    When the user selects Send voice request
    Then the Shell submits the recording through the existing recording control once
    And the next microphone action can start another voice turn

  Scenario: App account values remain readable beside the Agent
    Given the Agent occupies the left side of a compact desk
    When the user opens the AI usage App from its Home Widget
    Then account values have a font size of at least 14 pixels
    And all account details remain reachable by scrolling

  Scenario: A long Agent name leaves room for conversation
    Given the Agent name contains 40 CJK characters
    When the desk is 320 pixels wide in a supported theme
    Then the name wraps without hiding the composer
    And the conversation retains a usable scroll area

  Scenario: A connected gamepad stays visible in the compact State Bar
    Given a gamepad is connected
    When the desk is 320 pixels wide
    Then the presence icon stays inside the State Bar
    And Pi status retains space beside the icon

  Scenario: Agent recovery feedback remains readable
    Given a Personal Agent request fails
    When the resident Agent shows recovery feedback
    Then the feedback uses at least 14 pixel text
    And its live status region announces the available recovery action

  Scenario: Home retains the established State Bar design
    Given the resident Agent is beside the previous Overview
    When the Shell renders in a supported theme
    Then the State Bar retains its icon scale, Pi capsule, and clock typography
    And its reserved height is 64 pixels on landscape desktop panels
    And compact layouts reserve 64 to 88 pixels according to their icon scale
    And its buttons retain at least 44 pixels of touch height
    And the avatar keeps its current 96-pixel desktop and 64-pixel compact sizes
    And the desk and Personal Agent use the reclaimed vertical space
    And peripheral availability remains identifiable without a row of device descriptions

  Scenario: The desk grid shows more instruments without oversized hero tiles
    Given Overview stays above the Widget pages
    When the desk pane changes width
    Then the grid derives its columns and square unit size from that pane
    And the left desk pane has three columns and three rows when space permits
    And Overview spans the three columns in the first row
    And the reference panel shows six home Widgets in the remaining two rows
    And each Widget unit remains square and at least 200 pixels on the target panel
    And Pi sessions and Pomodoro each use one square unit
    And Hydra retains its wide first row on the next page
    And compact pages keep all Widgets reachable without horizontal overflow
    And Pixel Pi readings stay inside a compact square when the summary is visible

  Scenario: Home omits the separate time and date Widgets
    Given the left desk pane keeps Overview above a three-column two-row Widget grid
    When Home renders
    Then no page contains the clock or almanac Widget
    And the State Bar time and Overview date remain visible
    And existing portfolio and camera Widgets fill the released Home cells

  Scenario: The resident Agent leaves more room for a tightly fitted grid
    Given the desk has room for a three-column two-row Widget grid
    When Home renders or the window changes size in a supported theme
    Then the Agent uses the width left by the fitted square canvas
    And square Widget units use the available width and height
    And the reference panel leaves one outer margin above pagination with integer-cell rounding
    And Widget gaps and outer vertical margins are 16 pixels
    And Overview stays above the grid and the composer stays reachable

  Scenario: Overview and Widgets share one three-column canvas
    Given the reference panel has room for three square columns and two Widget rows
    When Home renders in Instrument, Pixel, or Border Beam
    Then Overview spans the same left and right edges as the Widget grid
    And Overview and Widgets use the largest three-row square canvas that fits the pane
    And Overview uses the row above Widgets across all three columns
    And six complete Widgets and pagination remain visible on the reference panel
    And handheld panels fit all six Widgets without vertical canvas scrolling
    And every handheld Widget remains square and uses its compact composition
    And intermediate pane widths reduce columns before violating that floor
    And Overview stays in the same position across the Widget pages

  Scenario: Overview stays above the paging viewport
    Given the desk has a three-column three-row canvas
    When the user pages from Home through Desk to Reading and back
    Then the same Overview remains above the viewport
    And its bounds and briefing content stay constant
    And WeRead fills the two rows below Overview on Reading
    And Overview has no border and keeps at least one grid-row height
    And Overview fills spare height before the Widget viewport

  Scenario: The conversation uses spare width beside a square canvas
    Given Home has a three-column three-row canvas
    When a wide window has more width than the square canvas needs
    Then the Personal Agent grows instead of adding empty bands beside Widgets
    And the Widget canvas keeps 32 pixel horizontal margins in wide windows
    And compact windows keep 20 pixel horizontal canvas margins
    And every one-by-one Widget stays square in all three themes
    And Overview stays borderless and visible during paging

  Scenario: The resident conversation follows the reference layout
    Given the Agent has real conversation messages
    And the scroll fixture extends beyond the near-latest threshold
    When the Personal Agent renders in a supported theme
    Then one avatar is centered above a compact name and status capsule
    And the capsule is a read-only group with no arrow or identity editor
    And assistant replies use rounded bubbles without repeated avatars
    And the composer floats over the bottom of the single conversation scroll region
    And scrolling earlier messages preserves the composer position
    And Jump to latest restores the newest message
    And Jump to latest floats above message content at the bottom of the conversation
    And showing or hiding it preserves the conversation and composer bounds
    And its keyboard order follows the conversation before the composer
    And hover, pressed, and keyboard focus states use the current theme
    And returning to the conversation shows its focus outline inside the scroll view
    And scroll controls are checked after the native scroll event settles
    And messages and the scroll track fade into the top edge of the conversation
    And scrolling messages remain visible throughout the avatar and name region, including its top edge
    And the fade starts at the top with partial visibility and strengthens toward the conversation body
    And the fade continues into the first bubble edge before the body text begins
    And the first message starts below the avatar and name at the top of the conversation
    And scrolling moves messages behind the avatar and name
    And the composer stays interactive
    And forced colors keep the conversation unmasked
    And the native scrollbar is transparent until scrolling and fades after scrolling stops
    And reduced motion hides the idle scrollbar without a fade
    And narrow windows and long names retain usable input and recovery text
    And the interface does not add the reference image sample questions

  Scenario: The floating Agent header does not create a black message band
    Given enough messages scroll behind the avatar and themed name capsule
    When the header renders in each supported theme
    Then native pixels show at least 15 percent of the unmasked message signal at the top
    And the top still softens the messages instead of showing them at full strength
    And the capsule retains its fill and outline
    And wheel input over the header scrolls the messages without moving the header

  Scenario: The Agent name capsule separates from scrolling messages
    Given messages remain visible behind the transparent Agent header
    When a supported theme renders the name capsule
    Then the capsule uses an opaque elevated theme fill
    And its one-pixel outline has at least three-to-one contrast against its fill
    And the surrounding header keeps the existing message visibility
    And idle and active states retain the same capsule frame

  Scenario: Long service errors keep the Agent capsule compact
    Given the resident service reports a long suggestions error
    When the Agent shows its status
    Then the capsule shows a short unavailable caption
    And its accessible name contains the visible Agent name and status
    And the capsule has no disclosure, edit form, or keyboard stop

  Scenario: Hidden Agent layout comparisons use settled viewport dimensions
    Given the Agent fixture uses a private offscreen window
    When it changes viewport or theme
    Then Chromium reports the requested viewport at unit scale
    And layout measurements wait for the matching grid, fonts, and frames
    And the original State Bar and interaction assertions remain required

Scenario: Remote Pi synthesis stays in the same Agent conversation
  Given the reviewed remote conversation capability has retained synthesized Pi reports
  When the Agent page opens or receives an updated service frame
  Then the existing conversation shows each retained synthesis once
  And task labels identify the work while exact references remain in the service
  And coverage metadata stays outside the conversation while connection failures remain visible
  And incoming reports do not submit owner messages

Scenario: Personal Agent reports completed tasks as short conversation messages
  Given the resident retains legacy task reports and new assistant updates
  When the conversation receives or reconnects to those messages
  Then each new update appears once in its original order as an assistant bubble
  And source identifiers and audit labels stay outside the conversation
  And legacy reports remain complete in the same message timeline
  And unavailable task connections use a short header status
  And the existing conversation is the only scroll region behind the fixed composer
  And keyboard focus and the current reading position survive repeated frames

Scenario: Personal Agent keeps provider diagnostics out of the conversation
  Given the resident model is ready with optional Jev disabled or unavailable
  When the Agent receives status changes or reconnects
  Then the ready header shows no status caption or provider labels
  And optional provider failures do not create warnings or conversation messages
  And an actual readiness failure remains visible without claiming authentication passed
  And the single scroll region and fixed composer remain usable

Scenario: Overview refresh uses the weekday indicator without adding chat text
  Given Overview shows a red presence dot beside its weekday
  When the existing briefing state becomes loading
  Then that same indicator shows a spinner in the same position
  And successful generation restores the red dot
  And failed generation shows a static failure mark inside the same indicator
  And loading preserves the previous briefing text without adding refresh narration
  And an initial load uses the empty placeholder with an accessible busy state
  And automatic refresh preserves all conversation text and message nodes
  And explicit owner questions and completed task messages remain available
  And reduced motion keeps a static busy indicator and accessible busy state

Scenario: A calm conversation keeps provenance outside the message timeline
  Given the Agent receives completed updates and durable owner replies
  When the conversation opens with a ready model
  Then natural message text and one explicit Reply action are the primary content
  And session identifiers, source references, verification and successful receipts stay outside the message timeline
  And an update with several sessions requires an explicit source choice before replying
  And uncertain or failed delivery remains visible with a useful next step
  And unavailable connections remain visible without repeated provider metadata
  And running subagent identities and avatars remain visible
  And task names, reply references and the fixed composer remain keyboard and touch accessible
  And repeated frames preserve the same messages, focus and reading position
  And the compact composer uses a short placeholder with an identity-specific accessible label

Scenario: AI-selected session replies retain the original owner turn
  Given an ordinary owner turn has a host-generated execution identity
  When the host binds that execution to a durable session reply with the same identity
  Then the conversation reuses its original owner and assistant message nodes
  And the answer belongs to the selected session thread without matching historical text
  And delivery status remains independent from the assistant answer
  And a fresh mount with a combined owner and durable reply snapshot creates no duplicate messages
  And legacy origin history stays before its replayed owner reply without inventing timestamps

Scenario: Both displays show the same central conversation history
  Given the central Agent publishes bounded owner turns with stable identities
  When a display connects, reconnects, or reopens the conversation
  Then each owner turn and answer appears once in chronological order
  And an exact owner identity shares existing durable session reply nodes
  And a historical snapshot cannot replace newer live text or the current draft
  And an interrupted turn remains explicitly unconfirmed without claiming completion
  And malformed or older history frames cannot replace the retained history

Scenario: Conversation type adapts to the available Agent pane
  Given the same conversation appears in reference and compact panes
  When its pane width changes independently from the host platform
  Then primary conversation text remains at least 20 pixels and grows within its readable range
  And composer input remains at least 20 pixels without clipping its short placeholder
  And long CJK text wraps inside the single conversation scroller
  And the fixed composer and 44-pixel controls remain visible in each supported theme

Scenario: The input capsule floats over the full conversation
  Given a long conversation in each theme at desktop and compact sizes
  When the owner scrolls through messages above the composer
  Then the conversation continues behind the input capsule to the bottom of the Agent pane
  And the lower scroll edge fades with the same gradual visibility as the header
  And the floating input capsule and its controls stay outside the gradient
  And the composer receives input above the messages
  And Jump to latest floats directly above the input controls
  When the composer grows or a reply reference appears
  Then its overlay reserves enough scroll space without moving the visible message
  When the owner reaches the latest message
  Then the complete last message and its actions stay above the input overlay

Scenario: A compact desk gives Overview a full readable row
  Given the desk is 480 or 320 pixels wide and stacks below the conversation
  When its Widget grid uses a single readable column
  Then Overview uses the available row without changing Widget sizes
  And the full date and weekday retain their shared text baseline
  And the full month in September 30, 2026 stays readable without clipping
  And compact Widget pages reserve only the scrollbar space that they use
  And the presence dot and refresh spinner retain their footprint
  And the desktop Overview stays aligned with its three-column Widget grid

Scenario: Hidden previews capture the current native viewport
  Given an offscreen preview has valid layout before its native surface is ready
  When the harness captures the viewport or a scrollbar crop
  Then it first requires a nonempty native frame with the full viewport size
  And it reads current compositor pixels with the original capture rectangle
  And paint failures stop within a deadline without retries

  Scenario: The Personal Agent conversation shows messages and task names
    Given retained owner turns and remote Pi task updates
    When the Personal Agent is ready
    Then its header shows no Ready caption or status dot
    And messages have concise descriptive task names below their text
    And task names open the exact task thread and preserve explicit reply selection
    And task names use one small icon and gray text without a border, fill, shadow, or capsule
    And each single-task reference and its Reply button share a vertical center
    And single-task and multiple-task messages use the same two-column task row
    And each task row has exactly one Reply button and one task label
    And task labels retain their plain text treatment when hovered, pressed, or shown in Liquid Glass
    And a one-character task name retains a 44-pixel pointer target
    And task labels retain readable text and keyboard focus in high-contrast modes
    And long task names wrap without horizontal conversation overflow
    And no Sources, Conversation details, or Earlier messages disclosures appear
    And scrolling up loads retained messages without a history button
    When the agent processes a request
    Then the header shows Thinking with an accessible status
    And uncertain delivery and connection failures remain visible

  Scenario: An interrupted composition check cannot report success
    Given a private Electron fixture has a transient profile cleanup conflict
    When the composition runner collects its child result
    Then cleanup retries within a fixed bound
    And a remaining runner error exits unsuccessfully with its original diagnostic

  Scenario: Durable reply task labels use the complete retained source identity
    Given two retained messages share an ID and have different source keys and revisions
    When a durable reply references the second source
    Then its task label uses the second source name
    And an ambiguous complete source reference remains unavailable

  Scenario: Keyboard history loading adds an earlier batch
    Given the conversation has deferred history and keyboard focus
    When the user presses Home
    Then another batch mounts without replacing existing nodes
    And the draft and viewport anchor remain unchanged

  Scenario: The current avatar engine renders Onee locally
    Given the Shell has the saved Onee definition
    When the Shell builds the avatar with the current Avatar Lab packages
    Then the static and live neutral poses have matching outlines and colors
    And the engine preserves the saved eye shapes, expressions, and reaction timing
    And no schema compiler or dynamic code execution is required in the renderer

  Scenario: Onee animates the complete Personal Agent interaction
    Given the local Onee definition and animation engine are available
    When input starts, voice records, transcription runs, and a reply streams
    Then Onee shows preparing, listening, thinking, working, and replying animations from actual states
    And a completed response gets one finite reaction before idle resumes
    And errors and unavailable transport have distinct animations
    And refused input cannot celebrate an earlier answer
    And completion follows observed work for the same service turn
    And new task reports get one reaction without replaying retained reports
    And the thinking phase uses its own thinking animation before public output arrives
    And a streaming reply uses the replying animation and Replying caption together
    And a running child uses the working animation and Working caption together
    And repeated status frames do not restart an unchanged animation
    And input never waits for an animation to finish
    And the composer does not duplicate the animated avatar
    And reduced motion shows the matching static pose with readable status
    And hidden documents pause playback and released pages stop all animation work
    And the engine loads locally under the unchanged content security policy

  Scenario: Agent identity floats above the conversation
    Given the resident Agent has a Onee avatar and an identity capsule
    When the conversation scrolls in any supported theme or panel size
    Then the capsule overlaps only the lower fifth of the avatar
    And the avatar paints above the capsule while its name stays below the overlap
    And the visible avatar starts near the top of the conversation scroll track
    And the avatar frame removes unused SVG padding without shrinking or clipping animation
    And the header and avatar have transparent backgrounds
    And the name capsule has a visible fill and outline in the active theme
    And scrolling messages remain visible and fade beside the capsule
    And the header allows scrolling through the overlay
    And the first message starts below the measured header
    And a selected session adds an icon-only return control inside the existing header
    And session navigation adds no header height or repeated title
    And the name and visible status group stay centered in the capsule
    And the capsule has no arrow, editing action, or keyboard stop
    And the composer retains keyboard and pointer access

  Scenario: The capsule acknowledges a status change once
    Given the Agent name and status share one capsule
    When the service status changes
    Then the status appears below the name with one short text-position animation
    And the name, capsule fill, and outline keep full opacity without scaling
    And an unchanged status does not restart that animation
    And hidden documents, reduced motion, and released pages stop capsule animation

  Scenario: Repeated snapshots do not flash the Agent identity
    Given an idle Agent shows a connection or task-source status below its name
    When repeated snapshots refresh suggestions and the same service status
    Then the visible caption never clears and returns during that refresh
    And the existing status animation does not restart
    And the name, themed fill, and outline remain fully visible in every supported theme

  # Input contract: odk.page.personal-agent uses authoritative Personal Bot snapshots.
  # Preserve identity, Onee, history, task references, semantic tokens, and all four themes.
  # One composer owns its frame. Recording owns Cancel, measured input level, and Send.
  # Release removes listeners and observers. No preview data enters the product.
  Scenario: Voice and keyboard share three main feedback states
    Given the resident Agent has voice input
    When recording, transcription, and streaming states arrive
    Then the name capsule shows Listening... during recording
    And it shows only the text Thinking... during processing and streaming
    And the composer does not repeat the status
    And no empty reply bubble appears before the first response text
    And the capsule has no arrow or edit action

  Scenario: Recording has separate cancel and send actions
    Given the Agent is recording with a retained keyboard draft
    When the user selects Cancel recording or presses Escape
    Then the recording is discarded without transcription or a new message
    And the original input mode, draft, and focus return after cancellation acknowledgement
    When the user selects Send voice request
    Then the recording is submitted once
    And input switching remains unavailable until recording ends

  Scenario: Keyboard drafts remain usable while the Agent thinks
    Given the keyboard composer is empty
    Then Send is disabled
    And the placeholder and typed text share the 24-pixel input typography
    And the first input line stays vertically centered with the microphone and Send
    And the first typed character does not change the single-line input height
    When the user writes a multiline draft
    Then the field expands upwards to four lines and then scrolls
    And Send keeps its fixed position and 44-pixel minimum target
    And Enter sends while Shift+Enter inserts a newline
    And selecting an IME candidate does not send
    When the request is pending
    Then Thinking... appears only below the Agent name
    And the keyboard stays editable but cannot send another request
    When the request completes
    Then the next draft remains available and Send becomes enabled

  Scenario: Unconfirmed delivery preserves drafts without replay
    Given a text request has no confirmed outcome
    When the connection drops and returns with an unrelated idle snapshot
    Then the draft stays editable and duplicate submission stays blocked
    And Check status reads the current status without sending the request again
    When the matching request has a confirmed terminal result
    Then the next draft can be sent

  Scenario: Malformed text receipts cannot permit replay
    Given a sent text request receives a receipt without a boolean acceptance
    When the client reports the delivery result
    Then the result remains unknown rather than refused
    And the composer retains its draft and duplicate submission guard

  Scenario: Overview joins any facts with and
    Given two unrelated live sources each declare one measurement
    When Overview builds the glance
    Then one sentence states both values joined by and
    And the sentence ends with one period

  Scenario: Wording does not depend on a source identity
    Given a source with a field name that no built-in source declares
    When Overview builds the glance
    Then the field label and the value form one complete clause
    And no source-specific wording rule is needed

  Scenario: Syntactic roles come from field meaning
    Given one source declares a count and another declares a measurement
    When Overview builds the glance
    Then the count reads as an owner-facing count clause
    And the measurement reads as a field-and-value clause

  Scenario: Three tone tiers stay visible
    Given Overview selects a measurement and a state word
    When the narrative renders
    Then the connector uses the subdued tier
    And the fact text uses the primary tier
    And the value and the state word use shared Widget and App accent tokens

  Scenario: The model still cannot write Overview wording
    Given the selection model returns only finite selectors
    When the host assembles the sentence
    Then every displayed value binds to a current local source template
    And no model-supplied text appears


  Scenario: Overview icons keep their inline reading size
    Given Overview shows facts from several services
    When the narrative renders in every theme and viewport
    Then each leading icon measures one narrative em
    And no later rule shrinks the icon or resets its optical alignment


  Scenario: A multi-value reading keeps one compact clause
    Given a source declares temperature, condition and place
    When Overview builds the glance
    Then the place names the clause and the other values follow with and
    And no field label repeats for each value

  Scenario: Onee matches the Pixel theme without losing its live animation
    Given the resident Agent shows the local Onee avatar
    When the Shell renders in Instrument, Pixel, Border Beam, and Liquid Glass
    Then only Pixel paints Onee as flat color blocks on a square grid
    And the other three themes keep the original smooth vector artwork
    And every theme retains the live Onee geometry, phases, and reduced-motion poses
    And the compact Pixel avatar keeps a comparable pixel grid
    And the static fallback receives the same Pixel treatment
    And the treatment adds no script, network request, or CSP exception

  Scenario: Onee sits close to the State Bar
    Given the resident Agent occupies its own pane
    When the Shell renders in a supported theme at reference and compact sizes
    Then the visible Onee artwork starts no more than 12 pixels below the State Bar
    And the avatar, name capsule, and conversation keep their shared top alignment
    And messages remain below the capsule and the composer stays reachable

  Scenario: Home loads earlier history without a second browser scroll
    Given the focused conversation has deferred history and an unsent draft
    When the owner presses Home to load an earlier batch
    Then the visible message keeps its position and existing nodes remain connected
    And the draft remains unchanged

  Scenario: Restored Markdown keeps the conversation text scale
    Given a saved answer contains headings and inline code
    When Personal Agent restores the answer
    Then message prose and code use the 24px reading size
    And OpenUI reading labels retain their secondary text scale

  Scenario: An incoming answer preserves the current reading anchor
    Given the owner is reading an earlier message with an unsent draft
    When a new answer changes the conversation layout
    Then the visible message keeps its position
    And Latest remains available without moving focus

  Scenario: Read-only options remain an unframed semantic list
    Given an OpenUI answer contains options without an action
    When the options appear inside a suggestion
    Then their list has no separate frame
    And framed chips keep the shared concentric radius scale

  Scenario: Caption layout compensation does not load earlier history
    Given the owner is near the earlier-history boundary
    When an idle caption restores the reading anchor after a busy caption
    Then layout compensation does not count as an upward owner scroll
    And earlier history waits for the next owner navigation
  Scenario: A superseded Pi report leaves the displayed conversation
    Given the Shell already displays a Pi report and the confirmed original reply
    When the resident identifies the report as a duplicate
    Then the Shell removes the duplicate and keeps the original reply
    And a later native title update keeps the original reply in place

  Scenario: Overview separates available sources from selected facts
    Given the model can read seven services
    When it selects two services
    Then the display shows the two selected services without filling the other slots
    When the model selects one fact from each of the seven services
    Then the display shows all seven facts in the selected order
