Feature: Isolated desktop task runtime
  Scenario: Delegate a task through the selected model
    Given the operator permits one desktop operation with exact arguments
    When the coordinator uses Alma tool analysis and Pi Durable Code Mode
    Then the coordinator can call only the selected desktop operation once
    And Pi supplies the selected Code Mode declaration before the first tool call
    And Code Mode can find and inspect the selected API before it calls the service
    And no synthetic model replaces an unavailable or unselected model
    And a changed argument, an extra operation or a cancelled request cannot reach the socket
    And neither screenshots nor private input reach the coordinator

  Scenario: Validate the same desktop request at both service boundaries
    Given the coordinator accepts a list of short text constraints
    When a direct caller submits an object, nested value or oversized constraint
    Then the worker rejects the task before it records or captures a frame
    And a fixture identifier inside an object cannot authorize the task
    And only a UUID string can identify a request or fixture run

  Scenario: Check the complete visual loop without a user desktop
    Given an isolated socket service and two colored controls in a generated frame
    When the coordinator delegates the goal and the worker observes each result
    Then each public frame goes to a separate visual model call
    And the simulated driver applies the model's input to the generated frame only
    And the service checks the selected control before it reports completion
    And the report includes model usage and tool receipts without private configuration or image data
    And a failed check identifies the last phase without exposing provider diagnostics
    And the receipt confirms whether the simulated click reached the target

  Scenario: Exercise interruption and cancellation through the model
    Given the independent service has an interrupted task with a known outcome
    When the coordinator checks its status and requests recovery with the current revision
    Then the worker can continue with the next public frame
    And cancellation of a separate waiting task sends no additional frame or input

  Scenario: Keep the generation budget when the operator extends tool analysis
    Given the operator sets the tool analysis timeout to 180 seconds
    When the coordinator starts a delegation phase
    Then the phase deadline includes 120 seconds for execution and the receipt after the analysis budget

  Scenario: Invalid tool analysis settings stop the fixture before setup
    Given the tool analysis timeout exceeds the allowed maximum
    When the operator starts the anonymous desktop check
    Then the check exits before it reads private configuration or resets a display

  Scenario: Select a visual model from the operator's Pi files
    Given the operator has declared several image-capable chat models
    When the worker reads the Pi settings beside the model file
    Then it selects the saved provider and model
    And Pi applies the model thinking level before the global thinking level
    And the worker preserves the input types and thinking level map

  Scenario: Set the visual model for one worker
    Given a private worker configuration with a provider and model
    When the worker starts
    Then that pair takes precedence over the Pi defaults
    And Pi limits the chosen thinking level to the model's capabilities
    And the worker keeps the request inside the configured endpoint and token limit
    And the worker leaves output budgeting to Pi for short and long responses
    And the worker refuses redirects without repeating the request

  Scenario: Keep the selected model in each desktop request
    Given the operator selects one of several visual chat models
    When a Pi sampling parameter changes the model in the final request
    Then the worker and the coordinator stop before they send the request
    And the worker does not record a screenshot dispatch
    When the request retains the selected model
    Then the provider can receive the request with the other sampling parameters

  Scenario: Refuse to guess where to send a screenshot
    Given a local model file with no operator selection
    When exactly one compatible chat model accepts images
    Then the worker can use that model
    When no compatible model or several compatible models remain
    Then the worker refuses to send a screenshot
    And a missing, incomplete or text-only selection cannot redirect a frame to another provider
    And configuration errors exclude credentials

  Scenario: Select an action from the current screen
    Given the worker has a public goal and a screenshot
    When Pi Durable asks the model for an action
    Then the request contains the goal and permitted inputs without a fixture procedure
    And the worker leaves the sampling temperature to the provider
    And the provider receives the available tool without a forced function choice
    And each input accepts only the arguments for that action
    And the worker rejects an incomplete or mixed action without a retry

  Scenario: Observe the result of repeated input
    Given the worker has sent three clicks near the same pixel
    When the next public screenshot arrives
    Then the model can select the next action from that screenshot
    And the worker supplies dispatch summaries for the current epoch
    And frame identifiers stay in the host journal
    And the host binds the tool result to its own frame without a model-supplied identifier
    And the host rejects a model-supplied frame identifier
    And each text entry summary contains the character count without the text

  Scenario: Keep fixture checks inside the host
    Given the host admitted a task for a specific anonymous fixture run
    When the model receives the admitted goal
    Then the fixture run ID and monitor state stay on the host
    And the host still checks that run before input and completion

  Scenario: The worker uses one Pi Durable conversation for each public frame
    Given the worker has a current screenshot and a public task
    When the worker submits the screenshot to Pi Durable
    Then a new memory-only conversation offers only the computer_action tool
    And the tool can propose one action for the current frame without sending input
    And the worker closes the conversation before it returns a decision
    And no retry, second generation, previous screenshot or private operator data enters the next frame

  Scenario: The worker receives the same frame twice
    Given the worker has submitted a frame in the current execution epoch
    When another request has the same task, epoch and frame ID
    Then the worker refuses that request before another model call

  Scenario: A visual response is insufficient to authorize input
    Given a model returns an invalid, duplicate, missing or stale action
    When Pi Durable completes the frame
    Then the worker rejects the response without another provider request
    And the host still checks the execution epoch, action bounds and privacy guard before dispatch

  Scenario: Private takeover cancels a visual request
    Given the worker is waiting for a response to an admitted frame
    When the execution epoch ends
    Then the worker aborts the pending request and closes its Pi Durable session
    And a cancelled frame cannot start another model request or return an action

  Scenario: Only the current generation can submit a frame
    Given a task has one active Pi Durable request
    When a different frame arrives before that request ends
    Then the worker rejects the frame before it opens another session
    And the next observation can start after the current request finishes

  Scenario: A frame must identify its task and generation
    Given the worker receives a frame without a task identifier or frame identifier
    When it checks ownership
    Then no image can reach the provider

  Scenario: A replacement signal cannot reopen a cancelled generation
    Given the runtime ended a visual generation
    When the worker receives another frame for that epoch with a fresh signal
    Then the worker refuses the frame before it contacts the provider
    And only a newer epoch can resume the task

  Scenario: The host checks the desktop after a Pi Durable decision
    Given the visual model proposes a click as the desktop enters private mode
    When the worker checks the desktop before the click
    Then the worker releases input without a click
    When the operator resumes the task and the model reports completion
    Then the verifier can reject completion
    And the coordinator result has no screenshot, model reply or private ticket

  Scenario: Private mode starts between observation and inference
    Given an authorized public frame has reached the evidence store
    When the desktop requires private input before the model request
    Then the screen pump pauses without sending that frame to the model

  Scenario: The desktop enters private mode after the host reserves an action
    Given Pi Durable has proposed an action for a public frame
    When the driver detects private mode before it sends input
    Then the worker cancels the reservation and preserves the previous dispatch outcome
    And no model action reaches the private desktop
    And the operator can resume with the current ticket and a fresh frame

  Scenario: Load the canonical coordinator before fixture startup
    Given the coordinator uses the Personal Agent integration directory
    When the anonymous fixture entry starts without private arguments
    Then its coordinator imports resolve from that directory
    And it rejects missing configuration and output arguments
    And it creates no fixture files or worker process

  Scenario: Admit one desktop task idempotently
    Given a private runtime and a unique request ID
    When the same request is submitted twice
    Then both receipts identify the same task
    And another payload cannot reuse that request ID
    And only one task can own the desktop

  Scenario: Require independent completion evidence
    Given the model reports that its task is done
    When the independent verifier rejects the result
    Then the task requires review
    And the model statement cannot establish completion

  Scenario: Drain observations before private takeover
    Given a screenshot or decision is pending
    When the operator requests private takeover
    Then the runtime invalidates the old epoch
    And takeover waits for pending work and input release
    And late observations cannot reach the model or evidence directory
    And public status contains no private resume ticket

  Scenario: Resume private work with an exact operator ticket
    Given a task waits for private user input
    When a caller resumes without the current operator ticket
    Then the runtime rejects the request
    When the operator resumes with the exact ticket and revision
    Then a new epoch supplies a fresh observation

  Scenario: Preserve uncertain effects after restart
    Given a dispatched action has no confirmed outcome
    When the runtime restarts
    Then the task requires reconciliation
    And the runtime does not replay the action
    And a successful independent check still requires explicit resume

  Scenario: Stop after cancellation or shutdown
    Given a desktop action is pending
    When cancellation or shutdown starts
    Then the runtime aborts and drains owned work
    And the runtime releases keyboard and pointer input
    And no later task action can start

  Scenario: A late dispatch receipt cannot resolve a cancelled action
    Given the driver has not confirmed a desktop input
    When the runtime cancels the task before the driver returns
    Then a late result cannot change the recorded outcome
    And independent verification must resolve the uncertain action before a new task starts

  Scenario: Cancellation stops a pending private handover
    Given the worker has requested private input and started to release held keys
    When the runtime cancels the task before release finishes
    Then the old generation cannot publish a private ticket or a waiting state

  Scenario: A private handover requires confirmed input release
    Given the worker has requested private input
    When the driver cannot confirm release
    Then the runtime requires reconciliation and withholds the private ticket

  Scenario: A cancelled wait cannot create an uncertain input
    Given the worker is waiting for another frame without sending input
    When the runtime cancels the task
    Then the previous dispatch outcome stays unchanged
    And the journal contains no reservation for a wait

  Scenario: Cancel a running task through the server
    Given the active task owns the desktop input queue
    When the coordinator requests cancellation
    Then the runtime stops the current epoch before it waits for input release

  Scenario: Fence failed input release
    Given QMP does not confirm a key or pointer release
    When another action is requested
    Then the input controller refuses the action
    And a release retry sends every unconfirmed key and button up

  Scenario: Fence unavailable storage
    Given a journal write fails
    When a caller submits or resumes a task
    Then the runtime refuses further execution
    And input release does not depend on another journal write
    And public results contain only committed state

  Scenario: Close private connections during transitions
    Given a private operator connection is active
    When resume or cancellation begins
    Then new VNC connections are refused throughout the transition
    And existing connections close before the model resumes
    And cancellation of a historical task cannot affect another task

  Scenario: Authenticate the complete operator page
    Given an operator opens the login page without a session
    When the operator authenticates using the private credential
    Then the browser can load the application and noVNC assets
    And unauthenticated callers cannot load private desktop data
    And response limits measure UTF-8 bytes

  Scenario: Invalidate a changed virtual machine
    Given a worker has observed the virtual machine
    When QMP reports reset or shutdown or stop or disconnection
    Then old screenshot actions and private connections are refused
    And automatic worker restart requires operator inspection

  Scenario: Bind verification to one fixture run
    Given a fresh anonymous shopping fixture and its unique run ID
    When the fixed cable task is admitted
    Then another goal or fixture run is refused
    And completion requires one new matching cart addition in that run

  Scenario: Report an unavailable visual provider
    Given the configured provider refuses a visual request because its quota is exhausted
    When execution stops
    Then the result reports that no completion was established
    And no input or automatic retry occurs
    And only fixed failure tags and retry metadata enter the journal

  Scenario: Connect to the worker that opened the private operator port
    Given the fixture worker requests an ephemeral operator port
    When that worker reports its bound port at startup
    Then operator actions and private VNC use the reported port
    And an invalid port or a different fixed port stops the check

  Scenario: Verify private input exclusion across all fixture files
    Given a private fixture session writes a large public evidence file
    When a private test value crosses two read buffers in that file
    Then the privacy check fails without disclosing the value

  Scenario: Separate standalone fixture evidence from physical device acceptance
    Given an anonymous Chromium fixture on an unverified host
    When the check writes its report
    Then it identifies the host platform and controller without claiming a specific board

  Scenario: Verify a pending decision before interrupting the worker
    Given a current task with a model request for its latest screenshot
    When the fixture checks cancellation or worker recovery
    Then a start event or a completed request cannot prove a pending dispatch
    And the dispatched frame must match the task, execution epoch and decision

  Scenario: Reject false interruption and privacy receipts
    Given a worker with an anonymous fixture and an operator
    When the device check observes cancellation, recovery or private takeover
    Then cancellation with an unknown input outcome fails the check
    And the fixture and evidence stay unchanged after cancellation
    And the private stream must still be open before resume
    And the final privacy scan includes the coordinator receipts in the output directory
    And the case passes only after the expected worker exit and all privacy checks

  Scenario: Supply a single click with two pixel coordinates
    Given the worker receives a public screenshot
    When the visual provider prepares a click
    Then the tool requests a single horizontal and vertical point on a 0 to 1000 scale
    And the host maps each integer to the matching screenshot axis with both end pixels included
    And only a valid point produces an x and y pair for the input driver
    And malformed points cannot dispatch input or trigger another generation
    And the host refuses inputs when tool validation changes the proposed values

  Scenario: Bind a click to the screenshot that the model received
    Given the worker submits a public screenshot for a decision
    When the caller reuses the frame object before the model returns a click
    Then the decision keeps the original frame ID
    And the worker maps the point with the original screenshot dimensions

  Scenario: Verify the configured model as both coordinator and worker in the desktop fixture
    Given the private worker configuration selects one visual chat model
    When the operator requests a live coordinator
    Then the same model runs the text coordinator and the separate visual worker
    And the report distinguishes live requests from simulated requests
    And the harness refuses a live coordinator with a synthetic worker
