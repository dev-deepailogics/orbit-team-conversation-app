import type { Metadata } from 'next';
import { TermsView } from '@/components/marketing/TermsView';

export const metadata: Metadata = {
  title: 'Terms of Service',
  description:
    'Terms of service, platform licensing guidelines, and managed cloud agreements for Orbit.',
  openGraph: {
    title: 'Terms of Service | ZeroOrbits',
    description:
      'Terms of service, platform licensing guidelines, and managed cloud agreements for Orbit.',
    url: 'https://zerorbits.com/terms',
  },
};

export default function Page() {
  return <TermsView />;
}
