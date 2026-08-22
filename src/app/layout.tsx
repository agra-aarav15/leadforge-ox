import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "LeadForge — Hunt · Reach · Close",
  description:
    "AI lead hunting across Maps, Search & websites — multi-channel outreach and a deal-closing inbox. Crafted by Aarav × ox-alpha.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">{children}</body>
    </html>
  );
}
