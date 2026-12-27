Feature: Pi supplies the Durable conversation model and thinking level
  Scenario: The operator selects a model scope
    Given the authenticated Pi catalog contains models from multiple providers
    When the operator configures enabledModels with Pi patterns and thinking levels
    Then the saved model wins inside the scope
    And the first Pi scope match wins when the saved model is outside the scope
    And the selection reuses the authenticated snapshot without a second provider lookup

  Scenario: Pi controls the default when the operator does not choose a model
    Given no explicit model, matching scope or saved provider and model pair
    When Pi supplies a provider recommendation in the authenticated catalog
    Then the host uses a matching recommendation before the first catalog entry
    And an unavailable recommendation cannot add an unauthorized model
    And the host does not impose a default thinking level

  Scenario: A selected model has a configured thinking level
    Given a model comes from the host, an owner selection or a delegated turn
    When the conversation starts
    Then explicit input precedes the scoped level, model setting and global setting
    And Pi limits configured levels to the model capabilities
    And cancellation or an empty catalog prevents automatic selection

  Scenario: The configured Pi scope has no authenticated model
    Given another provider offers a model outside the configured scope
    When the scope or the saved model is unavailable
    Then the host reports the configuration error before sending any user input
    And a model explicitly selected for this request still takes precedence


  Scenario: Pi supplies the built-in provider default
    Given a provider recommendation fails and its built-in model is available
    When no model was selected
    Then Pi chooses the built-in default from the authenticated snapshot
    And the host does not refresh or expand the catalog
