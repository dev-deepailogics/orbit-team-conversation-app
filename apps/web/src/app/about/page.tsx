import type { Metadata } from 'next';
import { AboutView } from '@/components/marketing/AboutView';

export const metadata: Metadata = {
  title: 'About & Manifesto',
  description:
    'Why we built Zerorbits: Bringing data sovereignty, ultra-low latency, and modern design back to team communication.',
  openGraph: {
    title: 'About & Manifesto | Zerorbits',
    description:
      'Why we built Zerorbits: Bringing data sovereignty, ultra-low latency, and modern design back to team communication.',
    url: 'https://zerorbits.com/about',
  },
};

export default function Page() {
  return <AboutView />;
}
