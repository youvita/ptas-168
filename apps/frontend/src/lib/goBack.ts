import type { NavigateFunction } from 'react-router-dom'

/**
 * Go back one screen. When there is no in-app history to pop (the page was
 * opened directly, e.g. from a Telegram bot link), go to the home tab
 * instead of doing nothing — so Back never leaves the user stuck.
 */
export function goBack(navigate: NavigateFunction): void {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
  if (idx > 0) navigate(-1)
  else navigate('/', { replace: true })
}
