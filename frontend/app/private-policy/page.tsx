export const metadata = {
  title: 'Privacy Policy — MonGenie',
  description: 'Privacy Policy for MonGenie bakery franchise management platform.',
};

export default function PrivacyPolicyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-sm leading-6 text-neutral-800">
      <h1 className="mb-2 text-2xl font-semibold">Privacy Policy</h1>
      <p className="mb-8 text-neutral-500">Last updated: December 30, 2026</p>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">1. Who we are</h2>
        <p>
          MonGenie (&quot;we&quot;, &quot;us&quot;) operates the MonGenie platform at
          mongenie.vercel.app — a bakery franchise management system used by
          Mongini bakery stores to manage invoices, credit notes, ROS receipts,
          inventory, sales, payments, and store operations.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">2. Information we collect</h2>
        <p>We collect the following information:</p>
        <ul className="list-disc space-y-1 pl-6">
          <li>
            <strong>Account information</strong> — name, email address, phone
            number, and store assignment provided during registration.
          </li>
          <li>
            <strong>Store documents</strong> — invoices, credit notes, ROS
            receipts, and related PDFs received via email or uploaded by store
            staff.
          </li>
          <li>
            <strong>Usage data</strong> — pages visited, actions performed, and
            device/browser information collected through standard analytics.
          </li>
          <li>
            <strong>Communications</strong> — messages sent to us for support or
            verification purposes.
          </li>
        </ul>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">3. How we use your information</h2>
        <ul className="list-disc space-y-1 pl-6">
          <li>Provide and operate the MonGenie platform for store management.</li>
          <li>Sync and process store documents received via email.</li>
          <li>Send service-related communications, including verification codes
            and account notifications via email, SMS, or WhatsApp.</li>
          <li>Improve and maintain the security and reliability of the platform.</li>
          <li>Comply with legal and regulatory obligations.</li>
        </ul>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">4. WhatsApp Business communications</h2>
        <p>
          If you provide your phone number, we may use it to send transactional
          messages through the WhatsApp Business Platform — for example,
          account verification codes, order or payment notifications, and
          store operational alerts. These messages are sent only for
          service-related purposes. You may opt out of non-essential
          WhatsApp messages at any time by replying STOP or contacting us.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">5. Data storage and security</h2>
        <p>
          Your data is stored on secure cloud infrastructure (including managed
          database and file storage services) with access restricted to
          authorized personnel. We use industry-standard safeguards including
          encryption in transit and access controls. No method of transmission
          or storage is 100% secure, but we work to protect your information.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">6. Data sharing</h2>
        <p>
          We do not sell your personal information. We share data only with
          service providers that help us operate the platform (such as cloud
          hosting, database, email, and messaging services), and only as needed
          to provide our services. We may also disclose information if required
          by law.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">7. Data retention</h2>
        <p>
          We retain your information for as long as your account is active or as
          needed to provide services. Store documents are retained for
          operational and accounting purposes. You may request deletion of your
          account data by contacting us.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">8. Your rights</h2>
        <p>
          You may request access to, correction of, or deletion of your personal
          information by contacting us. Store staff can manage their store data
          through the platform&apos;s settings.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">9. Children&apos;s privacy</h2>
        <p>
          MonGenie is a business platform not directed at children. We do not
          knowingly collect personal information from children under 13.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">10. Changes to this policy</h2>
        <p>
          We may update this Privacy Policy from time to time. Changes will be
          posted on this page with an updated revision date.
        </p>
      </section>

      <section className="mt-8 space-y-4">
        <h2 className="text-lg font-semibold">11. Contact us</h2>
        <p>
          For questions about this Privacy Policy or your data, contact us at:{' '}
          <a className="text-blue-600 underline" href="mailto:hello@mongenie.com">
            hello@mongenie.com
          </a>
        </p>
      </section>
    </main>
  );
}
