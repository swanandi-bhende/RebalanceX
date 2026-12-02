import type {Metadata} from "next";
import {Geist} from "next/font/google";

import {SiteFooter} from "@/components/layout/SiteFooter";
import {SiteNav} from "@/components/layout/SiteNav";
import {WalletNetworkGuide} from "@/components/onboarding/WalletNetworkGuide";
import {NetworkNotice} from "@/components/wallet/NetworkNotice";

import "./globals.css";
import {Providers} from "./providers";

const geist = Geist({subsets: ["latin"], variable: "--font-geist", display: "swap"});

export const metadata: Metadata = {
  title: "RebalanceX — liquidity mandates, settled by competition",
  description:
    "LPs set a mandate, independent keepers compete to propose the next tick range, and a Uniswap v4 hook enforces the selected plan.",
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html lang="en" className={geist.variable}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200"
        />
      </head>
      <body className="flex min-h-screen flex-col font-sans text-body-md antialiased">
        <Providers>
          <SiteNav />
          <NetworkNotice />
          <div className="mx-auto w-full max-w-page px-5 pt-[88px] sm:px-8">
            <WalletNetworkGuide />
          </div>
          <main className="flex-grow pb-16 pt-8">{children}</main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
