import type {Metadata} from "next";
import {Geist} from "next/font/google";
import "./globals.css";

const geist = Geist({subsets: ["latin"], variable: "--font-geist", display: "swap"});

export const metadata: Metadata = {
  title: "RebalanceX",
  description: "Your liquidity mandate. A market of keepers. Onchain execution.",
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="en" className={geist.variable}>
      <body className="min-h-screen font-sans text-body-md">{children}</body>
    </html>
  );
}
