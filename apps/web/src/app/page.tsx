import type { Metadata } from 'next';
import { HomeView } from '@/components/marketing/HomeView';

export const metadata: Metadata = {
  title: 'ZeroOrbits - All-in-One Team Collaboration Workspace',
  description:
    'Chat channels, interactive whiteboard canvas, project ticket tracking, rich collaborative documents, team availability, and calling — unified in one beautiful workspace.',
  openGraph: {
    title: 'ZeroOrbits - All-in-One Team Collaboration Workspace',
    description:
      'Chat channels, interactive whiteboard canvas, project ticket tracking, rich collaborative documents, team availability, and calling — unified in one beautiful workspace.',
    url: 'https://zerorbits.com',
  },
};

export default function Page() {
  return <HomeView />;
}
