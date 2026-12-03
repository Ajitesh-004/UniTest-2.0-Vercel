import type { Metadata } from "next";
import { buildPrivateRouteMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPrivateRouteMetadata({
  title: "Active Assessment",
  description: "Complete your interactive practice assessment with written and image response support.",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
