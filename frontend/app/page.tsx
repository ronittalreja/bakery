"use client"

import { useAuth } from "@/hooks/use-auth"
import { DateProvider } from "@/hooks/use-date-context"
import { LoginForm } from "@/components/login-form"
import { StaffDashboard } from "@/components/developer-page"
import { UserDashboard } from "@/components/user-dashboard"
import { BrandLoader } from "@/components/brand-loader"
import { PresenceHeartbeat } from "@/components/presence-heartbeat"


export default function HomePage() {
  const { user, loading } = useAuth()

  if (loading) {
    return <BrandLoader label="Signing you in..." />
  }

  if (!user) {
    return <LoginForm />
  }

  const shouldShowUserDashboard = user.role === "store_manager"

  // Force re-render by using a key that changes with user state
  return (
    <DateProvider key={`${user.id}-${user.role}`} userRole={shouldShowUserDashboard ? "store_manager" : "super_admin"}>
      <PresenceHeartbeat />
      {shouldShowUserDashboard ? (
        <UserDashboard />
      ) : (
        <StaffDashboard />
      )}
    </DateProvider>
  )
}
