Feature: One Personal Agent capability and admission architecture
  Scenario: A new turn clears the previous capability selection
    Given an external request and a suspended resident session
    When tool selection starts
    Then the previous turn authority is cleared
    And its private selection cannot resume a tool or a confirmation

  Scenario: A new owner request clears previous completion evidence
    Given the previous request passed completion verification
    When the model asks for clarification without executing a tool
    Then the previous evidence cannot certify the current answer
    And no completion check or learning runs for that answer

  Scenario: A declaration supplies the complete reviewed capability
    Given a personal profile declares the reviewed browser capability
    When the resident starts
    Then the browser tools and its bundled Skill are registered together
    And an absent declaration supplies neither

  Scenario: Host admission supplies child authority
    Given the parent has admitted a child through its gated task tools
    When the child starts with its own private state directory
    Then the child uses only its inherited tool catalog
    And only descriptor-approved capabilities pass to the child

  Scenario: Keep the operator's Pi settings
    Given a resident with saved retry and model settings
    When Pi Durable configures the conversation
    Then the host uses those settings and the active thinking level
    And a model retry does not repeat a submitted tool call

  Scenario: Preparation cannot replace the model reply
    Given tool analysis completed without an execution error
    When the resident prepares an ordinary owner request
    Then only the current Pi generation supplies the answer
    And the host cannot insert a prepared reply before the model request
