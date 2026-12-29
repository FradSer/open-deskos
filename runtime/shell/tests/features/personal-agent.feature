Feature: Independent resident Personal Agent

  # The resident supplies bot profiles and status changes to odk.page.personal-agent.
  # Bots uses the existing panel insets, packaged icons, message text and fixed composer.
  # Check the list, forms and chat at compact and desktop sizes in each theme.
  Scenario: The owner selects a saved bot for a direct conversation
    Given the resident supports bot conversations and the owner has a Personal Agent draft
    When the owner opens Bots in the resident panel
    Then the list shows each saved bot and the state of its latest turn
    And each active saved bot has a direct link from its activity row
    When the owner opens one bot and sends a message
    Then only the selected bot receives the message with its current revision and conversation cursor
    And its conversation shows the request, the answer and the verification state
    And each assignment from the Personal Agent names that sender
    And Stop applies only to the current task and turn of that bot
    And Back restores the draft and keyboard focus without a popup

  Scenario: A long bot name fits beside its Open button
    Given a running bot has a long name on a narrow display
    When the Personal Agent shows the active bot
    Then the name and state stay above the composer
    And the Open button is visible and accepts a pointer

  Scenario: The owner creates or edits a bot
    Given a resident with no saved bots
    When the owner saves a name, an identifier, a role and a packaged avatar
    Then the resident returns the saved bot before the conversation opens
    When the owner edits the bot
    Then the update uses the stored revision and keeps the identifier
    And a refused update keeps the form available

  Scenario: A bot finishes while another conversation is open
    Given two saved bots with separate conversations and drafts
    When one bot finishes while the owner reads the other conversation
    Then the list indicates the new result without interrupting the open conversation
    And a late response cannot replace a different conversation
    And a disconnect preserves the draft and prevents sending
    And reconnection refreshes the conversation without repeating a message
    And simultaneous status changes request one more list after the current read

  Scenario: The owner returns to a long bot conversation
    Given earlier answers fill more than one screen
    When the owner opens the conversation
    Then the latest answer and verification state end above the composer
    When the owner scrolls to an earlier answer and the bot finishes another turn
    Then the update keeps the earlier answer in view

  Scenario: The owner starts a room with saved bots
    Given the resident offers rooms and at least two bots
    When the owner names a room and selects two to four different bots
    Then the room opens with its members and a discussion-only notice
    And the list separates rooms from direct conversations

  Scenario: One damaged room does not disable the bot list
    Given the resident reports an unavailable room
    When the owner opens Bots
    Then that room has an unavailable status and no message controls
    And the owner can still use the other conversations

  Scenario: A room survives a resident process restart
    Given an authenticated Shell creates a room and receives two completed replies
    When a new resident opens the same private state
    Then the Shell can reopen both replies through its ordinary IPC channel
    And the public status contains no room or private message text
    And the list, member controls and conversation fit all four themes on compact and desktop displays

  Scenario: The last preview contains the full answer
    Given a direct message or a room reply shows the full answer as a draft
    When the resident finishes the turn
    Then the display replaces the draft with the completed reply
    And the restart check accepts only completed replies from the expected authors

  Scenario: A room keeps one question and one reply per invited member
    Given a room with a draft and two saved bots
    When the owner sends a question to the room
    Then the room displays the question once and identifies each reply by its saved author
    And Stop cancels the current round even if another member has finished
    When the owner selects a member or all members
    Then the composer inserts the corresponding mention into the draft
    And a refused mention keeps the draft without sending it again
    And a direct conversation with the same identifier has a separate draft

  Scenario: A draft answer updates in the selected conversation
    Given a direct conversation or room has a running turn
    When the resident signals a new preview
    Then the conversation labels the preview as a draft
    And updates preserve the composer, earlier messages and scroll position
    And completion replaces the draft with the answer and verification state
    And a failed turn removes the preview
    And previews do not enter the public activity frame or the list

  Scenario: Room replies stay within the requested room and round
    Given a room read has a bounded member list and at most 32 replies
    When a reply has another room, an unknown member, a conflicting question or a duplicate author
    Then the Shell rejects the result
    And an unrelated receipt cannot acknowledge a send or cancellation

  Scenario: The resident cannot read a bot conversation
    Given a saved bot with unavailable history
    When the owner opens the bot
    Then the conversation reports unavailable history
    And it does not indicate an empty history or accept a new message
    When the history becomes available and all workers are busy
    Then the owner keeps the draft and sees that a task must finish first

  Scenario: Current host actions complete a ride without voice input
    Given a generated reply and current host-owned reply actions
    When the owner selects a product with a standard message button
    Then a separate reply shows the route, product, estimate, and confirmation button
    And confirmation requires another explicit button press
    And the active order offers status and a separate cancellation confirmation
    And buttons do not replace the owner's draft or open a popup
    And stale or disconnected controls cannot be submitted

  Scenario: A saved redundant reply uses its original text
    Given a saved reply says "验证场" in its heading, reading label, and reading value
    When Windows receives the reply or its retained history
    Then the assistant displays "验证场" once as ordinary text
    And the original message identity and owner text remain unchanged
    And useful structured replies retain their OpenUI presentation

  Scenario: A generated OpenUI reply can omit only its final root brace
    Given the model returns all complete reply fields without the last root closing brace
    When the host parses the reply
    Then it completes that single brace without inventing any field or value
    And the same strict UI, source reading, number, and context checks still apply
    And missing strings, nested closures, or trailing content remain invalid

  Scenario: Generated ride reminders offer one ride button
    Given the current ride reminder contains generated OpenUI and the host offers ride continuation labelled 打车
    When the conversation renders the reminder
    Then one primary button labelled 打车 follows its generated content
    And it starts the interactive ride workflow rather than only a read-only estimate
    And it sends no order confirmation and opens no popup
    And a read-only display has no ride control
    And an omitted host label uses the Shell default language

  Scenario: The identity header leaves more room for messages
    Given a conversation contains several messages in each theme at desktop and compact sizes
    When the owner reads or scrolls the conversation
    Then Onee stays close to the State Bar without clipping or covering the Agent name
    And the idle identity header uses less vertical space
    And messages beside the name capsule retain readable contrast through the gradient
    And the name capsule keeps its themed fill and outline
    And message typography and the fixed composer remain unchanged

  Scenario: Personal Agent has no popup surfaces
    Given Personal Agent is connected while Home or another App is open
    When voice, reply, error, recommendation, or configuration state changes
    Then no Personal Agent dialog, command popup, or reminder menu opens
    And the current App, keyboard focus, and navigation stay available
    And messages, recovery, and configuration controls use the resident panel

  Scenario: Configuration commands use inline controls
    Given the owner types a slash-prefixed draft
    When the draft changes
    Then no command suggestion popup opens and the draft stays editable
    When the owner submits an exact login, model, or thinking command
    Then its controls open in the conversation flow without a modal or native dropdown
    And closing the controls clears private input without sending a conversation turn

  Scenario: A retained task receives an improved generated layout
    Given a task already displays a long Text-only OpenUI reply
    When its existing message receives a reviewed layout with grouped readings
    Then the same message displays the new grouping without another message or restart
    And the task source and Reply control remain available
    And inline code identifiers do not prevent generated grouping

  # The resident owns recommendation identity, freshness, feedback, and action authority.
  # The conversation owns recommendation messages and their controls.
  # The composer retains its voice and keyboard input behavior.
  Scenario: Recommendations appear as Personal Agent messages
    Given a pending recommendation arrives while the owner types a draft
    When the Personal Agent receives the current proposal snapshot
    Then the recommendation and its controls appear in one Personal Agent message
    And the message belongs to the conversation scroll view
    And no recommendation control appears in the composer
    And no recommendation popup opens or takes focus
    And the draft, input mode, and selection remain unchanged
    And Sources and details, technical receipts, and Why are absent

  Scenario: Recommendation messages preserve conversation position
    Given the owner reads earlier conversation messages above the latest message
    When a new recommendation arrives or its status changes
    Then the current conversation position and focus remain unchanged
    And Jump to latest remains available
    When the owner returns to the latest messages
    Then the recommendation is visible and the capsule names any outcome that needs the owner's attention

  Scenario: Recommendation messages retain identity and outcomes
    Given a recommendation is visible in the conversation
    When its presentation receipt, feedback, or execution state changes
    Then the same message retains its position among the conversation messages
    And its feedback, execution state, and result stay inside that message
    And an unknown execution outcome cannot be repeated

  Scenario: Latest navigation floats above the input overlay
    Given a recommendation message shows actions near the end of the conversation
    When the owner scrolls earlier messages
    Then Jump to latest floats above the input overlay without changing conversation bounds
    And it receives input above message content
    And long recommendations and their controls remain reachable by scrolling
    When the owner activates Jump to latest
    Then the conversation shows its latest message and the navigation button disappears

  Scenario: Agent surfaces are geometrically concentric
    Given a recommendation message renders inside the conversation
    When the owner inspects the message bubble, its nested card, and the inset panel
    Then each inner radius equals its container radius minus the padding between them
    And a chip inside the card matches the inset radius
    And a read-only option list uses the inset radius without adding a control
    And an action button shares the card radius with the card it sits beside
    And host reply buttons subtract the bubble inset from its outer radius
    And their leading and bottom insets match the bubble padding
    And each surface in the nested group uses the concentric scale
    And the Pixel theme collapses every level of that scale to zero

  Scenario: Every nested surface is concentric and shares one spacing rhythm
    Given a recommendation message shows a preview card, chips and controls
    When the owner inspects the bubble, card, chips and nearby buttons across themes and compact sizes
    Then the card has 12 pixels of padding on all four sides
    And sibling surfaces at the same nesting level share one radius
    And chips and inset panels share the inset radius
    And block gaps, inline gaps and chip gaps come from one named spacing scale
    And groups use a 12-pixel gap and readings within a group use 6 pixels
    And the advice, card summary and chips share one line-height ratio
    And no surface overflows the bubble or clips its text

  Scenario: A session update keeps its Reply next to an unrelated recommendation
    Given a status frame supplies a recommendation and an unrelated Pi session update
    When the Shell renders both messages at compact and desktop widths in every theme
    Then both assistant bubbles fill the conversation lane inside the scrollbar gutter
    And the prose starts 18 pixels from the leading edge of each bubble
    And only the session update has a session Reply
    And the Reply control shares the card radius
    And the final available Reply has the same 12-pixel trailing and bottom insets
    And the session footer spacing uses the named block gap
    And the session source keeps its full touch target
    And the Pixel theme collapses the whole scale to zero

  Scenario: Card text keeps a readable hierarchy and intact pairs
    Given a recommendation message shows advice, a preview summary and attribute chips
    When the owner reads the card across themes and compact widths
    Then the advice leads by weight and the preview summary stays a supporting label
    And a chip keeps its label and value on one line when both fit
    And long labels and values wrap within the card
    And the card uses the same type scale as the conversation

  Scenario: The Shell displays one surface for a recommendation
    Given a recommendation message renders a composed OpenUI tree
    When the owner reads the bubble
    Then each visible component appears once on the same card
    And the view keeps each reading label and value
    And the host checks the numbers in headings against the evidence

  Scenario: A reading label can also occur in its value
    Given a validated reading has a label that starts its value
    When the Shell renders the reading
    Then the owner sees both exact fields
    And the Shell still masks private fields

  Scenario: Generated advice and conversation messages render safe Markdown
    Given a recommendation advice and a remote conversation message contain strong text and a code span
    When the Shell renders the recommendation and the plain-text conversation message
    Then both render their semantic Markdown through the maintained safe view
    And the advice keeps its single reading size and visual priority
    And raw HTML stays literal and links stay inert text with readable URLs
    And plain messages with no Markdown keep their exact original text
    And the same rendering holds across Instrument, Pixel, Border Beam and Liquid Glass themes

  Scenario: A conversation message without a generated card stays visually consistent
    Given a remote conversation message shows owner text with a session source footer
    When the Shell renders it beside a recommendation that has a generated card
    Then the plain message keeps its text-and-footer surface without a fabricated card
    And its bubble padding, reading size and footer match the recommendation bubble
    And its text renders through the same safe Markdown as generated advice
    And the two messages share one spacing rhythm in the conversation

  Scenario: The generated card owns one spacing rhythm and no orphan divider
    Given a recommendation card composes a badge, a divider, a heading, prose and a stack
    When the Shell renders the card across themes and compact widths
    Then divider spacing comes only from the card's named block gap
    And a divider carries no extra margin that doubles the surrounding space
    And a trailing divider inside a stack draws no orphan line near the card edge
    And every gap between adjacent primitives follows the same named scale

  Scenario: A task update displays its OpenUI presentation with the same source
    Given a reviewed task update has plain text and a read-only OpenUI presentation
    When the Shell receives the update
    Then the lead and card appear once in the same conversation message
    And the task name and its bound Reply control remain below the card
    And Reply stays at the same trailing and bottom insets when the task name wraps

  Scenario: OpenUI displays readable code in a reply
    Given a completed reply contains inline and fenced Markdown code
    When the Shell renders the reply through OpenUI Text
    Then inline code and code blocks keep their exact characters and indentation
    And both use a monospace face at the conversation text size in each theme
    And inline code and code block backgrounds have rounded corners in each theme
    And the message stays inside the conversation width at 320 pixels
    And an unavailable presentation leaves the original update readable

  Scenario: Personal Agent typography follows the 24-pixel reading size
    Given a conversation shows owner messages, Markdown replies, and generated OpenUI
    When the owner reads the conversation
    Then owner text, reply text, and Markdown headings use 24 pixels
    And recommendation advice, OpenUI headings, and reading values use the same reading size
    And read-only alternatives use the same reading size in an unframed list
    And buttons, interactive selectors, and reading labels use 20 pixels
    And metadata and status badges use 18 pixels
    And the input hint shares the 24-pixel entered text typography
    And the draft text uses the same size as the sent message
    And the advice keeps visual priority through weight where the theme permits synthetic weight
    And the Pixel theme keeps its single weight hierarchy through order and colour instead
    And no text or chip overflows the bubble or the card
    And the sizes match at compact and wide widths in all four themes

  Scenario: Message spacing follows the 24-pixel reading size
    Given the conversation contains owner messages, replies, and OpenUI
    When the owner reads it in a wide or compact pane
    Then an adjacent question and its own answer have 12 pixels of separation
    And independent messages and notifications have 24 pixels of separation
    And both bubble roles have 12 pixels of vertical padding
    And owner bubble side padding is 18 pixels in wide panes and 12 pixels in compact panes
    And an assistant bubble keeps 12 pixels around its controls with a further 6-pixel inset for the prose
    And the composer keeps a 6-pixel gap between its controls

  Scenario: A reading group has one label column and one value column
    Given an OpenUI reply has a conclusion, grouped readings, and a warning
    When the owner reads it in a wide or compact pane
    Then short labels share one leading edge and short values share a separate leading edge
    And each reading remains in the reply with its original label, value, and unit
    And a thin rule separates adjacent groups
    And the warning uses a coloured edge and readable body text

  Scenario: A long OpenUI reading uses the full text width
    Given a retained OpenUI card contains a long result with a status tone and shorter readings
    When the owner reads the card in a wide or compact pane
    Then the long result starts below its label and wraps at the card inset
    And the result uses 24-pixel regular text in the primary text colour
    And short readings and the original qualification remain visible

  Scenario: A calendar conflict offers one review action
    Given a current conflict has authorized Gmail and Calendar sources
    When the Shell displays the recommendation
    Then the primary action opens one bound Gmail message
    And the card has no source disclosure or Calendar label

  Scenario: A recommendation message omits state and metadata text
    Given a recommendation has a preview and an executable action
    When the message renders in any proposal state
    Then the bubble shows only the advice, readings, next step and action controls
    And no status label, capability note, safety notice or result caption appears in the bubble
    When execution is in progress or an outcome needs attention
    Then the capsule names the state and carries its safety assertion
    And an idle capsule shows the Agent name alone
    And the capsule keeps its accessible name and bounded one-line geometry

  Scenario: Changed readings carry an optional state tone
    Given a preview reading reports a change away from its expected state
    When the recommendation message renders that reading
    Then the reading keeps its label and value as text
    And the value may carry the warn or good state tone
    And a reading without a tone keeps the neutral value color

  Scenario: Queued recommendations do not appear before their offer
    Given a pending recommendation has not been offered by the resident
    When the Personal Agent receives its proposal snapshot
    Then the recommendation does not appear in the conversation
    When the resident offers it
    Then its message appears without taking focus
    And only its visible advice can receive a presentation acknowledgement

  Scenario: Recommendation messages offer no rating controls
    Given a current recommendation message is visible in the conversation
    When the owner inspects its controls
    Then it offers one authorized primary action and inline reminder controls
    And no Useful, Not relevant, Incorrect, Never suggest, or Done control appears
    And a read-only recommendation has no executable primary action
    And its available reminder controls remain directly visible
    And a completed recommendation offers no control
    And no feedback label or learning status text appears in the message

  Scenario: Conversational feedback still refines recommendation memory
    Given the owner states an opinion about a displayed recommendation in a normal turn
    When the resident records that response from the conversation
    Then the resident saves the feedback without waiting for Pi inference
    And a tool-free Pi job refines only related recommendation preference memory
    And future recommendations consume the saved preference memory
    And saved personal facts and action authority remain unchanged
    And no rating control is required to produce that feedback

  Scenario: Technical historical advice stays private
    Given an earlier suggestion contains a technical hash
    When its unavailable placeholder enters the conversation viewport
    Then no Sources or Details disclosure appears
    And the hidden original advice remains unacknowledged

  Scenario: Remote microphone asks the view before controlling recording
    Given the CM5 Personal Agent service is connected and no interaction has been activated
    When the Remote sends mic
    Then the service delivers one argument-free MIC intent to the native desk
    And one recording toggle is sent to the resident Personal Agent service
    And no prompt is sent to the Pi Sessions monitor

  Scenario Outline: MIC controls recording without a popup
    Given the latest Personal Agent state is <state>
    When MIC is pressed
    Then <action>
    And the current App and keyboard focus remain available
    And no modal or floating voice surface opens

    Examples:
      | state        | action                              |
      | starting     | no recording toggle is sent         |
      | sending      | no recording toggle is sent         |
      | transcribing | no recording toggle is sent         |
      | thinking     | no recording toggle is sent         |
      | recording    | one recording submit toggle is sent |
      | idle         | one new recording toggle is sent    |
      | error        | one new recording toggle is sent    |

  Scenario: Old background outcomes are not an activated interaction
    Given no voice interaction has been activated
    And an idle or error snapshot contains an earlier result
    When MIC is pressed
    Then one recording toggle is sent instead of reopening the earlier result

  Scenario: Rapid MIC intents do not queue recording toggles
    Given a recording toggle IPC invocation has not settled
    When consecutive MIC intents arrive before or after optimistic status feedback
    Then only the first recording toggle is invoked
    And no later recording starts when that invocation settles
    When the invocation rejects
    Then a truthful recovery error is shown without an unhandled rejection
    And another explicit MIC can retry

  Scenario: Background updates retain the reader position
    Given a reader scrolls up in an active conversation
    When newer thinking, completed, or failed snapshots arrive
    Then the conversation retains its reader position without taking focus
    And Jump to latest remains available in its own row

  Scenario: Missing service is truthful and never replays a microphone click
    Given the Personal Agent service is unavailable
    When the Remote sends mic
    Then voice status is unavailable
    And reconnecting does not replay the toggle

  Scenario: Provider withdrawal removes existing suggestions
    Given a current suggestion is visible in an existing Shell frame
    When the Personal Bot provider is disabled
    Then the frame receives unavailable status without waiting for another frame load
    And the suggestion content, controls, and visibility acknowledgements are removed
    When a replacement publishes status without suggestions
    Then the previous provider's suggestions remain absent
    When the replacement publishes a current readable suggestion
    Then that suggestion can become visible and acknowledge its own identifier
    And a late failure from the withdrawn provider does not change the replacement's feedback

  Scenario: Read capability withdrawal removes existing suggestions
    Given a current suggestion is visible
    When the provider withdraws the suggestion read capability without a proposals array
    Then the old suggestion content and controls are removed
    And no old visibility acknowledgement is sent

  Scenario: Atomic provider replacement revokes the previous suggestion view
    Given a current suggestion is visible in an existing Shell frame
    When Personal Bot is replaced without an intermediate disabled state
    And the replacement publishes legacy status without a proposals array
    Then the previous provider's view is revoked before the frame receives the replacement snapshot
    And ordinary frame readiness does not revoke the current provider
    And replacing only Remote Link does not revoke Personal Bot

  Scenario: Voice status is bounded and validated
    Given the Personal Agent service connection is active
    When malformed or oversized status records arrive
    Then they are not displayed as valid agent state

  Scenario: Starting and stopping Personal Agent acknowledge immediately
    Given the resident Personal Agent service is connected and idle
    When MIC starts or stops a voice request
    Then the shell shows starting or sending feedback before the next service status arrives
    And the feedback distinguishes listening, transcription, Pi execution, completion, and failure with persistent text

  Scenario: The Personal Agent composer opens on voice
    Given the resident Personal Agent service is connected and the composer is idle
    When the Personal Agent page opens on a host that records voice
    Then the message field is one voice button without a text field in view
    And its accessible name states that a tap starts a voice request
    When the owner taps the voice button
    Then one recording toggle is sent to the resident Personal Agent service
    When the composer is idle again and the owner taps the voice button once more
    Then the text field and the Send control replace the voice button
    And the text field takes keyboard focus
    When the owner taps the microphone beside the text field
    Then the voice button returns and the next recording toggle is sent
    And the keyboard control beside the voice button opens the same text field
    And a reply reference opens the text field

  Scenario: A host without voice input opens the composer on the keyboard
    Given a Shell Host declares that it captures no audio
    When the Personal Agent page opens
    Then the text field and the Send control are in view and the voice button is not
    And the microphone control is disabled
    And it states that microphone input is unavailable on this host

  Scenario: Recording and execution feedback use the resident panel
    Given the Personal Agent service publishes recording or thinking state
    When the Shell receives the status
    Then the existing name capsule displays the current stage
    And the composer displays the recording meter, Send, and Cancel controls when applicable
    And level updates change only the measured meter
    And errors display recovery in the existing panel
    And no dialog, backdrop, focus trap, or navigation blocker appears
    And Remote Back and keyboard Escape retain normal App navigation

  Scenario: Voice input and replies use the conversation type scale
    Given the Shell runs in each theme at native and compact sizes
    When recognized input and assistant text arrive
    Then the conversation uses its 24 pixel body size
    And supporting text uses the existing smaller type roles
    And long results scroll without horizontal overflow

  Scenario: Recognized input precedes the real streaming response
    Given the current request has completed transcription
    When thinking status supplies recognized input and accumulating assistant text
    Then literal recognized input precedes the actual public response in the conversation
    And no internal thinking, tool arguments, or tool results appear
    When the request completes
    Then the completed reply remains in the conversation
    When streaming fails
    Then recovery remains inline without an invented success

  Scenario: Streaming respects the reader and the current App
    Given the owner reads an earlier conversation message or uses another App
    When a partial, final, or error update arrives
    Then the reader position and current App remain unchanged
    And no popup opens or takes focus
    And repeated unchanged snapshots retain the current reply view

  Scenario: Final replies render safe readable Markdown
    Given a voice interaction is active
    When a final reply contains headings, strong and emphasized text, lists, quotes, code, and tables
    Then the reply renders their semantic Markdown structure using a maintained Markdown library
    And plain replies retain their original text
    And Markdown character references and escaped punctuation display their decoded literal text
    And links display readable inert labels and URLs and images display only their alt text
    And raw HTML and unsafe links never execute, navigate, or load network assets
    And repeated identical replies retain their view and scroll position
    And Instrument, Pixel, and Border Beam retain meaningful emphasis without synthesizing Pixel weights or styles
    And long English, CJK, code, and tables remain readable and bounded at native and compact sizes

  Scenario: Quoted opening text aligns with the message body
    Given a plain reply or an OpenUI lead starts with a Markdown quote
    When the Personal Agent displays the message
    Then the opening text uses the body inset, color, and font size
    And the opening text keeps its semantic quote without a leading rule
    And a later quote keeps its normal treatment
    And a greater-than sign inside code remains visible

  Scenario: An OpenUI heading aligns with the reply text
    Given an OpenUI reply has a heading and a warning
    When the Personal Agent displays the reply
    Then the heading shares the body inset without a leading rule
    And the warning keeps its visual indicator

  Scenario: A saved-memory confirmation keeps its list close to the introduction
    Given the Personal Agent conversation shows a Markdown confirmation with an introduction and a list
    Then the space above the list and between its items fits within the theme's paragraph spacing

  Scenario: Reply to a specific Pi session from its incoming update
    Given an incoming update contains retained references for two Pi sessions
    When the owner selects Reply for one session
    Then the composer identifies that session and the original update
    And the owner can cancel the reference without losing the draft
    When the owner submits the reply
    Then only the message ID and exact source key and revision accompany the text
    And the view supplies no target, project, or session authority
    And a failed or disconnected submission retains the draft and reference
    And accepted replies and later completed updates remain in the same durable session thread
    And another session requires an explicit selection
    And ordinary messages do not inherit a prior reply reference

  Scenario: Session replies remain readable and keyboard accessible
    Given a session identifier is long and the conversation contains many updates
    When the owner uses a compact window or changes the theme
    Then each incoming update shows a session identifier with its complete value available
    And Reply and Cancel reply have keyboard access and touch targets of at least 44 pixels
    And the selected thread uses the existing conversation scroll region behind the fixed composer
    And returning to the conversation retains the original updates

  Scenario: A wrapped task name stays aligned with Reply
    Given a 320 pixel window shows a long task name and Reply
    When the task name wraps to several lines
    Then Reply stays vertically centered beside the task name
    And both controls remain inside the message with their keyboard focus and touch targets

  Scenario: A previous host cannot silently drop a session reference
    Given the host bridge accepts only ordinary text or the service does not advertise reply input
    When an incoming Pi update is displayed
    Then a session reply cannot be dispatched as an ordinary owner message
    And ordinary text remains available without a reply reference

  Scenario: A canonical thread projection replaces the reported thread in place
    Given an existing update has a selected reported Pi session thread
    When the same message and source revision receive a canonical thread projection
    Then the existing message remains one article with its original reply reference
    And its session action and selected thread use the canonical thread
    And a durable reply in that thread remains visible without a Shell restart

  Scenario: Synchronized updates use their session title
    Given the conversation has retained updates for two independent session threads
    When the next snapshot updates the title and adds a result for one thread
    Then all retained updates for that thread show the same title
    And synchronized updates show no excerpts of earlier updates
    And selecting the title opens only the matching session
    When the host supplies an answer to a specific owner reply
    Then the answer quotes that owner message above its bubble
    And activating the excerpt focuses that owner message
    And long excerpts fit the existing message width

  Scenario: A reviewed layout arrives after the original update
    Given the conversation shows a synchronized update as prose
    When a later snapshot adds the validated OpenUI presentation to the same message
    Then the same message displays the structured layout once
    And its session title and Reply button remain available
    And the update shows no excerpt of an earlier update

  Scenario: Button focus follows the control and the active thread
    Given the conversation shows a task reference and Reply
    When the owner focuses a button with the keyboard
    Then the focus line sits inside the button edge and follows its radius
    And the task reference and Reply share the same corner radius
    And the task reference keeps equal inline padding on both sides at compact widths
    And the button keeps its size and text position
    When the owner opens the task with the keyboard
    Then the Back button in the thread header receives focus

  Scenario: Leaving a session thread restores existing coverage notices
    Given the current remote snapshot has a stale or omitted update notice
    When the owner opens a session thread and returns to the conversation or cancels a reply
    Then the existing notice is visible without another status frame
    And a complete snapshot remains free of coverage notices

  Scenario: Personal Agent readiness does not require optional Jev authentication
    Given the configured ordinary judgment service is ready
    And Jev authentication is unavailable
    When the resident status reaches the Shell
    Then Personal Agent is ready without claiming Jev authentication passed
    And malformed judgment status cannot become ready
    And an older Host without judgment status keeps its existing status contract


  Scenario: Suggestions distinguish visible content from delivery
    Given the nonmodal suggestion panel contains several offered pending suggestions
    When one suggestion enters the visible scroll viewport
    Then only that visible suggestion is acknowledged
    And hidden, unopened, unoffered, and snoozed suggestions are not acknowledged
    And unconfirmed visibility can retry with a bounded rate
    And a restored connection or recovered resident failure permits another visibility acknowledgement
    And local focus and Shell navigation remain available

  Scenario: An earlier actionless suggestion offers no rating control
    Given an earlier actionless suggestion contains concise advice and stored next-step text
    When its message renders
    Then the main content states that no executable action is available
    And the resident retains the earlier next-step text
    And no reason or Why now explanation appears
    And no Done, Useful, Not relevant, or Incorrect control appears
    And Later retains a 44-pixel touch target across themes and compact sizes

  Scenario: Android reads suggestions without acquiring response authority
    Given the desk publishes suggestions through the authenticated Personal Agent link
    When the Android host projects the status
    Then advice, the next step, source evidence, and suggestion state remain readable
    And the desk projection preserves bounded next-step text and excludes the retired reason
    And the capsule names the read-only preview instead of adding a label to the message
    And the frame explicitly declares read-only suggestion capabilities
    And the view shows no response, execution, or ride quote control
    And no suggestion acknowledgement or response crosses the read-only link


  Scenario: Maximum-length advice remains eligible for a visible receipt
    Given a 1000-character suggestion exceeds twice the compact scroll viewport height
    When its body fills at least half of the visible scroll viewport
    Then the offered pending suggestion can receive a visibility acknowledgement
    And showing only its heading does not acknowledge the suggestion
    And hidden and read-only surfaces still send no acknowledgement

  Scenario: Native Pi configuration belongs to the trusted Shell frame
    Given the Personal Agent service provides native Pi configuration
    When the current native Shell window requests configuration
    Then the request uses the bounded Personal Agent configuration channel
    And a foreign frame cannot request configuration
    And Pi keeps ownership of model settings and authentication

  Scenario: Sign-in links belong to the current configuration response
    Given native Pi returns a sign-in link to the requesting native Shell window
    When the owner selects that link
    Then only that frame can open the current credential-free HTTPS link
    And another URL or a foreign frame cannot open it
    And a newer configuration request invalidates the previous link
    And a late superseded response cannot restore the previous link

  Scenario: View readiness keeps its existing frame boundary
    Given the Shell has a supported Personal Agent connection
    When its active client reports view readiness
    Then only the validated main-frame request reaches the resident
    And a foreign frame cannot report readiness
    And an older client without readiness support refuses the request

  Scenario: Recording cancellation waits for its cleanup acknowledgement
    Given the Personal Agent is recording for the current Shell
    When the native Shell window cancels the recording
    Then one cancellation request reaches the resident
    And a foreign frame cannot cancel it
    And duplicate input stays blocked until the resident reports cleanup completion
    And an older recording snapshot cannot clear the cancellation state

  Scenario: Input delivery and recovery notices keep their own row
    Given the Personal Agent composer has a visible delivery or recovery notice
    When its combined Pi and input controls render
    Then the existing notice occupies its own row above those controls
    And the notice cannot shrink the composer, recording meter, Cancel, or fixed Send control
    And native Pi login, model, and thinking controls remain reachable when the service permits them
    And the notice retains its existing message and recovery action

  Scenario: Reopening native Pi configuration has fresh request ownership
    Given a native Pi configuration list request is still pending
    When the owner closes the form and opens another configuration mode
    Then the new mode starts its own list request
    And the old response cannot replace or block the new mode
    And a closed or released form cannot retain a secret input value

  Scenario: Authentication navigation cannot update another configuration mode
    Given the owner opens a native Pi sign-in link
    When the owner closes the form, changes its mode, or releases the page
    And the navigation request later fails or reports that it did not open
    Then the old sign-in URL cannot enter the current form status
    And the current configuration state remains unchanged
  Scenario: Recommendation cards emphasize the next action
    Given a suggestion contains concise advice and an authorized plugin action
    And its source evidence contains complete SHA256 values
    When the recommendation appears in the conversation
    Then advice has visual priority over metadata
    And the concrete execution button precedes the Later control
    And a current executable card does not repeat its button label as a separate next step
    And read-only and historical cards retain readable next-step context
    And execution and exact confirmation retain the primary action style
    And confirmation receives focus and Cancel returns focus to the execution button
    And secondary actions remain quieter without losing their touch targets
    And no Why now explanation appears
    And source values remain private in resident state

  Scenario: Technical recommendation content remains in resident state
    Given an earlier stored suggestion contains a SHA256 value in its advice
    When the Personal Agent renders recommendations
    Then it requests an updated suggestion without exposing the hash
    And no source inspection control appears
    And the resident retains the original private record

  Scenario: Native acceptance requires actual visible recommendation text
    Given a recommendation is below the conversation viewport
    When another recommendation becomes visible
    Then only the visible recommendation receives a presentation acknowledgement
    And a technical placeholder cannot acknowledge its original private text

  Scenario: A long recommendation supports keyboard navigation
    Given the focused recommendation has a scrollable text region
    When the owner presses End without a modifier key
    Then the region scrolls to the complete recommendation end
    When the owner presses Home without a modifier key
    Then the region scrolls to its start
    And text input and modified key shortcuts retain their normal behavior

  Scenario: The next step starts an authorized plugin operation
    Given a pending suggestion has an owner-authorized action and exact confirmation
    When the owner selects its concrete next-step button
    Then the card requests a separate exact confirmation without executing yet
    When the owner confirms twice before the host replies
    Then only one proposal acceptance reaches the plugin
    And completion appears only after the host reports completion
    And executing and uncertain outcomes offer no repeat execution

  Scenario: Earlier suggestions cannot imply executable authority
    Given an earlier suggestion has text for a next step but no authorized action
    When the card opens
    Then it states that no executable action is available
    And the earlier text remains private in resident state
    And Done is available only as historical feedback

  Scenario: An incomplete action remains non-executable
    Given an earlier suggestion has an action but no exact confirmation
    When the card opens
    Then no executable next-step control appears
    And the resident retains the earlier action details

  Scenario: Execution receipts remain private
    Given an accepted operation has a structured execution receipt
    When the recommendation appears in the conversation
    Then the capsule names that authoritative state without a status label in the bubble
    And no technical receipt, source disclosure, or execution parameter appears
    And receipt presence does not assert completion

  Scenario: An uncertain action stays reserved across card redraw and reconnect
    Given a confirmed action has no authoritative execution outcome
    When another suggestion changes and the panel redraws
    Then the first suggestion cannot execute again
    And its uncertain-action warning remains visible
    When the service reconnects with the same pending suggestion
    Then the execution reservation and warning remain
    And no automatic response replay occurs

  Scenario: Technical tool results stay outside the recommendation message
    Given an earlier plugin returns a technical result or a bounded JSON receipt
    When the Personal Agent renders the recommendation
    Then the message shows its recorded operation status
    And the original result stays in resident state
    And natural-language results remain readable
    And the result never replaces the authoritative proposal state

  Scenario: Stable action confirmation survives unrelated status updates
    Given the owner opens the exact confirmation for a pending action
    When its visibility receipt or another suggestion changes the panel
    Then the same authorized confirmation remains available
    And repeated activation sends at most one acceptance

  Scenario: A superseded confirmation cannot authorize an old action
    Given the owner opens an exact action confirmation
    When its action or confirmation changes, its proposal ends, or response capability is withdrawn
    Then the earlier confirmation cannot send an acceptance
    And a detached control cannot regain execution authority

  Scenario: Live ride acceptance uses the installed canonical Agent channel
    Given the live acceptance entry receives isolated fixture arguments
    When the entry loads its channel before native startup
    Then it loads the installed Personal Agent client
    And it does not start a window or connect to a service

  Scenario: A real ride recommendation opens a fresh interactive quote
    Given the resident publishes a recommendation from actual Memory and reviewed DiDi results
    When the owner selects actual returned places in the inline route chooser
    And the owner activates Get current quote
    Then the actual owner text channel reaches the Agent's ride workflow
    And a new MCP estimate appears in the rendered response and controller readback
    And a preview price does not become order confirmation
    And no order or cancellation is sent

  Scenario: A scheduled ride reminder shows one read-only next step
    Given a scheduled ride reminder has a generated OpenUI card
    When the Personal Agent conversation displays the reminder
    Then it shows one read-only next step
    And it does not display the background preview as a current quote

  Scenario: The owner can check a current estimate from an offered ride reminder
    Given the resident can resolve the route of an offered ride reminder
    And the original preview and reminder window have expired
    When the owner selects Check current estimate in the Personal Agent conversation
    Then the Shell requests a new read-only estimate using the reminder ID
    And the estimate appears inside that reminder as aligned readings
    And the reminder does not offer order confirmation
    And a later estimate replaces the earlier readings
    And expiry removes the prices and leaves the query available
    And an expired background preview does not add a status to the identity capsule

  Scenario: The generated next step labels the bound estimate control
    Given the resident validates a short read-only next step
    When the conversation renders the reminder
    Then the owner sees the generated label once
    And activating it sends only the resident-bound estimate request

  Scenario: A real ride recommendation records usefulness feedback before its next step
    Given the owner can read a naturally generated ride recommendation
    When the owner states in a normal turn that the recommendation is useful
    Then the authenticated channel records useful feedback for that same recommendation
    And the recommendation stays pending for its read-only next step
    And the persisted checkpoint retains the feedback after a fresh quote
    And feedback cannot create an order or authorize another operation

  Scenario: Inline recommendations use the canonical Personal Agent channel
    Given the Shell exposes the canonical Personal Agent bridge
    When the inline recommendation controller mounts without an explicit bridge
    Then readiness and proposal requests use that canonical bridge
    And a retired Personal Bot bridge cannot replace it
    And releasing the controller withdraws its readiness

  Scenario: Live ride acceptance uses the current inline route and quote controls
    Given the actual inline controller renders a pending ride preview
    And the preview has one actual pickup and one actual destination
    When the live acceptance entry checks the route and activates its visible quote action
    Then it reads the actual route summary and exact returned place handles
    And it sends one ordinary owner quote request without an obsolete details control
    And duplicate clicks, wrong routes, and missing or disabled actions cannot send another request
    And Useful feedback and independent MCP receipt checks remain separate gates

  Scenario: OpenUI readings keep long text readable in a compact conversation
    Given Reading and Metric contain long English and Chinese labels and values
    When the conversation is 320 or 480 pixels wide
    Then each complete value wraps inside the conversation
    And a short Chinese label stays on one line
    And an English label keeps its longest word together
    And a continuous long value does not widen its parent

  Scenario: Generated OpenUI text uses left alignment
    Given a reply or recommendation contains headings, paragraphs, readings, metrics, badges, options and a Markdown table
    When the content renders at compact and desktop widths in each theme
    Then generated text and table cells align to the left
    And reading values have no automatic leading margin
    And wrapped lines start at the same left edge

  Scenario: Recommendation controls remain inline
    Given a recommendation has one host-approved business action
    When the conversation displays its OpenUI content
    Then the message shows exactly one primary business action
    And available reminder controls appear as secondary buttons beside it
    And no More menu, menu trigger, or native dropdown appears
    And rendering the controls sends no command

  Scenario: Completed recommendations keep their result without rating controls
    Given a completed recommendation is in the conversation
    When its message renders
    Then the recorded result stays visible
    And execution, confirmation, postponement, rating, and category controls are absent
    And the draft and the completed result remain unchanged

  Scenario: OpenUI primitives render through the shared native controls
    Given a parsed OpenUI document contains text, chips, badges and buttons
    When the view mounts it in a recommendation message
    Then every node maps to an existing shared primitive and no domain-specific card appears
    And the active theme defines the radius and the shared type scale
    And no React runtime, inline style, inline script or remote asset is required

  # --- OpenUI full component tree (view contract) ----------------------
  Scenario: The full OpenUI component tree reaches the view
    Given a parsed candidate carries a ui tree with nested generic primitives
    When the host publishes the candidate to the Shell
    Then the view receives every component node in that ui tree
    And no node is projected into a flat preview item list
    And nested children render in the order the model emitted them

  Scenario: An unknown OpenUI primitive is rendered and never dropped
    Given a ui tree holds one type the view does not register
    When the view mounts the tree in a recommendation message
    Then the unknown type appears as a plain text node
    And its siblings and children still render
    And the tree never loses the unknown node silently

  Scenario: OpenUI rendering uses only shared native primitives
    Given a composable OpenUI tree holds text, badges, metrics and option selectors
    When the view maps each type to a shared native control
    Then the view treats each text value as plain text
    And no React runtime, inline style, inline script or remote asset is required
    And the primitives use the active theme and shared type scale

  Scenario: Host authority survives the OpenUI view
    Given OpenUI owns the component vocabulary and the rendered structure
    When a candidate with an approved action reaches the view
    Then only the host binds the approved action label and tool
    And evidence provenance, freshness and lifecycle receipts stay with the host
    And the host validates the candidate before publication
    And the identity capsule keeps all authoritative state

  Scenario: A conversation Intent offers a Weather Widget suggestion
    Given the Weather Widget and Open DeskOS Data share a live temperature reading
    And no Intent or suggestion exists in the test profile
    When the owner saves a temperature condition through the conversation composer
    Then the resident stores the Intent with only the Weather temperature field
    And one read-only suggestion appears in the conversation when the condition is true
    And the suggestion advice matches the model reply's text size in the same conversation
    And the resident retains the exact Widget reading, selected field, value, and time
    And the card omits evidence disclosures and raw source identifiers

  Scenario: Order controls remain usable without generated confirmation prose
    Given a current ride quote has host-owned product buttons
    When the owner selects a product with a pointer
    Then its OpenUI confirmation appears without model generation
    When the owner confirms with the keyboard
    Then exactly one order request occurs
    And cancellation also requires its separate confirmation
    And the composer draft remains unchanged

  Scenario: A status query stays with its order receipt
    Given the resident has a cancelled ride and a more recent unrelated reply
    When the Personal Agent displays the conversation
    Then one query button appears in the matching order receipt
    And no query button appears in the unrelated reply
    When the owner presses the query button
    Then the new receipt shows the cancelled order status
    And the query button appears only in that receipt

  Scenario: A remote message uses its native session name
    Given a remote session already has a displayed message with a generated title
    When the reader observes a name from the native agent or a later rename
    Then the existing messages for that session use the native name
    And the name change does not publish another message
    And an unnamed session can still use its generated title

  Scenario: A synchronized update keeps complete prose when a card would fragment it
    Given a reviewed update contains an exact passage and an optional OpenUI card
    And the card uses a long passage as a reading or repeats a label in its value
    When the Personal Agent publishes the update or presents its saved history
    Then the complete prose appears once in the message
    And compact readings that help compare results remain available in other updates

  Scenario: A long reply fades into the message bubble
    Given the Personal Agent shows a collapsed long reply
    When the owner sees Show more
    Then the lower lines fade into the existing message surface
    And Show more has a transparent background with no blur, border, or shadow
    And activating Show more reveals the final paragraph

  Scenario: A withheld reading adds no duplicate placeholder
    Given a generated card has usable readings and a technical reading with a withheld label and value
    When the owner reads the message
    Then only the usable readings are shown
    And a card that contains only a withheld reading shows one withheld value

  Scenario: A current ride action replaces the same route's reminder button
    Given a scheduled reminder has a ride button
    And there is a current action to review or renew a quote for its route
    When the conversation displays both messages
    Then the reminder remains in history without a ride button
    And the current action is the only next step for that route
    And a reminder for a different route keeps its button

  Scenario: The host supplies questions for a stored read-only preview
    Given a saved preview has place options and an expiration time
    When the Shell publishes the conversation to the view
    Then the host supplies labeled questions and the permitted read requests
    And the view uses shared OpenUI components and standard controls
    And the view cannot turn model text or an old preview object into an action

  Scenario: A choice must match a current question
    Given the owner has a displayed question with two or more options
    When an unknown option is submitted or the question has expired
    Then the Shell sends no answer
    And a replacement question cannot reuse a pending request

  Scenario: An open question expires before the next resident status
    Given the owner sees the current readings and two choices in an open form
    When its validity period ends without a new status
    Then the Shell removes the readings and disables submission of the old options
    And the owner can request fresh information once

  Scenario: A generated read-only suggestion shows its next step
    Given a Suggestion has an OwnerStep that matches the resident next step
    And the suggestion has no executable action or question form
    When the conversation shows a suggestion from any topic
    Then the suggestion shows the step once as text without an execution control
    And a mismatched step stays hidden
    And short reading labels stay intact in adjacent groups

  Scenario: Each headless suggestion check removes its temporary profile
    Given the Shell opens a private profile for a test or a corpus capture
    When the check exits after success or failure
    Then the temporary profile is removed
    And only the requested captures remain in the output directory

  Scenario: Routine acceptance checks the resident's complete SAG2 notebook
    Given a Gmail or Weather routine runs in a private test directory
    When the check verifies that saving the routine did not edit the owner's notes
    Then it compares every current SAG2 note with the expected names and values
    And a missing database or an unexpected note fails the check even if a legacy file is empty
