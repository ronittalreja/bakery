"use client"

import type React from "react"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { useAuth } from "@/hooks/use-auth"
import { APP_NAME, APP_TAGLINE } from "@/lib/brand"
import { Cake } from "lucide-react"

const DEVICE_KEY = "mg_device"
const DEVICE_TTL_MS = 365 * 24 * 60 * 60 * 1000

interface DeviceRecord {
  username: string
  deviceToken: string
  savedAt: number
}

const loadDevice = (): DeviceRecord | null => {
  try {
    const raw = localStorage.getItem(DEVICE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (
      !parsed?.username ||
      !parsed?.deviceToken ||
      Date.now() - parsed.savedAt > DEVICE_TTL_MS
    ) {
      localStorage.removeItem(DEVICE_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export function LoginForm() {
  const [device, setDevice] = useState<DeviceRecord | null>(null)
  const [mounted, setMounted] = useState(false)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [pin, setPin] = useState("")
  const [normalMode, setNormalMode] = useState(false)
  const [error, setError] = useState("")
  const { login, loading } = useAuth()

  useEffect(() => {
    const saved = loadDevice()
    setDevice(saved)
    if (saved) setUsername(saved.username)
    setMounted(true)
  }, [])

  // Locked mode: this device already trusts a store → PIN only.
  // normalMode: user tapped "Another Store Login?" → full store ID + password.
  const lockedMode = mounted && device !== null && !normalMode

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")

    const success = lockedMode
      ? await login(device!.username, "", { pin, deviceToken: device!.deviceToken })
      : await login(username, password)

    if (!success) {
      setError(
        lockedMode
          ? "Incorrect PIN. Use \"Another Store Login?\" to sign in with password."
          : "Invalid credentials. Please try again."
      )
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <Card className="bg-gradient-to-br from-white via-slate-50 to-slate-100 border border-slate-200 shadow-lg">
          <CardHeader className="text-center pb-6">
            <div className="w-16 h-16 bg-gradient-to-br from-pink-500 to-rose-600 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg">
              <Cake className="h-8 w-8 text-white" />
            </div>
            <CardTitle className="text-2xl font-bold text-slate-900 tracking-tight">{APP_NAME}</CardTitle>
            <p className="text-xs font-medium uppercase tracking-widest text-pink-600 mt-1">{APP_TAGLINE}</p>
            <CardDescription className="text-slate-600 mt-2">
              {lockedMode ? "Enter your PIN to continue" : "Enter your store credentials to continue"}
            </CardDescription>
          </CardHeader>
          <CardContent className="px-6 pb-6">
            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor="username" className="text-sm font-medium text-slate-700">Store ID</Label>
                <Input
                  id="username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g., R3310"
                  className="h-11 border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-primary focus:border-primary transition-all duration-200"
                  required
                  disabled={lockedMode}
                  readOnly={lockedMode}
                />
              </div>
              {lockedMode ? (
                <div className="space-y-2">
                  <Label htmlFor="pin" className="text-sm font-medium text-slate-700">PIN</Label>
                  <Input
                    id="pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="Enter your PIN"
                    className="h-11 border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-primary focus:border-primary transition-all duration-200 text-center text-lg tracking-[0.5em]"
                    required
                    autoFocus
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="password" className="text-sm font-medium text-slate-700">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="h-11 border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-primary focus:border-primary transition-all duration-200"
                    required
                  />
                </div>
              )}
              {error && (
                <Alert variant="destructive" className="bg-red-50 border-red-200">
                  <AlertDescription className="text-red-800">{error}</AlertDescription>
                </Alert>
              )}
              <Button
                type="submit"
                className="w-full h-11 bg-gradient-to-r from-primary to-primary/90 hover:from-primary/90 hover:to-primary text-white font-medium rounded-lg transition-all duration-200 shadow-lg hover:shadow-xl"
                disabled={loading}
              >
                {loading ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Signing in...
                  </>
                ) : (
                  "Login"
                )}
              </Button>
            </form>
            {lockedMode && (
              <button
                type="button"
                onClick={() => {
                  setNormalMode(true)
                  setUsername("")
                  setPassword("")
                  setPin("")
                  setError("")
                }}
                className="mt-4 w-full text-center text-sm font-medium text-pink-600 hover:text-pink-700 hover:underline"
              >
                Another Store Login?
              </button>
            )}
          </CardContent>
        </Card>
        <p className="mt-4 text-center text-xs text-slate-400">
          © 2027 MonGenie. All rights reserved.
        </p>
      </div>
    </div>
  )
}
