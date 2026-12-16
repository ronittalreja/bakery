"use client";

import { APP_NAME, APP_TAGLINE } from "@/lib/brand";
import { Cake } from "lucide-react";

export function BrandLoader({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-white to-slate-100">
      <div className="text-center">
        <div className="relative mx-auto mb-6 h-20 w-20">
          <div className="absolute inset-0 rounded-2xl bg-gradient-to-br from-pink-500 to-rose-600 animate-pulse" />
          <div className="absolute inset-0 flex items-center justify-center">
            <Cake className="h-10 w-10 text-white" />
          </div>
          <div className="absolute -inset-2 rounded-3xl border-2 border-pink-200 animate-ping opacity-30" />
        </div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">{APP_NAME}</h1>
        <p className="text-sm text-slate-500 mt-1">{APP_TAGLINE}</p>
        <div className="mt-6 flex items-center justify-center gap-2">
          <div className="h-1.5 w-1.5 rounded-full bg-pink-400 animate-bounce" style={{ animationDelay: "0ms" }} />
          <div className="h-1.5 w-1.5 rounded-full bg-pink-400 animate-bounce" style={{ animationDelay: "150ms" }} />
          <div className="h-1.5 w-1.5 rounded-full bg-pink-400 animate-bounce" style={{ animationDelay: "300ms" }} />
        </div>
        <p className="mt-4 text-xs text-slate-400">{label}</p>
      </div>
    </div>
  );
}
