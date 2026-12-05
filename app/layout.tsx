import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BearPlan — Finals, in focus",
  description: "A source-aware study workspace for Berkeley Fall 2026 finals. Review your courses, set your rhythm, and study with a plan.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
