"use client";

import React, { useState, useMemo, useEffect } from "react";
import DOMPurify from "dompurify";
import { Image as ImageIcon, ShieldCheck } from "lucide-react";

interface SandboxedMailViewerProps {
  htmlContent?: string | null;
  textContent?: string | null;
}

function detectIsDarkSurface(): boolean {
  if (typeof window === "undefined") return false;
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const bg =
    styles.getPropertyValue("--theme-bg-surface").trim() ||
    styles.getPropertyValue("--theme-bg-app").trim() ||
    getComputedStyle(document.body).backgroundColor;

  const parseBrightness = (color: string): number | null => {
    const c = color.trim();
    const rgb = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (rgb) {
      return (Number(rgb[1]) * 299 + Number(rgb[2]) * 587 + Number(rgb[3]) * 114) / 1000;
    }
    const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      let h = hex[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      return (r * 299 + g * 587 + b * 114) / 1000;
    }
    return null;
  };

  const b = parseBrightness(bg);
  if (b !== null) return b < 140;
  return root.classList.contains("dark") && !root.classList.contains("light");
}

export const SandboxedMailViewer: React.FC<SandboxedMailViewerProps> = ({
  htmlContent,
  textContent,
}) => {
  const [loadRemoteImages, setLoadRemoteImages] = useState(false);
  const [isDark, setIsDark] = useState(false);

  useEffect(() => {
    const update = () => setIsDark(detectIsDarkSurface());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    return () => observer.disconnect();
  }, []);

  // Check if content has remote images
  const hasRemoteImages = useMemo(() => {
    if (!htmlContent) return false;
    return /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.test(htmlContent);
  }, [htmlContent]);

  // Sanitize and transform HTML
  const sanitizedSrcDoc = useMemo(() => {
    const textColor = isDark ? "#e2e8f0" : "#111827";
    const mutedColor = isDark ? "#9ca3af" : "#4b5563";
    const linkColor = isDark ? "#60a5fa" : "#0d9488";
    const codeBg = isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(15, 23, 42, 0.06)";
    const quoteBorder = isDark ? "#4b5563" : "#cbd5e1";

    if (htmlContent) {
      let processed = htmlContent;

      if (!loadRemoteImages) {
        // Replace external image sources with placeholder
        processed = processed.replace(
          /<img([^>]+)src=["'](https?:\/\/[^"']+)["']([^>]*)>/gi,
          '<img$1data-original-src="$2" src="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'100\' height=\'30\' viewBox=\'0 0 100 30\'%3E%3Crect width=\'100\' height=\'30\' fill=\'%23e2e8f0\' rx=\'4\'/%3E%3Ctext x=\'50%25\' y=\'50%25\' dominant-baseline=\'middle\' text-anchor=\'middle\' fill=\'%23475569\' font-size=\'10\'%3EImage blocked%3C/text%3E%3C/svg%3E"$3>'
        );
      }

      const cleanHtml = DOMPurify.sanitize(processed, {
        ADD_TAGS: ["style"],
        ADD_ATTR: ["target", "data-original-src"],
        FORBID_TAGS: ["script", "iframe", "object", "embed", "form"],
      });

      return `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <base target="_blank" />
            <style>
              body {
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                font-size: 14px;
                line-height: 1.6;
                color: ${textColor};
                background-color: transparent;
                margin: 0;
                padding: 16px 24px;
                word-break: break-word;
              }
              a { color: ${linkColor}; text-decoration: underline; }
              img { max-width: 100%; height: auto; }
              table { max-width: 100% !important; }
              pre, code {
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                background-color: ${codeBg};
                border-radius: 4px;
                padding: 2px 5px;
              }
              blockquote {
                border-left: 3px solid ${quoteBorder};
                margin: 0 0 16px 0;
                padding-left: 12px;
                color: ${mutedColor};
              }
            </style>
          </head>
          <body>${cleanHtml}</body>
        </html>
      `;
    }

    // Plain text fallback
    const escapedText = (textContent || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br />");

    return `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
              font-size: 14px;
              line-height: 1.6;
              color: ${textColor};
              background-color: transparent;
              margin: 0;
              padding: 16px 24px;
              white-space: pre-wrap;
              word-break: break-word;
            }
          </style>
        </head>
        <body>${escapedText}</body>
      </html>
    `;
  }, [htmlContent, textContent, loadRemoteImages, isDark]);

  return (
    <div className="flex flex-col h-full w-full">
      {hasRemoteImages && !loadRemoteImages && (
        <div className="flex items-center justify-between px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-700 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <ImageIcon size={14} className="text-amber-500" />
            <span>Remote images are blocked to protect your privacy.</span>
          </div>
          <button
            onClick={() => setLoadRemoteImages(true)}
            className="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 rounded font-medium transition"
          >
            Load Images
          </button>
        </div>
      )}

      {hasRemoteImages && loadRemoteImages && (
        <div className="flex items-center gap-1.5 px-4 py-1.5 bg-emerald-500/10 border-b border-emerald-500/20 text-[11px] text-emerald-600 dark:text-emerald-400">
          <ShieldCheck size={13} />
          <span>Remote images loaded</span>
        </div>
      )}

      <iframe
        srcDoc={sanitizedSrcDoc}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        title="Email content"
        className="w-full flex-1 border-0 bg-transparent min-h-[400px]"
      />
    </div>
  );
};
