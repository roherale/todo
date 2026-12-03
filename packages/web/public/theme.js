// Runs before the first paint: opens the page in the theme kept in this browser. With nothing kept,
// something unknown or no storage, the page stays light. The app takes over once it has started.
try {
  const kept = globalThis.localStorage.getItem('todo.theme');
  if (kept === 'dark' || kept === 'system') globalThis.document.documentElement.setAttribute('data-theme', kept);
} catch {
  // Storage is blocked: light.
}
