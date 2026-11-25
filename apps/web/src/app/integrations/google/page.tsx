'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { api } from '../../../lib/api';

const MEDIA_PAGE = '/app?view=org-control&subview=media';

/**
 * Google sends the admin back here (via /api/google/callback) after the consent screen. Finishing the connect
 * here, as the signed-in user, is what ties the Google grant to the person who started it.
 */
export default function GoogleConnectPage() {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false); // strict mode runs effects twice; the code can only be used once

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const denied = params.get('error');
    window.history.replaceState(null, '', window.location.pathname); // a refresh must not replay the code

    if (denied || !code || !state) {
      setError(denied === 'access_denied' ? 'Google Drive access was not granted.' : 'Google sign-in failed.');
      return;
    }
    api
      .post('/api/google/finish', { code, state })
      .then(() => window.location.replace(MEDIA_PAGE))
      .catch((err) => setError(err.response?.data?.error || 'Could not connect Google Drive.'));
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--theme-bg-app)] p-4">
      {error ? (
        <div className="flex flex-col items-center gap-3 text-center text-[var(--theme-text-muted)]">
          <AlertTriangle size={28} />
          <p className="text-sm">{error}</p>
          <a href={MEDIA_PAGE} className="text-sm font-semibold underline text-[var(--theme-text)]">
            Back to Orbit
          </a>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm text-[var(--theme-text-muted)]">
          <Loader2 size={18} className="animate-spin" />
          Connecting Google Drive…
        </div>
      )}
    </div>
  );
}
