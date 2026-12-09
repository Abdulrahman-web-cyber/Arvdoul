/**
 * Firestore data reaches the UI in two shapes: an array (new writes) or a
 * keyed object map (legacy/hydrated participant maps). Calling `.map` on the
 * object form throws `(intermediate value || []).map is not a function`, which
 * crashed the conversation settings screen.
 */
export function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return Object.values(value);
  return [];
}
