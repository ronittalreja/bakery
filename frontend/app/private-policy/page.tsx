const sections = [
  {
    id: 'who-we-are',
    title: 'Who we are',
    body: (
      <p>
        MonGenie (&quot;we&quot;, &quot;us&quot;) operates the MonGenie platform — a
        franchise management system used by Mongini&apos;s franchise stores to
        manage invoices, credit notes, ROS receipts, inventory, sales,
        payments, and store operations.
      </p>
    ),
  },
  {
    id: 'information-we-collect',
    title: 'Information we collect',
    body: (
      <ul className="list-disc space-y-2 pl-6">
        <li>
          <strong className="text-neutral-900">Account information</strong> — name,
          email address, phone number, and store assignment provided during
          registration.
        </li>
        <li>
          <strong className="text-neutral-900">Store documents</strong> — invoices,
          credit notes, ROS receipts, and related PDFs received via email or
          uploaded by store staff.
        </li>
        <li>
          <strong className="text-neutral-900">Customer occasion details</strong> —
          names, phone numbers, birthdays, anniversaries, and event dates that
          store staff enter so we can send occasion reminders.
        </li>
        <li>
          <strong className="text-neutral-900">Usage data</strong> — pages visited,
          actions performed, and device/browser information collected through
          standard analytics.
        </li>
        <li>
          <strong className="text-neutral-900">Communications</strong> — messages
          sent to us for support or verification purposes.
        </li>
      </ul>
    ),
  },
  {
    id: 'how-we-use',
    title: 'How we use your information',
    body: (
      <ul className="list-disc space-y-2 pl-6">
        <li>Provide and operate the MonGenie platform for store management.</li>
        <li>Sync and process store documents received via email.</li>
        <li>
          Send occasion reminders — birthday wishes, anniversary greetings, and
          event reminders — to customers on behalf of the store, via WhatsApp,
          SMS, or email.
        </li>
        <li>
          Send service-related communications, including verification codes and
          account notifications.
        </li>
        <li>Improve and maintain the security and reliability of the platform.</li>
        <li>Comply with legal and regulatory obligations.</li>
      </ul>
    ),
  },
  {
    id: 'whatsapp',
    title: 'WhatsApp Business communications',
    body: (
      <div className="space-y-3">
        <p>
          MonGenie uses the WhatsApp Business Platform to send messages on behalf
          of Mongini&apos;s franchise stores. The messages we send fall into two categories:
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-4">
            <p className="mb-1 font-medium text-neutral-900">Occasion reminders</p>
            <p className="text-neutral-600">
              Birthday wishes, anniversary greetings, and event reminders sent to
              customers whose occasion details a store has recorded.
            </p>
          </div>
          <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-4">
            <p className="mb-1 font-medium text-neutral-900">Service messages</p>
            <p className="text-neutral-600">
              Account verification codes, order and payment notifications, and
              store operational alerts.
            </p>
          </div>
        </div>
        <p>
          WhatsApp messages are sent only for these purposes. Recipients may opt
          out of occasion reminders at any time by replying STOP to any message
          or by asking the store to remove their details.
        </p>
      </div>
    ),
  },
  {
    id: 'storage-security',
    title: 'Data storage and security',
    body: (
      <p>
        Your data is stored on secure cloud infrastructure (including managed
        database and file storage services) with access restricted to authorized
        personnel. We use industry-standard safeguards including encryption in
        transit and access controls. No method of transmission or storage is
        100% secure, but we work to protect your information.
      </p>
    ),
  },
  {
    id: 'sharing',
    title: 'Data sharing',
    body: (
      <p>
        We do not sell your personal information. We share data only with service
        providers that help us operate the platform (such as cloud hosting,
        database, email, WhatsApp Business Platform, and messaging services),
        and only as needed to provide our services. We may also disclose
        information if required by law.
      </p>
    ),
  },
  {
    id: 'retention',
    title: 'Data retention',
    body: (
      <p>
        We retain your information for as long as your account is active or as
        needed to provide services. Store documents and occasion records are
        retained for operational and customer-engagement purposes. You may
        request deletion of your account data by contacting us.
      </p>
    ),
  },
  {
    id: 'your-rights',
    title: 'Your rights',
    body: (
      <p>
        You may request access to, correction of, or deletion of your personal
        information by contacting us. Customers can ask a store to correct or
        remove their occasion details at any time, and store staff can manage
        this data through the platform&apos;s settings.
      </p>
    ),
  },
  {
    id: 'children',
    title: "Children's privacy",
    body: (
      <p>
        MonGenie is a business platform not directed at children. We do not
        knowingly collect personal information from children under 13.
      </p>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to this policy',
    body: (
      <p>
        We may update this Privacy Policy from time to time. Changes will be
        posted on this page with an updated revision date.
      </p>
    ),
  },
  {
    id: 'contact',
    title: 'Contact us',
    body: (
      <p>
        For questions about this Privacy Policy or your data, or to opt out of
        WhatsApp reminders, contact us at:{' '}
        <a
          className="font-medium text-amber-700 underline"
          href="mailto:hello@mongenie.com"
        >
          hello@mongenie.com
        </a>
      </p>
    ),
  },
];

export const metadata = {
  title: 'Privacy Policy — MonGenie',
  description:
    'Privacy Policy for the MonGenie franchise management platform, including WhatsApp occasion reminders.',
};

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-neutral-50">
      {/* Header */}
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <span className="text-lg font-semibold tracking-tight text-neutral-900">
            MonGenie
          </span>
          <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-800">
            Privacy Policy
          </span>
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-6 py-10">
        <div className="mb-10 max-w-2xl">
          <h1 className="text-3xl font-semibold tracking-tight text-neutral-900">
            Privacy Policy
          </h1>
          <p className="mt-2 text-sm text-neutral-500">
            Last updated: December 30, 2026
          </p>
          <p className="mt-4 text-neutral-600">
            This policy explains what information MonGenie collects, how we use
            it — including WhatsApp birthday, anniversary, and event reminders —
            and the choices you have.
          </p>
        </div>

        <div className="grid gap-8 lg:grid-cols-[220px_1fr]">
          {/* Section nav */}
          <nav className="hidden lg:block">
            <div className="sticky top-8 space-y-1">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                On this page
              </p>
              {sections.map((s, i) => (
                <a
                  key={s.id}
                  href={`#${s.id}`}
                  className="block rounded-md px-3 py-1.5 text-sm text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900"
                >
                  {i + 1}. {s.title}
                </a>
              ))}
            </div>
          </nav>

          {/* Content */}
          <div className="space-y-4">
            {sections.map((s, i) => (
              <section
                key={s.id}
                id={s.id}
                className="scroll-mt-8 rounded-xl border border-neutral-200 bg-white p-6 shadow-sm"
              >
                <h2 className="mb-3 flex items-baseline gap-2 text-base font-semibold text-neutral-900">
                  <span className="text-sm font-medium text-amber-600">
                    {i + 1}
                  </span>
                  {s.title}
                </h2>
                <div className="text-sm leading-6 text-neutral-600">
                  {s.body}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>

      <footer className="border-t border-neutral-200 bg-white">
        <div className="mx-auto max-w-5xl px-6 py-6 text-xs text-neutral-400">
          © {new Date().getFullYear()} MonGenie. All rights reserved.
        </div>
      </footer>
    </main>
  );
}
