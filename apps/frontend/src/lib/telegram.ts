/**
 * Telegram Mini App helpers.
 */

type HapticStyle = 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'

interface SafeAreaInset { top?: number; bottom?: number; left?: number; right?: number }

interface TelegramWebApp {
  initData?: string
  version?: string
  isVersionAtLeast?: (version: string) => boolean
  initDataUnsafe?: { user?: { first_name: string; last_name?: string } }
  ready: () => void
  expand: () => void
  setHeaderColor?: (color: string) => void
  disableVerticalSwipes?: () => void
  enableClosingConfirmation?: () => void
  onEvent?: (event: string, handler: () => void) => void
  safeAreaInset?: SafeAreaInset
  contentSafeAreaInset?: SafeAreaInset
  HapticFeedback?: { impactOccurred: (style: HapticStyle) => void }
  BackButton?: {
    show: () => void
    hide: () => void
    onClick: (handler: () => void) => void
    offClick: (handler: () => void) => void
  }
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp }
  }
}

export const tg: TelegramWebApp | null =
  typeof window !== 'undefined' ? (window.Telegram?.WebApp ?? null) : null

export function isTelegramWebApp(): boolean {
  return !!(typeof window !== 'undefined' && window.Telegram?.WebApp?.initData)
}

export function initTelegram(): void {
  if (!tg) return
  tg.ready()
  tg.expand()
  if (tg.setHeaderColor) tg.setHeaderColor('#ff385c')
  // Bot API 7.7+: prevents swipe-down gestures inside the app body from
  // minimizing/dismissing the Mini App. The Telegram header can still be
  // swiped by the user, which keeps the native escape route available.
  if (tg.disableVerticalSwipes) tg.disableVerticalSwipes()
  // Native confirm popup before the WebApp closes — fired when the user
  // taps the close (X) button in the Telegram chrome.
  if (tg.enableClosingConfirmation) tg.enableClosingConfirmation()
  // Marker class so CSS can adjust layout for the Telegram chrome.
  if (typeof document !== 'undefined') {
    document.documentElement.classList.add('tg-app')
  }
  // Push Telegram's safe-area insets into CSS variables so the layout
  // can pad around the Telegram header / system status bar / bottom
  // chrome. These are the authoritative values — env() can return 0
  // inside the Telegram WebView even when there IS chrome to avoid.
  applyTelegramInsets()
  for (const ev of ['safeAreaChanged', 'contentSafeAreaChanged', 'viewportChanged']) {
    try { tg.onEvent?.(ev, applyTelegramInsets) } catch { /* SDK too old */ }
  }
}

function applyTelegramInsets(): void {
  if (!tg || typeof document === 'undefined') return
  // safeAreaInset is the device inset (status bar, notch, home indicator).
  // contentSafeAreaInset is measured *inside* that area and covers
  // Telegram's own chrome — in fullscreen mode, the floating Close / ⋯
  // buttons at the top. The two stack, so the total is their SUM. Taking
  // the max used to tuck our header (and its buttons) under Telegram's.
  const sys = tg.safeAreaInset || {}
  const ctx = tg.contentSafeAreaInset || {}
  const top    = (sys.top    || 0) + (ctx.top    || 0)
  const bottom = (sys.bottom || 0) + (ctx.bottom || 0)
  const left   = (sys.left   || 0) + (ctx.left   || 0)
  const right  = (sys.right  || 0) + (ctx.right  || 0)
  const root = document.documentElement.style
  root.setProperty('--tg-safe-top',    `${top}px`)
  root.setProperty('--tg-safe-bottom', `${bottom}px`)
  root.setProperty('--tg-safe-left',   `${left}px`)
  root.setProperty('--tg-safe-right',  `${right}px`)
}

/**
 * Trigger native haptic feedback (vibration) inside Telegram.
 * No-op outside the Telegram WebApp.
 */
export function hapticImpact(style: HapticStyle = 'light'): void {
  try { tg?.HapticFeedback?.impactOccurred(style) } catch { /* noop */ }
}

/**
 * Show the Telegram BackButton (top-left of the Telegram header) and
 * route taps through `handler`. The handler is wrapped to fire a light
 * haptic impact before running. Returns a cleanup function that removes
 * the handler and hides the button — call from a useEffect cleanup.
 */
export function showBackButton(handler: () => void): () => void {
  if (!tg?.BackButton) return () => {}
  const wrapped = () => {
    hapticImpact('light')
    handler()
  }
  tg.BackButton.onClick(wrapped)
  tg.BackButton.show()
  return () => {
    tg.BackButton?.offClick(wrapped)
    tg.BackButton?.hide()
  }
}

/**
 * True when the app runs inside Telegram and the client shows the native
 * BackButton (Bot API 6.1+) in its header. Pages then drop their own
 * in-app back button so the two never sit on top of each other.
 */
export function hasNativeBackButton(): boolean {
  if (!isTelegramWebApp() || !tg?.BackButton) return false
  try { return tg.isVersionAtLeast ? tg.isVersionAtLeast('6.1') : false } catch { return false }
}

export function hideBackButton(): void {
  if (!tg?.BackButton) return
  tg.BackButton.hide()
}
