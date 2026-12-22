/**
 * Detach a timer from the Node.js event loop without changing its behavior.
 * Browser timers are numeric handles and are returned unchanged.
 */
export function unrefTimer(handle) {
  if (handle && typeof handle.unref === 'function') {
    handle.unref();
  }
  return handle;
}
