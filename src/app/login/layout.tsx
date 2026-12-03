import type { Metadata } from "next";
import { buildPublicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPublicPageMetadata({
  title: "Sign In",
  description: "Sign in to your UniTest Student or Teacher workspace to access practice assessments, concept mastery analytics, and classrooms.",
  pathname: "/login",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
