
"use client";

import { useState, FormEvent } from "react";
import { MessageCircle, Cake, Heart, CalendarDays } from "lucide-react";

export function BirthdayRegistrationPage() {
  const [eventType, setEventType] = useState<"birthday" | "anniversary">("birthday");
  const [celebrationMode, setCelebrationMode] = useState<"today" | "tomorrow">("today");
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [lovedOneName, setLovedOneName] = useState("");
  const [partnerName, setPartnerName] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setMessage("");
    setSuccess(false);

    if (!/^[6-9]\d{9}$/.test(whatsappNumber)) {
      setMessage("Please enter a valid 10-digit WhatsApp number.");
      return;
    }

    if (!lovedOneName.trim()) {
      setMessage("Please enter the name.");
      return;
    }

    if (eventType === "anniversary" && !partnerName.trim()) {
      setMessage("Please enter both names for the anniversary.");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL}/api/birthdays/register`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventType,
            whatsappNumber: `+91${whatsappNumber}`,
            lovedOneName: lovedOneName.trim(),
            partnerName: eventType === "anniversary"
              ? partnerName.trim()
              : null,
            eventDate: celebrationMode,
            storeCode:
              new URLSearchParams(window.location.search).get("store_code") ||
              undefined,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Registration failed.");
      }

      setSuccess(true);
      setMessage("Thank you! Your details have been submitted!");
      setWhatsappNumber("");
      setLovedOneName("");
      setPartnerName("");
      setEventType("birthday");
      setCelebrationMode("today");

    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Something went wrong. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="fixed inset-0 h-[100dvh] w-full overflow-hidden bg-[#ffeaf2]">

      {/* BACKGROUND */}
      <div className="pointer-events-none absolute inset-0">
        <img
          src="/birthday-cake-bg.png"
          alt=""
          className="h-full w-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#fff0f6]/50 via-[#fff0f6]/25 to-[#ffe5ef]/50" />
      </div>

      <div className="relative mx-auto flex h-full w-full max-w-xl flex-col justify-center gap-3 overflow-y-auto px-4 py-3">

        {/* LOGO */}
        <header className="shrink-0 text-center">
          <img
            src="/Logo2.png"
            alt="Monginis"
            className="mx-auto h-auto w-[180px] object-contain"
          />
          <p className="mt-1 text-[10px] font-bold tracking-[0.3em] text-[#d4145a]">
            MAGIC EVERY TIME
          </p>
        </header>

        {/* INTRO */}
        <section className="shrink-0 text-center">
          <h1 className="text-3xl font-extrabold leading-tight text-[#d4145a] sm:text-4xl">
            Make Their Special Day
            <br />
            Sweeter!
          </h1>
          <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-gray-700 sm:text-sm">
            Share your details and let us make their special day sweeter.
          </p>
        </section>

        {/* FORM */}
        <section className="relative shrink-0 rounded-[28px] border-2 border-white bg-white/65 p-4 shadow-[0_0_0_2px_rgba(229,0,91,0.22),0_16px_50px_rgba(160,20,75,0.25)] backdrop-blur-xl ring-1 ring-white/80 sm:p-6">

          <form onSubmit={handleSubmit} className="space-y-4">

            {/* EVENT TYPE */}
            <div>
              <label className="mb-2 block text-sm font-bold text-[#d4145a]">
                What are we celebrating?
              </label>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setEventType("birthday")}
                  className={`rounded-xl border-2 p-3 font-semibold transition ${
                    eventType === "birthday"
                      ? "border-[#e5005b] bg-pink-100 text-[#d4145a]"
                      : "border-pink-200 bg-white/70 text-gray-600"
                  }`}
                >
                  🎂 Birthday
                </button>

                <button
                  type="button"
                  onClick={() => setEventType("anniversary")}
                  className={`rounded-xl border-2 p-3 font-semibold transition ${
                    eventType === "anniversary"
                      ? "border-[#e5005b] bg-pink-100 text-[#d4145a]"
                      : "border-pink-200 bg-white/70 text-gray-600"
                  }`}
                >
                  ❤️ Anniversary
                </button>
              </div>
            </div>

            {/* CELEBRATION DATE */}
            <div>
              <label className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d4145a]">
                <CalendarDays className="h-5 w-5" />
                Buying cake to celebrate - when?
              </label>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setCelebrationMode("today")}
                  className={`rounded-xl border-2 p-3 font-semibold transition ${
                    celebrationMode === "today"
                      ? "border-[#e5005b] bg-pink-100 text-[#d4145a]"
                      : "border-pink-200 bg-white/70 text-gray-600"
                  }`}
                >
                  Today
                </button>

                <button
                  type="button"
                  onClick={() => setCelebrationMode("tomorrow")}
                  className={`rounded-xl border-2 p-3 font-semibold transition ${
                    celebrationMode === "tomorrow"
                      ? "border-[#e5005b] bg-pink-100 text-[#d4145a]"
                      : "border-pink-200 bg-white/70 text-gray-600"
                  }`}
                >
                  At 12 am
                </button>
              </div>
            </div>

            {/* WHATSAPP */}
            <div>
              <label className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d4145a]">
                <MessageCircle className="h-5 w-5" />
                Your WhatsApp Number
              </label>

              <div className="flex overflow-hidden rounded-xl border-2 border-pink-300 bg-white/75">
                <span className="flex items-center border-r border-pink-200 px-3 text-sm text-gray-600">
                  +91
                </span>

                <input
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="98765 43210"
                  value={whatsappNumber}
                  onChange={(e) =>
                    setWhatsappNumber(
                      e.target.value.replace(/\D/g, "").slice(0, 10)
                    )
                  }
                  required
                  maxLength={10}
                  className="min-w-0 flex-1 bg-transparent px-3 py-3 text-base text-gray-800 outline-none placeholder:text-gray-400"
                />
              </div>
            </div>

            {/* FIRST NAME */}
            <div>
              <label className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d4145a]">
                <Cake className="h-5 w-5" />
                {eventType === "birthday"
                  ? "Your Loved One's Name"
                  : "First Person's Name"}
              </label>

              <input
                type="text"
                placeholder={
                  eventType === "birthday"
                    ? "Enter their name"
                    : "Enter first person's name"
                }
                value={lovedOneName}
                onChange={(e) => setLovedOneName(e.target.value)}
                required
                maxLength={150}
                className="w-full rounded-xl border-2 border-pink-300 bg-white/75 px-4 py-3 text-base text-gray-800 outline-none placeholder:text-gray-400 focus:border-[#e5005b]"
              />
            </div>

            {/* SECOND NAME - ANNIVERSARY ONLY */}
            {eventType === "anniversary" && (
              <div>
                <label className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d4145a]">
                  <Heart className="h-5 w-5" />
                  Second Person's Name
                </label>

                <input
                  type="text"
                  placeholder="Enter second person's name"
                  value={partnerName}
                  onChange={(e) => setPartnerName(e.target.value)}
                  required
                  maxLength={150}
                  className="w-full rounded-xl border-2 border-pink-300 bg-white/75 px-4 py-3 text-base text-gray-800 outline-none placeholder:text-gray-400 focus:border-[#e5005b]"
                />
              </div>
            )}

            {/* MESSAGE */}
            {message && (
              <div
                role="status"
                className={`rounded-xl p-2 text-center text-xs ${
                  success
                    ? "bg-green-50/90 text-green-700"
                    : "bg-red-50/90 text-red-600"
                }`}
              >
                {message}
              </div>
            )}

            {/* SUBMIT */}
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-full bg-gradient-to-r from-[#ed0060] to-[#d90058] py-3 text-lg font-bold text-white shadow-md transition hover:brightness-95 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? "Submitting..." : "Submit →"}
            </button>
          </form>

          <p className="mt-3 text-center text-[10px] leading-relaxed text-gray-700 sm:text-xs">
            By submitting, you agree to receive birthday and anniversary-related
            WhatsApp messages from Monginis.
          </p>
        </section>

        {/* FOOTER */}
        <footer className="shrink-0 text-center text-[10px] text-[#c2185b]">
          © {new Date().getFullYear()} Monginis. All rights reserved.
        </footer>

      </div>
    </main>
  );
}
