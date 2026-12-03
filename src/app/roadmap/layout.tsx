import type { Metadata } from "next";
import { buildPrivateRouteMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPrivateRouteMetadata({
  title: "Personalized Learning Roadmap",
  description: "Follow prioritized study activities tailored to your recent assessment performance.",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
