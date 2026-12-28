# Year progress and State Bar clock

The [built-in views](INSTALLED_DESKTOP_PLUGIN_CONTRACT.md#built-in-views) share the desk clock.
The [desk](../internal/desk/view.go) updates the clock once each second.
Both views use local time and work without the service.

## Year

`odk.tile.year` shows year progress and the day number.
It opens `odk.app.year`.
The [Year progress App](../internal/desk/focus.go) shows the percentage, progress bar, local date and calendar.
It calculates elapsed time between the starts of consecutive local years.
The final calendar day determines the number of days in the year.
The Today button selects the current date.

## State Bar Clock

`odk.status.clock` displays hours and minutes in 24-hour format.
The State Bar hides the clock at widths of 390 DIPs or less.
Disabling this item leaves the shared clock and Year progress active.

[Native tests](../internal/desk/surface_test.go) cover the final day of a leap year and the next day.
