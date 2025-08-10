import './globals.css'
import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import { Providers } from '@/components/providers'
import { Toaster } from '@/components/ui/toaster'

const inter = Inter({ subsets: ['latin'] })

export const metadata: Metadata = {
  title: 'Writesonic Clone - AI Content Generation Platform',
  description: 'Create amazing content with AI-powered writing assistance, templates, and collaboration tools.',
  keywords: ['AI writing', 'content generation', 'copywriting', 'templates', 'collaboration'],
  authors: [{ name: 'Writesonic Clone Team' }],
  openGraph: {
    title: 'Writesonic Clone - AI Content Generation Platform',
    description: 'Create amazing content with AI-powered writing assistance',
    type: 'website',
    locale: 'en_US',
    siteName: 'Writesonic Clone',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Writesonic Clone - AI Content Generation Platform',
    description: 'Create amazing content with AI-powered writing assistance',
  },
  robots: {
    index: true,
    follow: true,
  },
  viewport: {
    width: 'device-width',
    initialScale: 1,
    maximumScale: 1,
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={inter.className}>
        <Providers>
          <div className="min-h-screen bg-background">
            {children}
          </div>
          <Toaster />
        </Providers>
      </body>
    </html>
  )
}
