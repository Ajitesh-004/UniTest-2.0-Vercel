import { AuthError, requireVerifiedTeacher } from "@/lib/auth/service";
import { getDatabaseAdapter } from "@/lib/db/adapter";
import { PostgresDatabaseAdapter } from "@/lib/db/postgres-adapter";
import { practiceHistoryQuery, sharedPracticeHistory } from "@/lib/classrooms/practice-history";
import { getLocalSharedPracticeHistory } from "@/lib/classrooms/service";
import { examResponse } from "@/lib/exams/student-api";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const teacher = await requireVerifiedTeacher();
    const search = new URL(request.url).searchParams;
    const query = Object.fromEntries(search.entries());
    const parsed = practiceHistoryQuery.safeParse({ ...query, classroom: (await params).id });
    if (Object.keys(query).length !== search.size || search.has("classroom") || !parsed.success) {
      return examResponse({ error: "Invalid practice history request." }, 400);
    }
    const db = getDatabaseAdapter();
    const data = db instanceof PostgresDatabaseAdapter
      ? await db.withExamStudentTransaction(tx => sharedPracticeHistory(tx, teacher.uid, parsed.data))
      : await getLocalSharedPracticeHistory(teacher, parsed.data);
    return examResponse(data);
  } catch (error) {
    if (error instanceof AuthError) return examResponse({ error: error.message }, error.statusCode);
    return examResponse({ error: "Could not load shared practice history." }, 500);
  }
}
