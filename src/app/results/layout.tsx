import type { Metadata } from "next";
import { buildPrivateRouteMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPrivateRouteMetadata({
  title: "Assessment Results & Feedback",
  description: "Review question-by-question rubric feedback, strengths, learning gaps, and study recommendations.",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
