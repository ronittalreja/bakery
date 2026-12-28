"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ArrowLeft, Plus, Trash2, Edit, UserCog, CheckCircle } from "lucide-react"
import { apiClient } from "@/lib/apiClient"
import { useAuth } from "@/hooks/use-auth"

interface Developer {
  id: number
  username: string
  role: string
  created_at: string
}

interface ManageDevelopersPageProps {
  onBack: () => void
}

export function ManageDevelopersPage({ onBack }: ManageDevelopersPageProps) {
  const { user } = useAuth()
  const [developers, setDevelopers] = useState<Developer[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [successMessage, setSuccessMessage] = useState("")

  // Create form
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [newUsername, setNewUsername] = useState("")
  const [newPassword, setNewPassword] = useState("")

  // Edit dialog
  const [editTarget, setEditTarget] = useState<Developer | null>(null)
  const [editUsername, setEditUsername] = useState("")
  const [editPassword, setEditPassword] = useState("")

  // Delete dialog
  const [deleteTarget, setDeleteTarget] = useState<Developer | null>(null)

  const authHeaders = () => ({
    Authorization: `Bearer ${sessionStorage.getItem("token")}`,
    "Content-Type": "application/json",
  })

  const flash = (msg: string) => {
    setSuccessMessage(msg)
    setTimeout(() => setSuccessMessage(""), 4000)
  }

  const fetchDevelopers = async () => {
    try {
      setLoading(true)
      const data = await apiClient<{ success: boolean; developers: Developer[] }>(
        "/api/auth/developers",
        { headers: authHeaders() }
      )
      if (data.success) setDevelopers(data.developers)
    } catch (err: any) {
      setError(err.message || "Failed to load developers")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchDevelopers()
  }, [])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    if (!newUsername || !newPassword) {
      setError("Username and password are required")
      return
    }
    try {
      const data = await apiClient<{ success: boolean }>("/api/auth/developers", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ username: newUsername, password: newPassword }),
      })
      if (data.success) {
        setShowCreateForm(false)
        setNewUsername("")
        setNewPassword("")
        flash("Developer account created")
        fetchDevelopers()
      }
    } catch (err: any) {
      setError(err.message || "Failed to create developer")
    }
  }

  const openEdit = (dev: Developer) => {
    setEditTarget(dev)
    setEditUsername(dev.username)
    setEditPassword("")
    setError("")
  }

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editTarget) return
    setError("")
    const body: any = {}
    if (editUsername && editUsername !== editTarget.username) body.username = editUsername
    if (editPassword) body.password = editPassword
    if (Object.keys(body).length === 0) {
      setEditTarget(null)
      return
    }
    try {
      const data = await apiClient<{ success: boolean }>(`/api/auth/developers/${editTarget.id}`, {
        method: "PUT",
        headers: authHeaders(),
        body: JSON.stringify(body),
      })
      if (data.success) {
        setEditTarget(null)
        flash("Developer updated")
        fetchDevelopers()
      }
    } catch (err: any) {
      setError(err.message || "Failed to update developer")
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setError("")
    try {
      const data = await apiClient<{ success: boolean }>(`/api/auth/developers/${deleteTarget.id}`, {
        method: "DELETE",
        headers: authHeaders(),
      })
      if (data.success) {
        setDeleteTarget(null)
        flash("Developer removed")
        fetchDevelopers()
      }
    } catch (err: any) {
      setError(err.message || "Failed to delete developer")
    }
  }

  return (
    <main className="container mx-auto px-4 py-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <UserCog className="h-6 w-6" />
              Manage Developers
            </h1>
            <p className="text-slate-600 mt-1">Create and manage super admin credentials</p>
          </div>
          <Button variant="outline" onClick={onBack} className="flex items-center gap-2">
            <ArrowLeft className="h-4 w-4" />
            Back
          </Button>
        </div>

        {successMessage && (
          <Alert className="bg-green-50 border-green-200">
            <CheckCircle className="h-4 w-4 text-green-600" />
            <AlertDescription className="text-green-800">{successMessage}</AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle>Developer Accounts</CardTitle>
              <CardDescription>Accounts with full access to this dashboard</CardDescription>
            </div>
            <Button onClick={() => setShowCreateForm(!showCreateForm)} className="flex items-center gap-2">
              <Plus className="h-4 w-4" />
              Add Developer
            </Button>
          </CardHeader>
          <CardContent>
            {showCreateForm && (
              <form onSubmit={handleCreate} className="mb-6 grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg border border-slate-200 p-4">
                <div className="space-y-1">
                  <Label htmlFor="devUsername">Username</Label>
                  <Input
                    id="devUsername"
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="e.g., ronit"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="devPassword">Password</Label>
                  <Input
                    id="devPassword"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Enter password"
                    required
                  />
                </div>
                <div className="flex items-end gap-2">
                  <Button type="submit">Create</Button>
                  <Button type="button" variant="outline" onClick={() => setShowCreateForm(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}

            {loading ? (
              <p className="text-slate-500 text-sm py-6 text-center">Loading...</p>
            ) : developers.length === 0 ? (
              <p className="text-slate-500 text-sm py-6 text-center">No developer accounts found</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {developers.map((dev) => (
                  <div key={dev.id} className="flex items-center justify-between py-3">
                    <div>
                      <div className="font-medium text-slate-900 flex items-center gap-2">
                        {dev.username}
                        {Number(user?.id) === dev.id && (
                          <span className="rounded-full bg-pink-100 px-2 py-0.5 text-[10px] font-semibold text-pink-700">
                            you
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        {dev.role} · joined {new Date(dev.created_at).toLocaleDateString("en-IN")}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => openEdit(dev)}>
                        <Edit className="h-4 w-4" />
                      </Button>
                      {Number(user?.id) !== dev.id && (
                        <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(dev)}>
                          <Trash2 className="h-4 w-4 text-red-500" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Edit dialog */}
      <Dialog open={!!editTarget} onOpenChange={(open) => !open && setEditTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Developer</DialogTitle>
            <DialogDescription>
              Update username or set a new password for {editTarget?.username}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleEdit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="editUsername">Username</Label>
              <Input
                id="editUsername"
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="editPassword">New Password (leave blank to keep)</Label>
              <Input
                id="editPassword"
                type="password"
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="••••••••"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete dialog */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Remove Developer</DialogTitle>
            <DialogDescription>
              Remove <span className="font-semibold">{deleteTarget?.username}</span>? They will
              immediately lose access.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDelete}>
              Remove
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  )
}
