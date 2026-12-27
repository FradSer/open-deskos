// The target owns the path syntax. A Windows desk also reads POSIX inventories.
export function isProjectDescendant(project, root) {
  if (typeof project !== 'string' || typeof root !== 'string' || !root || project === root) return false
  const separator = root.startsWith('/') ? '/' : '\\'
  return project.startsWith(root.endsWith(separator) ? root : root + separator)
}

// A host-resolved alias can identify one project. Its descendants only match
// project-wide subscriptions, never a watch bound to an individual task.
export function sameProject(task, project) {
  return typeof task?.project === 'string' && typeof project === 'string' && project.length > 0
    && (task.project === project || task.requestedProject === project)
}

export function inProjectScope(task, scope) {
  if (scope.taskId) return task?.taskId === scope.taskId && sameProject(task, scope.project)
  return sameProject(task, scope.project) || isProjectDescendant(task?.project, scope.project)
    || (typeof task?.project === 'string' && typeof scope.project === 'string' && task.requestedRoot === scope.project)
}
