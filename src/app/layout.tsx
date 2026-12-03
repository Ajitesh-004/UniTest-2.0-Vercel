import type { Metadata, Viewport } from "next";
import "katex/dist/katex.min.css";
import "./globals.css";
import { PersistentWorkspaceShell } from "@/components/layout/AppShell";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { ToastProvider } from "@/components/providers/ToastProvider";
import { WorkspaceProvider } from "@/components/providers/WorkspaceProvider";
import { PwaProvider } from "@/components/pwa/PwaProvider";
import {
  resolvePublicOrigin,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
} from "@/lib/seo";

const publicOrigin = resolvePublicOrigin();

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#070d1f" },
  ],
};

export const metadata: Metadata = {
  ...(publicOrigin ? { metadataBase: new URL(publicOrigin) } : {}),
  applicationName: SITE_NAME,
  title: {
    default: SITE_TITLE,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  manifest: "/manifest.webmanifest",
  ...(publicOrigin
    ? {
        alternates: {
          canonical: `${publicOrigin}/`,
        },
      }
    : {}),
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [
      {
        url: "/apple-touch-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
    shortcut: ["/favicon.ico"],
  },
  appleWebApp: {
    capable: true,
    title: SITE_NAME,
    statusBarStyle: "black-translucent",
  },
  formatDetection: {
    telephone: false,
  },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    ...(publicOrigin ? { url: `${publicOrigin}/` } : {}),
    images: [
      {
        url: publicOrigin ? `${publicOrigin}/og-image.png` : "/og-image.png",
        width: 1200,
        height: 630,
        alt: "UniTest — Intelligent Assessment. Personalized Learning.",
        type: "image/png",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [publicOrigin ? `${publicOrigin}/og-image.png` : "/og-image.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="antialiased selection:bg-indigo-500/25">
        <ThemeProvider>
          <PwaProvider>
            <ToastProvider>
              <AuthProvider>
                <WorkspaceProvider>
                  <PersistentWorkspaceShell>{children}</PersistentWorkspaceShell>
                </WorkspaceProvider>
              </AuthProvider>
            </ToastProvider>
          </PwaProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
