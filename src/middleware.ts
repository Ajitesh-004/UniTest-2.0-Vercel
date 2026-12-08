import { NextResponse, type NextRequest } from "next/server";
import { examPublicationEnabled } from "@/lib/exams/publication-gate";

export function middleware(request: NextRequest) {
  if (examPublicationEnabled(request.url)) return NextResponse.next();
  return new NextResponse(null, { status: 404, headers: {
    "Cache-Control": "private, no-store, no-transform",
    "Vercel-CDN-Cache-Control": "no-store",
  } });
}

export const config = { matcher: "/assigned-exams/:path*" };
