import type { Metadata } from "next";
import { buildPublicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPublicPageMetadata({
  title: "Create Account",
  description: "Create a free UniTest Student or Teacher account for personalized practice assessments, smart grading feedback, and classroom tools.",
  pathname: "/signup",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
