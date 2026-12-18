import { useEffect } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import BottomNav from './BottomNav'
import Sidebar from './Sidebar'
import { tg, showBackButton, hideBackButton } from '../../lib/telegram'

const TAB_PATHS = ['/', '/billing', '/payments', '/report', '/more']

export default function AppLayout() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const isTabRoute = TAB_PATHS.includes(pathname)

  // Telegram BackButton — appears on detail/form routes, routes through
  // React Router so users see in-app navigation instead of "Close".
  useEffect(() => {
    if (!tg) return
    if (isTabRoute) {
      hideBackButton()
      return
    }
    // Opened straight onto a detail page (e.g. from a bot link) there is no
    // in-app history to pop, so fall back to the home tab instead of a no-op.
    return showBackButton(() => {
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
      if (idx > 0) navigate(-1)
      else navigate('/', { replace: true })
    })
  }, [pathname, isTabRoute, navigate])

  return (
    <>
      <Sidebar />
      <div className="web-content flex-1 flex flex-col min-h-0">
        {isTabRoute ? (
          <div className="page-content page-content--internal scrollbar-hide nav-fade">
            <Outlet />
          </div>
        ) : (
          <Outlet />
        )}
        {isTabRoute && <BottomNav />}
      </div>
    </>
  )
}
