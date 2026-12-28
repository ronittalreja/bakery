"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { apiClient } from "@/lib/apiClient"
import { KeyRound, Check, MessageCircle, QrCode, Copy, ExternalLink, Download, X } from "lucide-react"
import QRCode from "qrcode"

interface StoreDetails {
  id: number
  store_code: string
  store_name: string
  status: string
  address?: string
  contact_phone?: string
  gmaps_link?: string
  zomato_link?: string
  swiggy_link?: string
  birthday_token?: string
}

interface StoreCredentialsPageProps {
  storeId?: number
  onBack: () => void
}

const EMPTY_FORM = {
  store_name: "",
  store_code: "",
  password: "",
  address: "",
  gmaps_link: "",
  zomato_link: "",
  swiggy_link: "",
  contact_phone: "",
}

export function StoreCredentialsPage({ storeId, onBack }: StoreCredentialsPageProps) {
  // Fall back to the persisted store id when the nav state didn't carry one
  // (e.g. page restored after reload)
  const effectiveStoreId =
    storeId ?? Number(localStorage.getItem("selectedStoreId") || NaN);
  const [store, setStore] = useState<StoreDetails | null>(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)

  // WhatsApp credits state
  const [credits, setCredits] = useState<{
    balance: number
    allocated: number
    total_added: number
    used: number
  } | null>(null)
  const [creditAmount, setCreditAmount] = useState("")
  const [creditSaving, setCreditSaving] = useState(false)
  const [creditMsg, setCreditMsg] = useState("")

  // Birthday form QR
  const [qrDataUrl, setQrDataUrl] = useState("")
  const [qrPreviewOpen, setQrPreviewOpen] = useState(false)
  const [qrBigUrl, setQrBigUrl] = useState("")
  const [copied, setCopied] = useState(false)
  const birthdayFormUrl = store?.birthday_token
    ? `${process.env.NEXT_PUBLIC_APP_URL || (typeof window !== "undefined" ? window.location.origin : "")}/birthday?store=${encodeURIComponent(store.birthday_token)}`
    : ""

  useEffect(() => {
    const fetchStore = async () => {
      if (!effectiveStoreId || Number.isNaN(effectiveStoreId)) {
        setError("No store selected")
        setLoading(false)
        return
      }
      try {
        setLoading(true)
        const token = sessionStorage.getItem("token")
        const data = await apiClient<{ success: boolean; store: StoreDetails }>(
          `/api/stores/${effectiveStoreId}`,
          { headers: { Authorization: `Bearer ${token}` } }
        )
        if (data.success && data.store) {
          setStore(data.store)
          setForm({
            store_name: data.store.store_name || "",
            store_code: data.store.store_code || "",
            password: "",
            address: data.store.address || "",
            gmaps_link: data.store.gmaps_link || "",
            zomato_link: data.store.zomato_link || "",
            swiggy_link: data.store.swiggy_link || "",
            contact_phone: data.store.contact_phone || "",
          })
        } else {
          setError("Store not found")
        }
      } catch (err: any) {
        setError(err.message || "Failed to load store")
      } finally {
        setLoading(false)
      }
    }
    fetchStore()
  }, [effectiveStoreId])

  const fetchCredits = async () => {
    if (!effectiveStoreId || Number.isNaN(effectiveStoreId)) return
    try {
      const token = sessionStorage.getItem("token")
      const data = await apiClient<{ success: boolean; credits: typeof credits }>(
        `/api/stores/${effectiveStoreId}/credits`,
        { headers: { Authorization: `Bearer ${token}` } }
      )
      if (data.success && data.credits) setCredits(data.credits)
    } catch {
      // credits display is best-effort
    }
  }

  useEffect(() => {
    fetchCredits()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveStoreId])

  useEffect(() => {
    if (!birthdayFormUrl) return
    QRCode.toDataURL(birthdayFormUrl, { width: 320, margin: 1 })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(""))
  }, [birthdayFormUrl])

  const copyFormUrl = async () => {
    try {
      await navigator.clipboard.writeText(birthdayFormUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // clipboard unavailable
    }
  }

  const openQrPreview = async () => {
    setQrPreviewOpen(true)
    setQrBigUrl("")
    try {
      setQrBigUrl(await QRCode.toDataURL(birthdayFormUrl, { width: 640, margin: 2 }))
    } catch {
      setQrBigUrl("")
    }
  }

  const downloadQr = async () => {
    try {
      const dataUrl = await QRCode.toDataURL(birthdayFormUrl, { width: 1024, margin: 2 })
      const a = document.createElement("a")
      a.href = dataUrl
      a.download = `birthday-form-qr-${store?.store_code || "store"}.png`
      a.click()
    } catch {
      // generation failed
    }
  }

  const handleAddCredits = async () => {
    const amount = parseInt(creditAmount, 10)
    if (!amount || amount <= 0) {
      setCreditMsg("Enter a valid amount")
      return
    }
    setCreditSaving(true)
    setCreditMsg("")
    try {
      const token = sessionStorage.getItem("token")
      const data = await apiClient<{ success: boolean; credits: typeof credits; error?: string }>(
        `/api/stores/${effectiveStoreId}/credits`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ amount })
        }
      )
      if (data.success && data.credits) {
        setCredits(data.credits)
        setCreditAmount("")
        setCreditMsg(`Added ${amount} credits`)
      } else {
        setCreditMsg(data.error || "Failed to add credits")
      }
    } catch (err: any) {
      setCreditMsg(err.message || "Failed to add credits")
    } finally {
      setCreditSaving(false)
    }
  }

  const set = (key: keyof typeof EMPTY_FORM) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [key]: e.target.value })

  const hasValue = (key: keyof typeof EMPTY_FORM) =>
    key !== "password" && form[key].trim().length > 0

  const FieldLabel = ({ htmlFor, children, fieldKey }: { htmlFor: string; children: React.ReactNode; fieldKey: keyof typeof EMPTY_FORM }) => (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor}>{children}</Label>
      {hasValue(fieldKey) && <Check className="h-3.5 w-3.5 text-green-600" />}
    </div>
  )

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!effectiveStoreId || Number.isNaN(effectiveStoreId)) return
    setError("")
    setSaved(false)
    setSaving(true)

    try {
      const token = sessionStorage.getItem("token")
      const body: Record<string, string> = {
        store_code: form.store_code,
        store_name: form.store_name,
        username: form.store_code,
        address: form.address,
        gmaps_link: form.gmaps_link,
        zomato_link: form.zomato_link,
        swiggy_link: form.swiggy_link,
        contact_phone: form.contact_phone,
      }
      if (form.password) body.password = form.password

      const data = await apiClient<{ success: boolean }>(
        `/api/stores/${effectiveStoreId}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(body)
        }
      )

      if (data.success) {
        setForm({ ...form, password: "" })
        setSaved(true)
        setTimeout(() => setSaved(false), 3000)
      }
    } catch (err: any) {
      setError(err.message || "Failed to update store")
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto"></div>
          <p className="mt-2 text-muted-foreground">Loading credentials...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full p-6 overflow-y-auto">
      <div className="max-w-2xl mx-auto">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-pink-500 to-rose-600 text-white flex items-center justify-center">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <CardTitle>Credentials</CardTitle>
                <CardDescription>
                  {store?.store_name || "Store"} — update login and contact details
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {error && (
              <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-600">
                {error}
              </div>
            )}
            {saved && (
              <div className="mb-4 rounded-lg bg-green-50 border border-green-200 px-4 py-2 text-sm text-green-700">
                Credentials saved successfully
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <FieldLabel htmlFor="cred-store-name" fieldKey="store_name">Name of the Store</FieldLabel>
                  <Input id="cred-store-name" value={form.store_name} onChange={set("store_name")} required />
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="cred-store-id" fieldKey="store_code">Store Id</FieldLabel>
                  <Input id="cred-store-id" value={form.store_code} onChange={set("store_code")} required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="cred-password">Password</Label>
                  <Input
                    id="cred-password"
                    type="password"
                    value={form.password}
                    onChange={set("password")}
                    placeholder="••••••••"
                    autoComplete="new-password"
                  />
                  <p className="text-xs text-slate-400">Current password is hidden — type a new one to change it</p>
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="cred-phone" fieldKey="contact_phone">Phone Number</FieldLabel>
                  <Input id="cred-phone" value={form.contact_phone} onChange={set("contact_phone")} placeholder="+91..." />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <FieldLabel htmlFor="cred-address" fieldKey="address">Address</FieldLabel>
                  <Input id="cred-address" value={form.address} onChange={set("address")} />
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="cred-gmaps" fieldKey="gmaps_link">GMaps Link</FieldLabel>
                  <Input id="cred-gmaps" value={form.gmaps_link} onChange={set("gmaps_link")} placeholder="https://maps.google.com/..." />
                </div>
                <div className="space-y-2">
                  <FieldLabel htmlFor="cred-zomato" fieldKey="zomato_link">Zomato Link</FieldLabel>
                  <Input id="cred-zomato" value={form.zomato_link} onChange={set("zomato_link")} placeholder="https://zomato.com/..." />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <FieldLabel htmlFor="cred-swiggy" fieldKey="swiggy_link">Swiggy Link</FieldLabel>
                  <Input id="cred-swiggy" value={form.swiggy_link} onChange={set("swiggy_link")} placeholder="https://swiggy.com/..." />
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <Button type="submit" disabled={saving} className="flex-1">
                  {saving ? "Saving..." : "Save"}
                </Button>
                <Button type="button" variant="outline" onClick={onBack}>
                  Cancel
                </Button>
              </div>
            </form>

            {/* Birthday registration QR */}
            {birthdayFormUrl && (
              <div className="mt-6 rounded-xl border border-slate-200 p-4">
                <div className="flex items-center gap-2">
                  <QrCode className="h-4 w-4 text-pink-600" />
                  <h3 className="text-sm font-bold text-slate-900">
                    Birthday & Anniversary Form QR
                  </h3>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Print and display in store — scanning opens this store's
                  registration form for customers.
                </p>

                <div className="mt-3 flex items-center gap-3">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt="Birthday form QR code"
                      onClick={openQrPreview}
                      title="Tap to enlarge"
                      className="h-20 w-20 shrink-0 cursor-zoom-in rounded-lg border border-slate-200 bg-white p-1"
                    />
                  ) : (
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[10px] text-slate-400">
                      ...
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-600">
                      {birthdayFormUrl}
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={copyFormUrl}
                        className="flex-1"
                      >
                        <Copy className="mr-1.5 h-3.5 w-3.5" />
                        {copied ? "Copied!" : "Copy Link"}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => window.open(birthdayFormUrl, "_blank")}
                        className="flex-1"
                      >
                        <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                        Open Form
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* WhatsApp credits */}
            <div className="mt-6 rounded-xl border border-slate-200 p-4">
              <div className="flex items-center gap-2">
                <MessageCircle className="h-4 w-4 text-pink-600" />
                <h3 className="text-sm font-bold text-slate-900">WhatsApp Credits</h3>
              </div>

              {credits ? (
                <div className="mt-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-slate-600">Messages remaining</span>
                    <span
                      className={`rounded-lg px-3 py-1 text-sm font-bold ${
                        credits.balance === 0
                          ? "bg-red-100 text-red-700"
                          : credits.balance >= 40
                          ? "bg-blue-100 text-blue-700"
                          : credits.balance >= 10
                          ? "bg-amber-100 text-amber-700"
                          : "bg-red-100 text-red-700"
                      }`}
                    >
                      {credits.balance}/{credits.allocated}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">
                    {credits.used} used · {credits.total_added} added as top-ups ·
                    +100 free credits apply every month and unused carries over
                  </p>

                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min={1}
                      value={creditAmount}
                      onChange={(e) => setCreditAmount(e.target.value)}
                      placeholder="Add credits (e.g. 500)"
                      className="flex-1"
                    />
                    <Button
                      type="button"
                      onClick={handleAddCredits}
                      disabled={creditSaving}
                      className="bg-pink-600 hover:bg-pink-700"
                    >
                      {creditSaving ? "Adding..." : "Add"}
                    </Button>
                  </div>
                  {creditMsg && (
                    <p className="text-xs font-medium text-slate-600">{creditMsg}</p>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-sm text-slate-400">Loading credits...</p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* QR preview modal */}
      {qrPreviewOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setQrPreviewOpen(false)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between">
              <h3 className="text-sm font-bold text-slate-900">Birthday Form QR</h3>
              <button
                onClick={() => setQrPreviewOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {qrBigUrl ? (
              <img
                src={qrBigUrl}
                alt="Birthday form QR code"
                className="mx-auto w-64 rounded-xl border border-slate-200"
              />
            ) : (
              <div className="flex h-64 w-64 items-center justify-center rounded-xl bg-slate-50 text-sm text-slate-400">
                Generating...
              </div>
            )}

            <div className="mt-4 flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={downloadQr}
                className="flex-1"
              >
                <Download className="mr-1.5 h-3.5 w-3.5" />
                Download
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => window.open(birthdayFormUrl, "_blank")}
                className="flex-1"
              >
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                Open
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
