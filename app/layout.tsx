import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { pickLocale } from "@/lib/i18n/pick";
import "./globals.css";

export const metadata: Metadata = {
  title: "Subsuelo",
  description: "La disquería de lo que no suena en la radio. Discos de nicho, cada uno con su porqué.",
  icons: { icon: "/icon.svg" },
  openGraph: {
    title: "Subsuelo",
    description: "La disquería de lo que no suena en la radio.",
    type: "website",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#d6c3a1" },
    { media: "(prefers-color-scheme: dark)", color: "#1d1712" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = pickLocale((await cookies()).get("subsuelo_locale")?.value, (await headers()).get("accept-language"));
  return (
    <html lang={locale}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Anton&family=Instrument+Sans:ital,wght@0,400;0,500;0,600;1,400&family=JetBrains+Mono:wght@400;500&display=swap"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
