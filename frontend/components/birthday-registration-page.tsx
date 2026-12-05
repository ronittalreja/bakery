
"use client";

import { useState, FormEvent } from "react";
import { MessageCircle, Cake } from "lucide-react";

export function BirthdayRegistrationPage() {
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [lovedOneName, setLovedOneName] = useState("");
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
      setMessage("Please enter your loved one's name.");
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
            whatsappNumber: `+91${whatsappNumber}`,
            lovedOneName: lovedOneName.trim(),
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

      {/* CAKE BACKGROUND */}
      <div className="pointer-events-none absolute inset-0">
        <img
          src="/birthday-cake-bg.png"
          alt=""
          className="h-full w-full object-cover object-center"
        />

        <div className="absolute inset-0 bg-gradient-to-b from-[#fff0f6]/50 via-[#fff0f6]/25 to-[#ffe5ef]/50" />
      </div>

      {/* PAGE CONTENT */}
      <div className="relative mx-auto flex h-full w-full max-w-xl flex-col justify-center gap-3 overflow-hidden px-4 py-3">

        {/* MONGINIS LOGO */}
        <header className="shrink-0 text-center">
          <img
            src="/logo2.png"
            alt="Monginis"
            className="mx-auto h-auto w-[180px] object-contain"
          />

          <p className="mt-1 text-[10px] font-bold tracking-[0.3em] text-[#d4145a]">
            MAGIC EVERY TIME
          </p>
        </header>

        {/* INTRO */}
        <section className="shrink-0 text-center">
          <h1 className="text-3xl font-extrabold leading-[1.08] text-[#d4145a] sm:text-4xl">
            Make Their Birthday
            <br />
            Sweeter!
          </h1>

          <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-gray-700 sm:text-sm">
            A little celebration, a lot of happiness.
            Share your details and let us make their special day sweeter.
          </p>
        </section>

        {/* PREMIUM GLASS FORM */}
        <section className="relative shrink-0 rounded-[28px] border-2 border-white bg-white/65 p-4 shadow-[0_0_0_2px_rgba(229,0,91,0.22),0_16px_50px_rgba(160,20,75,0.25)] backdrop-blur-xl ring-1 ring-white/80 sm:p-6">

          <form onSubmit={handleSubmit} className="space-y-4">

            {/* WHATSAPP NUMBER */}
            <div>
              <label className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d4145a] sm:text-base">
                <MessageCircle className="h-5 w-5 shrink-0" />
                Your WhatsApp Number
              </label>

              <div className="flex overflow-hidden rounded-xl border-2 border-pink-300 bg-white/75 transition focus-within:border-[#e5005b]">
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

            {/* LOVED ONE NAME */}
            <div>
              <label className="mb-2 flex items-center gap-2 text-sm font-bold text-[#d4145a] sm:text-base">
                <Cake className="h-5 w-5 shrink-0" />
                Your Loved One's Name
              </label>

              <input
                type="text"
                placeholder="Enter their name"
                value={lovedOneName}
                onChange={(e) => setLovedOneName(e.target.value)}
                required
                maxLength={150}
                className="w-full rounded-xl border-2 border-pink-300 bg-white/75 px-4 py-3 text-base text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#e5005b]"
              />
            </div>

            {/* RESPONSE MESSAGE */}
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

            {/* SUBMIT BUTTON */}
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-full bg-gradient-to-r from-[#ed0060] to-[#d90058] py-3 text-lg font-bold text-white shadow-md transition hover:brightness-95 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? "Submitting..." : "Submit  →"}
            </button>

          </form>

          {/* CONSENT */}
          <p className="mt-3 text-center text-[10px] leading-relaxed text-gray-700 sm:text-xs">
            By submitting, you agree to receive birthday-related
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
