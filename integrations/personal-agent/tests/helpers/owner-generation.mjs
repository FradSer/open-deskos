// Synthetic output for a single recommendation pass. No tool is invoked.
export function suggestForOwner({ topics, maxCandidates = 8 }) {
  return { suggestions: topics.slice(0, maxCandidates).map(topic => ({
    topicId: topic.id, key: 'review', advice: topic.goal, evidenceIds: [topic.evidence[0].id],
    ...(topic.intentPreview ? { nextStep: 'Review the source.' } : { actionId: topic.actions[0].id }),
  })) }
}

export function ownerGenerationInput(goal = 'Review the current status.') {
  return { topics: [{ id: 'owner', intentPreview: true, ownerConditionMet: true, goal,
    evidence: [{ id: 'e0', field: 'ownerConditionMet', value: true }] }], recent: [], maxCandidates: 8 }
}
