import type { Metadata } from 'next';
import { TermsView } from '@/components/marketing/TermsView';

export const metadata: Metadata = {
  title: 'Terms of Service',
  description:
    'Terms of service, platform licensing guidelines, and managed cloud agreements for Zerorbits.',
  openGraph: {
    title: 'Terms of Service | Zerorbits',
    description:
      'Terms of service, platform licensing guidelines, and managed cloud agreements for Zerorbits.',
    url: 'https://zerorbits.com/terms',
  },
};

export default function Page() {
  return <TermsView />;
}
