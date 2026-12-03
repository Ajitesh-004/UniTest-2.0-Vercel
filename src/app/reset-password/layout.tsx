import type { Metadata } from "next";
import { buildPrivateRouteMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPrivateRouteMetadata({
  title: "Set New Password",
  description: "Set a new password for your UniTest account.",
});

export default function SegmentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
