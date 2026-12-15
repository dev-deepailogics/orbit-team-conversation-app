'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Attachment } from '@orbit/types';
import {
  Download,
  ExternalLink,
  File,
  FileCode,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Music,
  X,
} from '@/components/ui/icons';
import { downloadHref, fileHref } from '@/lib/fileUrls';

type Viewer = 'image' | 'video' | 'audio' | 'pdf' | 'docx' | 'sheet' | 'text' | 'none';

const MB = 1024 * 1024;
// Past these the preview offers the download instead. They're file sizes, so they guard what each viewer actually does:
// PDF: the browser's viewer renders page by page, only the download costs; capped at the upload limit
//      (UPLOAD_LIMITS.maxBytes in @orbit/types).
// Word: docx-preview lays out the whole document at once on the main thread. Size is mostly embedded images (cheap);
//      long text is what's slow, and 100 MB of .docx is rarely that.
// Sheet: compressed XML that unpacks to ~10x; only MAX_SHEET_ROWS rows per sheet are read, but the archive still is.
// Text: never refused; only the first TEXT_PREVIEW_BYTES are fetched and shown.
// Image/video/audio play straight from the file URL (the browser streams them), so they have no limit.
const MAX_BYTES: Record<Viewer, number> = {
  image: Infinity,
  video: Infinity,
  audio: Infinity,
  pdf: 500 * MB,
  docx: 100 * MB,
  sheet: 50 * MB,
  text: Infinity,
  none: 0,
};
const STREAMED: Viewer[] = ['image', 'video', 'audio'];
// A spreadsheet with tens of thousands of rows would freeze the page as one table.
const MAX_SHEET_ROWS = 1000;
// Browsers lag on a single block of text past ~10 MB.
const TEXT_PREVIEW_BYTES = 5 * MB;

const ext = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

const TEXT_EXT = new Set([
  'txt', 'md', 'log', 'json', 'xml', 'yml', 'yaml', 'ini', 'toml', 'js', 'jsx', 'ts', 'tsx', 'py', 'rb', 'go', 'rs',
  'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'sh', 'sql', 'css', 'html',
]);

