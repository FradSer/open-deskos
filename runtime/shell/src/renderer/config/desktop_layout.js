;
(function (root) {
  'use strict'

  root.DESKTOP_LAYOUT = {
    pages: [
      { id: 'personal-agent', name: 'Personal Agent', kind: 'page', surface: 'app', plugin: 'odk.page.personal-agent', persistent: 'personal-agent' },
      { id: 'today', name: 'Today', kind: 'page', surface: 'display', plugin: 'odk.page.dashboard', persistent: 'home-summary' },
      {
        id: 'home',
        name: 'Home',
        kind: 'grid',
        gridRows: 2,
        surface: 'display',
        widgets: [
          { id: 'odk.tile.pi-sessions', opensApp: 'pi-sessions', col: '1', row: '1' },
          { id: 'odk.tile.pomodoro', opensApp: 'pomodoro', col: '2', row: '1' },
          { id: 'odk.tile.futu', opensApp: 'futu', col: '3', row: '1' },
          { id: 'odk.tile.weather', opensApp: 'weather', col: '2', row: '2' },
          { id: 'odk.tile.year', opensApp: 'year', col: '1', row: '2' },
          { id: 'odk.tile.quota', opensApp: 'quota', col: '3', row: '2' },
        ],
      },
      // Installed Widgets can retain third-row placements below the viewport.
      { id: 'desk', name: 'Desk', kind: 'grid', surface: 'display', gridRows: 2, placementRows: 3, widgets: [
        { id: 'odk.tile.hydra', opensApp: 'hydra', col: '1 / 4', row: '1' },
      ] },
      { id: 'reading', name: 'Reading', kind: 'grid', surface: 'display', gridRows: 2, placementRows: 3, widgets: [
        { id: 'odk.tile.weread', opensApp: 'weread', col: '1 / 4', row: '1 / 3' },
      ] },
    ],
  }
})(typeof window !== 'undefined' ? window : globalThis)
