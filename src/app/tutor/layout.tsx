import type { Metadata } from "next";
import { buildPrivateRouteMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPrivateRouteMetadata({
  title: "AI Learning Tutor",
  description: "Ask questions for step-by-step hints, mistake diagnostics, and concept explanations.",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
