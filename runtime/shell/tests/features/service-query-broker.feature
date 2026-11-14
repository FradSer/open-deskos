Feature: Generated Services use named read capabilities instead of provider credentials
  Scenario: Read an existing source through the single registry
    Given a host grant names one current registry reading
    When the granted Service reads that source twice
    Then both calls use the existing registry and its source refresh policy
    And the broker neither caches values nor opens an OpenD connection

  Scenario: Service data access cannot become arbitrary provider access
    Given a Service holds one exact revision and generation capability
    When it requests another reading, a URL, a transaction, or a forced refresh
    Then the broker rejects the request before registry dispatch
    And a serialized copy of a capability grants no authority

  Scenario: Revocation fences pending and future results
    Given a registry read is pending
    When its grant is revoked, replaced, or the broker closes
    Then the pending call returns unavailable without waiting for the source
    And late source data cannot become a successful result

  Scenario: Slow sources cannot bypass resource bounds
    Given a source does not settle within the broker deadline
    When reads time out or exceed concurrency and rate limits
    Then the broker refuses excess work without retrying provider operations
    And timed-out work retains its concurrency reservation until settlement

  Scenario: Responses remain bounded and private errors remain private
    Given a registry source returns oversized or malformed data or rejects a read
    When the broker returns its result
    Then it returns a bounded failure without source exception text
    And it never truncates a value into a plausible partial reading

  Scenario: A generated worker can query only the qualitative Futu summary
    Given Futu holds a snapshot with private financial figures
    When a generated worker reads the approved Futu registry ID
    Then the broker returns direction and availability without the figures or the position list
    And each request reads the current source
