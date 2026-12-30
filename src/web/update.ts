/** Keeps a copy of the app on this device, and moves to a new version when it will not interrupt anyone. */
export function keepApp(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  let first = !navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (first) { first = false; return }
    const reload = () => {
      const typing = document.querySelector('dialog[open]') || [...document.querySelectorAll('input:not([type=checkbox]), textarea')].some((el) => (el as HTMLInputElement).value)
      if (typing) setTimeout(reload, 5000)
      else location.reload()
    }
    reload()
  })
  void navigator.serviceWorker.register('/sw.js').catch(() => {})
}
/** The hub restarts to update, so each new connection is a good time to look. */
export const checkForUpdate = () => { if (import.meta.env.PROD) void navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {}) }
