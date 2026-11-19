'use strict'

const { isoTime, pick, text, GOAL_LIMIT, READING_LIMIT } = require('./common')

const projectSession = session => pick(session, {
  id: session => session.sessionId ?? session.id,
  reportingMachine: session => text(session.reportedBy, GOAL_LIMIT),
  control: () => 'report_only',
  project: session => session.workspaceName,
  workingDirectory: session => session.cwd,
  state: session => session.status,
  ...(session.historyOnly === true ? { observation: () => 'saved_history' } : {}),
  goal: session => text(session.latestGoal, GOAL_LIMIT),
  activity: session => text(session.activity, GOAL_LIMIT),
  ...(session.agent ? { agent: session => session.agent, nativeSessionId: session => session.nativeSessionId } : {}),
  updatedAt: session => isoTime(session.updatedAt),
})

const projectSessions = snapshot => {
  const sessions = Array.isArray(snapshot?.sessions) ? snapshot.sessions : []
  const current = sessions.filter(session => session.historyOnly !== true)
  const unconfirmed = current.filter(session => session.status === 'unknown').length + (snapshot?.observation?.unboundProcesses || 0)
  return {
    asOf: isoTime(snapshot?.updatedAt) ?? undefined,
    total: sessions.length,
    counts: Object.fromEntries([...new Set(sessions.map(session => session.status || 'unknown'))].sort().map(state => [state, sessions.filter(session => (session.status || 'unknown') === state).length])),
    activity: {
      working: current.filter(session => session.status === 'running').length,
      idle: current.filter(session => session.status === 'settled').length,
      unconfirmed,
      coverage: unconfirmed > 0 || snapshot?.observation?.available === false ? 'partial' : 'complete',
    },
    currentSessions: current.filter(session => session.status !== 'exited').slice(0, READING_LIMIT).map(projectSession),
    sessions: sessions.slice(0, READING_LIMIT).map(projectSession),
    truncated: sessions.length > READING_LIMIT,
  }
}

function createPiSessionReadings(piSessions) {
  if (!piSessions?.scan) return []
  return [{
    id: 'odk.app.pi-sessions',
    home: { mode: 'optional', priority: 0, icon: 'sessions', fields: ['activity', 'currentSessions'] },
    label: 'Agent Sessions',
    kind: 'app',
    read: async () => {
      const snapshot = await piSessions.scan()
      if (snapshot?.ok !== true) return { state: 'unavailable', value: null }
      return { state: 'live', value: projectSessions(snapshot), updatedAt: snapshot.updatedAt }
    },
  }]
}

module.exports = { createPiSessionReadings }
