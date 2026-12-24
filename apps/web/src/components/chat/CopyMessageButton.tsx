import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from '@/components/ui/icons';

/** Message toolbar button: copies the whole message text, then shows a tick for a moment. */
export const CopyMessageButton: React.FC<{ text: string; size?: number; title?: string }> = ({ text, size = 14, title = 'Copy message' }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API unavailable (insecure origin): fall back to a hidden textarea
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? 'Copied' : title}
      className="p-1 text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-bg-surface-hover)] rounded transition"
    >
      {copied ? <Check size={size} style={{ color: 'var(--theme-primary)' }} /> : <Copy size={size} />}
    </button>
  );
};