/** Which in-app viewer a file gets. Old binary .doc/.ppt and PowerPoint have none (no reliable browser renderer). */
export function previewViewer(file: Pick<Attachment, 'fileName' | 'fileType'>): Viewer {
  const e = ext(file.fileName);
  const mime = (file.fileType || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf' || e === 'pdf') return 'pdf';
  if (e === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (['xlsx', 'xlsm', 'xls', 'ods', 'csv', 'tsv'].includes(e) || /spreadsheet|ms-excel|csv/.test(mime)) return 'sheet';
  if (mime.startsWith('text/') || /json|xml|javascript|yaml/.test(mime) || TEXT_EXT.has(e)) return 'text';
  return 'none';
}

interface Props {
  file: Attachment | null;
  onClose: () => void;
}

/**
 * Slack-style file preview for the web app: images, video and audio from the file URL; PDF in the browser's own viewer, Word (.docx) with docx-preview,
 * spreadsheets/CSV with SheetJS, text and code as-is. The file is fetched with the sign-in cookie and shown from a blob:
 * URL, so it works when the API is on another origin (its X-Frame-Options would block an iframe of the API URL).
 */
export function FilePreviewModal({ file, onClose }: Props) {
  if (!file) return null;
  // On <body>: a transformed ancestor (e.g. an animated message row) would otherwise confine position: fixed.
  return createPortal(<PreviewDialog key={file.id} file={file} onClose={onClose} />, document.body);
}

type Load = { status: 'idle' | 'loading' | 'ready' | 'error'; blob?: Blob; error?: string };

function PreviewDialog({ file, onClose }: { file: Attachment; onClose: () => void }) {
  const viewer = previewViewer(file);
  const tooBig = viewer !== 'none' && file.fileSize > MAX_BYTES[viewer];
  const canPreview = viewer !== 'none' && !tooBig;
  const streamed = STREAMED.includes(viewer);
  const [load, setLoad] = useState<Load>({ status: canPreview && !streamed ? 'loading' : 'idle' });

  useEffect(() => {
    // Capture phase, and stop it there: Esc closes only the preview, not the dialog it was opened from (search, files).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  useEffect(() => {
    if (!canPreview || streamed) return;
    const abort = new AbortController();
    // Long text: ask for just the start (the server supports ranges); slice too, in case a full 200 comes back.
    const partial = viewer === 'text' && file.fileSize > TEXT_PREVIEW_BYTES;
    fetch(fileHref(file.fileUrl), {
      credentials: 'include',
      signal: abort.signal,
      headers: partial ? { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` } : undefined,
    })
      .then(async res => {
        if (res.status === 401) throw new Error('Your session expired. Sign in again to preview this file.');
        if (res.status === 403) throw new Error("You don't have access to this file.");
        if (!res.ok) throw new Error(`Couldn't load the file (HTTP ${res.status}).`);
        const blob = await res.blob();
        setLoad({ status: 'ready', blob: partial ? blob.slice(0, TEXT_PREVIEW_BYTES) : blob });
      })
      .catch((e: Error) => {
        if (abort.signal.aborted) return;
        setLoad({ status: 'error', error: e.message || "Couldn't load the file." });
      });
    return () => abort.abort();
  }, [canPreview, streamed, viewer, file.fileUrl, file.fileSize]);

  const label = ext(file.fileName).toUpperCase() || 'File';
  const Icon = {
    image: ImageIcon,
    video: Film,
    audio: Music,
    pdf: FileText,
    docx: FileText,
    sheet: FileSpreadsheet,
    text: FileCode,
    none: File,
  }[viewer];

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={e => {
        // React events bubble through portals to the message row: keep clicks in the dialog to itself.
        e.stopPropagation();
        onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${file.fileName}`}
    >
      <div
        className="flex h-full max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border shadow-2xl"
        style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b px-4 py-3" style={{ borderColor: 'var(--theme-border)' }}>
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: 'var(--theme-bg-app)', color: 'var(--theme-text-muted)' }}
          >
            <Icon size={18} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-semibold" style={{ color: 'var(--theme-text)' }} title={file.fileName}>
              {file.fileName}
            </span>
            <span className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>
              {label} · {formatBytes(file.fileSize)}
            </span>
          </div>
          <a
            href={downloadHref(file.fileUrl)}
            download={file.fileName}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition hover:opacity-90"
            style={{ backgroundColor: 'var(--theme-primary)', color: 'var(--theme-primary-text)' }}
          >
            <Download size={14} />
            Download
          </a>
          <a
            href={fileHref(file.fileUrl)}
            target="_blank"
            rel="noreferrer"
            title="Open in new tab"
            aria-label="Open in new tab"
            className="rounded-lg p-2 transition hover:bg-[var(--theme-fill-hover)]"
            style={{ color: 'var(--theme-text-muted)' }}
          >
            <ExternalLink size={16} />
          </a>
          <button
            onClick={onClose}
            title="Close (Esc)"
            aria-label="Close"
            className="rounded-lg p-2 transition hover:bg-[var(--theme-fill-hover)]"
            style={{ color: 'var(--theme-text-muted)' }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto" style={{ backgroundColor: 'var(--theme-bg-app)' }}>
          {viewer === 'image' ? (
            <div className="flex h-full min-h-[60vh] items-center justify-center p-4">
              <img src={fileHref(file.fileUrl)} alt={file.fileName} className="max-h-full max-w-full object-contain" />
            </div>
          ) : viewer === 'video' ? (
            <div className="flex h-full min-h-[60vh] items-center justify-center bg-black">
              <video src={fileHref(file.fileUrl)} controls autoPlay className="max-h-full max-w-full" />
            </div>
          ) : viewer === 'audio' ? (
            <Centered>
              <audio src={fileHref(file.fileUrl)} controls autoPlay className="w-full max-w-md" />
            </Centered>
          ) : !canPreview ? (
            <NoPreview
              file={file}
              reason={tooBig ? 'This file is too large to preview.' : 'No preview available for this type of file.'}
            />
          ) : load.status === 'error' ? (
            <NoPreview file={file} reason={load.error!} />
          ) : load.status !== 'ready' || !load.blob ? (
            <Centered>
              <Loader2 size={22} className="animate-spin" />
              <span className="text-sm">Loading preview…</span>
            </Centered>
          ) : viewer === 'pdf' ? (
            <PdfView blob={load.blob} title={file.fileName} />
          ) : viewer === 'docx' ? (
            <DocxView blob={load.blob} file={file} />
          ) : viewer === 'sheet' ? (
            <SheetView blob={load.blob} file={file} />
          ) : (
            <TextView blob={load.blob} truncated={file.fileSize > TEXT_PREVIEW_BYTES} />
          )}
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes: number) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${parseFloat((bytes / 1024 ** i).toFixed(1))} ${units[i]}`;
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="flex h-full min-h-[50vh] flex-col items-center justify-center gap-3 p-8 text-center"
      style={{ color: 'var(--theme-text-muted)' }}
    >
      {children}
    </div>
  );
}

function NoPreview({ file, reason }: { file: Attachment; reason: string }) {
  return (
    <Centered>
      <File size={40} />
      <p className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
        {reason}
      </p>
      <a
        href={downloadHref(file.fileUrl)}
        download={file.fileName}
        className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
        style={{ backgroundColor: 'var(--theme-primary)', color: 'var(--theme-primary-text)' }}
      >
        <Download size={14} />
        Download to open it
      </a>
    </Centered>
  );
}

// A blob: URL for the lifetime of the view.
function useObjectUrl(blob: Blob) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return url;
}

function PdfView({ blob, title }: { blob: Blob; title: string }) {
  // The browser only shows its PDF viewer for a PDF type (a mis-typed upload arrives as octet-stream).
  const pdf = useMemo(() => (blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' })), [blob]);
  const url = useObjectUrl(pdf);
  return <iframe src={url} title={title} className="block h-full min-h-[70vh] w-full border-0" />;
}

// docx-preview builds the page from the document's XML. A document is untrusted input, so drop anything that could run
// script: event-handler attributes and non-http(s) links (javascript: URLs). Embedded HTML chunks are not rendered.
function sanitize(root: HTMLElement) {
  root.querySelectorAll('script, iframe, object, embed').forEach(el => el.remove());
  root.querySelectorAll('*').forEach(el => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(attr.name);
      if ((name === 'href' || name === 'src' || name === 'xlink:href') && !/^(https?:|mailto:|#|blob:|data:image\/)/i.test(attr.value.trim())) {
        el.removeAttribute(attr.name);
      }
    }
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

function DocxView({ blob, file }: { blob: Blob; file: Attachment }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    let cancelled = false;
    // Loaded only when a Word file is opened, so the chat bundle doesn't carry it.
    import('docx-preview')
      .then(({ renderAsync }) =>
        renderAsync(blob, container, undefined, {
          className: 'docx',
          inWrapper: true,
          renderAltChunks: false,
          renderChanges: false,
          renderComments: false,
          useBase64URL: true,
        }),
      )
      .then(() => !cancelled && sanitize(container))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      container.innerHTML = '';
    };
  }, [blob]);

  if (failed) return <NoPreview file={file} reason="This Word document can't be previewed." />;
  return <div ref={ref} className="min-h-full" />;
}

type Sheet = { name: string; rows: unknown[][]; truncated: boolean };

function SheetView({ blob, file }: { blob: Blob; file: Attachment }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [active, setActive] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([import('xlsx'), blob.arrayBuffer()])
      .then(([XLSX, data]) => {
        const book = XLSX.read(data, { type: 'array', cellDates: true, sheetRows: MAX_SHEET_ROWS + 1 });
        const parsed = book.SheetNames.map(name => {
          const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: false, defval: '' });
          return { name, rows: rows.slice(0, MAX_SHEET_ROWS), truncated: rows.length > MAX_SHEET_ROWS };
        });
        if (!cancelled) setSheets(parsed);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [blob]);

  if (failed) return <NoPreview file={file} reason="This spreadsheet can't be previewed." />;
  if (!sheets) {
    return (
      <Centered>
        <Loader2 size={22} className="animate-spin" />
      </Centered>
    );
  }
  const sheet = sheets[active];
  const width = Math.max(1, ...(sheet?.rows.map(r => r.length) ?? [1]));

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        {!sheet || sheet.rows.length === 0 ? (
          <Centered>
            <span className="text-sm">This sheet is empty.</span>
          </Centered>
        ) : (
          <table className="border-collapse text-xs" style={{ color: 'var(--theme-text)' }}>
            <tbody>
              {sheet.rows.map((row, r) => (
                <tr key={r}>
                  <th
                    className="sticky left-0 border px-2 py-1 text-right font-normal"
                    style={{ borderColor: 'var(--theme-border)', backgroundColor: 'var(--theme-bg-surface)', color: 'var(--theme-text-muted)' }}
                  >
                    {r + 1}
                  </th>
                  {Array.from({ length: width }, (_, c) => (
                    <td
                      key={c}
                      className="max-w-[320px] truncate whitespace-nowrap border px-2 py-1"
                      style={{ borderColor: 'var(--theme-border)' }}
                    >
                      {String(row[c] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {sheet?.truncated && (
          <p className="p-3 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
            Showing the first {MAX_SHEET_ROWS} rows. Download the file to see everything.
          </p>
        )}
      </div>
      {sheets.length > 1 && (
        <div className="flex gap-1 overflow-x-auto border-t px-2 py-1.5" style={{ borderColor: 'var(--theme-border)' }}>
          {sheets.map((s, i) => (
            <button
              key={s.name}
              onClick={() => setActive(i)}
              className="whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition"
              style={{
                backgroundColor: i === active ? 'var(--theme-selected)' : 'transparent',
                color: i === active ? 'var(--theme-text)' : 'var(--theme-text-muted)',
              }}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TextView({ blob, truncated }: { blob: Blob; truncated: boolean }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    blob.text().then(t => !cancelled && setText(t));
    return () => {
      cancelled = true;
    };
  }, [blob]);
  if (text === null) return null;
  return (
    <>
      <pre className="whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed" style={{ color: 'var(--theme-text)' }}>
        {text}
      </pre>
      {truncated && (
        <p className="px-4 pb-4 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
          Showing the first {TEXT_PREVIEW_BYTES / MB} MB. Download the file to see the rest.
        </p>
      )}
    </>
  );
}
