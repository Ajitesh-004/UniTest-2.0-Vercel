import type { Metadata } from "next";
import Link from "next/link";
import { operatorEmail } from "@/lib/launch-policy";

export const metadata: Metadata = { title: "Terms of Use" };

export default function TermsPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-10 text-slate-700 dark:text-slate-200">
      <Link href="/" className="underline">UniTest home</Link>
      <h1 className="text-3xl font-bold">Terms of Use</h1>
      <p>Version December 10, 2026. UniTest is a personal, noncommercial learning project for adults aged 18 or older.</p>

      <h2 className="text-xl font-semibold">Account and material</h2>
      <p>Use an account you control and provide accurate eligibility information. Submit only material you may use and share. Keep personal, confidential, and sensitive material out of AI inputs. Do not share account credentials, bypass access restrictions, or disclose another participant’s data without authorization.</p>

      <h2 className="text-xl font-semibold">AI availability and accuracy</h2>
      <p>AI access depends on provider eligibility, approved location and deployment settings. Public access does not include Gemini while eligibility is unresolved. Review generated questions and feedback before relying on them. Use human review for assessment quality and grading decisions.</p>

      <h2 className="text-xl font-semibold">Assigned examinations</h2>
      <p>Review the monitoring rules and sharing choices before starting. Fullscreen and visibility monitoring are required. Supported browser events may submit your attempt automatically. UniTest cannot reliably detect screen capture. Results remain embargoed until the release conditions are met. Ask the assigned teacher or operator about accessibility, an interruption, a grading dispute, or a retake.</p>

      <p>For support or account requests, email <a className="underline" href={`mailto:${operatorEmail}`}>{operatorEmail}</a>.</p>
      <Link href="/privacy" className="underline">Privacy Policy</Link>
    </main>
  );
}
