import type { Metadata } from "next";
import Link from "next/link";
import { operatorEmail } from "@/lib/launch-policy";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-10 text-slate-700 dark:text-slate-200">
      <Link href="/" className="underline">UniTest home</Link>
      <h1 className="text-3xl font-bold">Privacy Policy</h1>
      <p>Version December 10, 2026. UniTest is a personal, noncommercial project. Contact the operator at <a className="underline" href={`mailto:${operatorEmail}`}>{operatorEmail}</a>.</p>

      <h2 className="text-xl font-semibold">What UniTest uses</h2>
      <p>We store your name, email, role, optional profile information, and adult eligibility and terms acknowledgments. We use password hashes, verification records, session cookies, and access logs for account security. We store submitted learning material, assessment answers, results, and Tutor conversations to provide your workspace. Vercel hosts UniTest, Neon stores application records, and Gmail delivers verification and recovery messages.</p>

      <h2 className="text-xl font-semibold">AI processing</h2>
      <p>Production uses the paid Gemini API. Google processes submitted question-generation material, Tutor messages and relevant learning context, and practice answers or images used for feedback. Under its paid terms, Google does not use these inputs or outputs to improve its products and may log them for a limited period for abuse prevention or required disclosures. Share only material you are authorized to use. Keep credentials and unnecessary personal information out of AI inputs. Written examination AI grading is disabled.</p>

      <h2 className="text-xl font-semibold">Classroom and exam sharing</h2>
      <p>A teacher can see your name on the classroom roster. Classroom assessment sharing starts off. When you enable it, the teacher can see eligible classroom practice titles, completion dates and scores. Separate exam consent can share eligible participation, submitted answers, grades, and recorded integrity events with the authorized teacher. UniTest records supported browser events during monitored exams. It does not record your screen, camera, or microphone.</p>
      <p>Use My Classrooms to change sharing or leave, and the assignment page to withdraw exam consent. Withdrawal stops future teacher access in UniTest. It does not erase the exam record or recall prior copies and exports.</p>

      <h2 className="text-xl font-semibold">Retention, deletion and restoration</h2>
      <p>Settings lets you clear eligible practice and workspace data. For account access, correction, deletion or anonymization, email the operator from your registered address. Never send your password or verification code. The operator verifies your request, revokes sessions and future sharing where appropriate, reviews any holds, and confirms what can be removed or anonymized. Formal records can be retained for review, appeals, or a documented hold.</p>
      <p>Our operator-managed retention targets are one year after course closure or final appeal resolution, whichever is later, for formal exam records. For raw integrity evidence the target is 30 days after result release or final review, whichever is later. The operational targets are 90 days for scrubbed logs and up to 30 days for encrypted rolling backups. Provider retention can differ. Formal record disposal requires operator review.</p>
      <p>When restoring a backup, the operator must replay recorded withdrawals, session revocations, approved deletions or anonymizations, and holds before reopening access.</p>
      <Link href="/terms" className="underline">Terms of Use</Link>
    </main>
  );
}
