const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; value: unknown }>();

function save(key: string) {
  const entry = pending.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  try {
    window.localStorage.setItem(key, JSON.stringify(entry.value));
    pending.delete(key);
  } catch {
    // Leave this key dirty for the next flush. Other keys can still be saved.
    console.warn(`Could not save the ${key} preference`);
  }
}

export function queuePreference(key: string, value: unknown) {
  const previous = pending.get(key);
  if (previous) clearTimeout(previous.timer);
  pending.set(key, { value, timer: setTimeout(() => save(key), 500) });
}

export function flushPreferences() {
  for (const key of pending.keys()) save(key);
}

export function clearLocalPreferences() {
  // If clear throws, the preference changes still belong to the current session.
  window.localStorage.clear();
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPreferences);
}
