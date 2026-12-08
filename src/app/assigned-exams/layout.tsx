import type { Metadata } from "next";
import { buildPrivateRouteMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = buildPrivateRouteMetadata({
  title: "Assigned Assessment",
  description: "Review an assigned assessment and open your examination attempt.",
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
