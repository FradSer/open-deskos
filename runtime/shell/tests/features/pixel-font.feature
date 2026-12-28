Feature: Pixel instruments and text in the native desk

  Scenario: Use the original local Zpix font
    Given the release contains the official Zpix 3.2.0 fonts and license notice
    When I select Pixel
    Then the native Shell uses the unchanged TrueType font
    And installed documents use the unchanged WOFF2 font
    And Latin letters, simplified and traditional Chinese, kana and digits have glyphs

  Scenario: Match Pixel geometry and activity
    Given Pixel is active on Home
    Then the page marker uses the green focus color
    And the Year, soil and allowance meters have square ends
    And the timer ring uses square steps with a neutral idle state
    When a focus session starts
    Then the ring shows remaining time in the active color

  Scenario: Change appearance without navigation
    Given a focused control and a selected page
    When I switch to System, Instrument, Border Beam or Liquid Glass
    Then the desk restores the selected appearance without changing pages
    And System follows the host font and appearance settings
    When I select Pixel again
    Then the Agent and Widgets keep their state

  Scenario: Switch numeral and code fonts with the theme
    Given a running timer and a Pi transcript
    When I switch between Instrument and Border Beam
    Then the timer and the primary numbers use Montserrat
    When I select Pixel
    Then the same readings and code use Zpix
    When I select System
    Then the readings follow the host again
