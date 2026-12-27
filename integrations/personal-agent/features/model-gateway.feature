Feature: Native Pi model configuration

  Scenario: A private generation uses the configured model options
    Given an operator selected a model with custom reasoning settings
    When a read-only generation requests structured output
    Then the transport retains the Pi model options without a provider-specific override

  Scenario: Register a gateway without changing model selection
    Given an operator specifies a provider, endpoint, model ID and credential variable
    When the operator adds the gateway to the Pi model catalog
    Then existing providers, model capabilities and settings stay unchanged
    And the gateway references the credential variable without saving a credential
    And no default endpoint, provider, model or thinking level is imposed

  Scenario: Reject an incomplete or conflicting gateway
    Given an existing Pi profile
    When the request omits a required binding or would redirect a configured provider
    Then no profile file changes

  Scenario: The client name does not depend on a configured models.json
    Given a fresh installation has no gateway headers in its Pi agent directory
    When any Open DeskOS model runtime sends a request
    Then the request carries the Open deskOS client name
    And the name retains its spaces without gateway-specific encoding

  Scenario: The model and caller can supply their own client headers
    Given the model has a client header and the caller supplies another header
    When Pi prepares the request
    Then the host adds defaults only for names that neither supplied
    And different capitalization cannot create a duplicate header

  Scenario: Model requests mask recognized private text on the device
    Given an owner turn, a tool result, and a classifier state contain private values
    When Pi sends the requests to the configured models
    Then the model receives placeholders for email addresses, labeled phone numbers, and recognized secrets
    And a repeated value has the same placeholder within one request
    And the provider authentication and local conversation are unchanged
    And a masking failure stops the request before provider dispatch

  Scenario: Streamed placeholders are restored only on the device
    Given a model returns a placeholder across several text or tool argument chunks
    When Pi delivers the response to the local caller
    Then the caller sees the original value without a partial placeholder
    And an unknown placeholder remains unchanged
