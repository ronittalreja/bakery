"use client"

import { useSearchParams } from "next/navigation"
import { Suspense } from "react"

function GmailConnectedInner() {
  const params = useSearchParams()
  const error = params.get("error")

  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="max-w-sm w-full bg-white rounded-2xl shadow-lg border border-slate-200 p-8 text-center">
        {error ? (
          <>
            <div className="mx-auto mb-4 h-14 w-14 rounded-full bg-red-100 flex items-center justify-center">
              <svg className="h-7 w-7 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </div>
            <h1 className="text-xl font-bold text-slate-900">Connection Failed</h1>
            <p className="mt-2 text-sm text-slate-600">
              Gmail access was not completed. Ask the admin to generate a fresh verification link and try again.
            </p>
            <p className="mt-3 text-xs text-red-500 break-all">{error}</p>
          </>
        ) : (
          <>
            <div className="mx-auto mb-4 h-14 w-14 rounded-full bg-green-100 flex items-center justify-center">
              <svg className="h-7 w-7 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h1 className="text-xl font-bold text-slate-900">Gmail Connected</h1>
            <p className="mt-2 text-sm text-slate-600">
              Access approved successfully. You can close this page — the store setup will continue automatically.
            </p>
          </>
        )}
      </div>
    </main>
  )
}

export default function GmailConnectedPage() {
  return (
    <Suspense>
      <GmailConnectedInner />
    </Suspense>
  )
}
