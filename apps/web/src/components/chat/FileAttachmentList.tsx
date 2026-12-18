"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Attachment } from "@orbit/types";
import {
  FileText,
  FileCode,
  FileSpreadsheet,
  FileArchive,
  Film,
  Music,
  Download,
  ExternalLink,
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
  File,
  PriorityUp,
  ChevronLeft,
  ChevronRight,
} from "@/components/ui/icons";
import { downloadHref, fileHref } from "@/lib/fileUrls";
import { FilePreviewModal } from "./FilePreviewModal";
import { VoiceMessagePlayer } from "./VoiceMessagePlayer";

const fileTypeLabel = (fileName: string, category: string) => {
  const ext = fileName.includes(".")
    ? fileName.split(".").pop()!.toUpperCase()
    : "";
  return ext && ext.length <= 5
    ? ext
    : category === "other"
      ? "File"
      : category.toUpperCase();
};

interface FileAttachmentListProps {
  attachments?: Attachment[];
  isThreadView?: boolean;
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function getFileCategory(
  fileType: string,
  fileName: string,
):
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "doc"
  | "sheet"
  | "archive"
  | "code"
  | "other" {
  const mime = (fileType || "").toLowerCase();
  const ext = fileName
    ? fileName.substring(fileName.lastIndexOf(".")).toLowerCase()
    : "";

  if (
    mime.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"].includes(ext)
  ) {
    return "image";
  }
  if (
    mime.startsWith("video/") ||
    [".mp4", ".webm", ".ogg", ".mov", ".m4v", ".avi", ".mkv"].includes(ext)
  ) {
    return "video";
  }
  if (
    mime.startsWith("audio/") ||
    [".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac"].includes(ext)
  ) {
    return "audio";
  }
  if (mime === "application/pdf" || ext === ".pdf") {
    return "pdf";
  }
  if (
    mime.includes("spreadsheet") ||
    mime.includes("excel") ||
    [".xls", ".xlsx", ".csv"].includes(ext)
  ) {
    return "sheet";
  }
  if (
    mime.includes("word") ||
    mime.includes("document") ||
    mime.includes("presentation") ||
    [".doc", ".docx", ".ppt", ".pptx", ".txt", ".rtf"].includes(ext)
  ) {
    return "doc";
  }
  if (
    mime.includes("zip") ||
    mime.includes("tar") ||
    mime.includes("compressed") ||
    [".zip", ".tar", ".gz", ".tgz", ".rar", ".7z"].includes(ext)
  ) {
    return "archive";
  }
  if (
    mime.includes("json") ||
    mime.includes("javascript") ||
    mime.includes("typescript") ||
    [
      ".js",
      ".jsx",
      ".ts",
      ".tsx",
      ".py",
      ".java",
      ".c",
      ".cpp",
      ".cs",
      ".go",
      ".rs",
      ".php",
      ".rb",
      ".sh",
      ".html",
      ".css",
      ".json",
      ".yaml",
      ".yml",
      ".sql",
    ].includes(ext)
  ) {
    return "code";
  }

  return "other";
}

export const FileAttachmentList: React.FC<FileAttachmentListProps> = ({
  attachments,
}) => {
  const [lightboxImage, setLightboxImage] = useState<Attachment | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [previewFile, setPreviewFile] = useState<Attachment | null>(null);

  const [failedImageIds, setFailedImageIds] = useState<Record<string, boolean>>(
    {},
  );

  const activeAttachments = (attachments ?? []).filter((a) => !a.isDeleted);

  // A voice message is always shown by the voice player, whatever its file is called.
  const images = activeAttachments.filter(
    (a) =>
      !a.isVoiceMessage &&
      getFileCategory(a.fileType, a.fileName) === "image" &&
      !failedImageIds[a.id],
  );
  const nonImages = activeAttachments.filter(
    (a) =>
      a.isVoiceMessage ||
      getFileCategory(a.fileType, a.fileName) !== "image" ||
      failedImageIds[a.id],
  );

  const lightboxIndex = lightboxImage
    ? images.findIndex((i) => i.id === lightboxImage.id)
    : -1;
  const hasMultiple = images.length > 1 && lightboxIndex >= 0;

  const stepLightbox = useCallback(
    (delta: number) => {
      if (images.length < 2 || lightboxIndex < 0) return;
      const next =
        images[(lightboxIndex + delta + images.length) % images.length];
      setLightboxImage(next);
      setZoomLevel(1);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [images.map((i) => i.id).join("|"), lightboxIndex],
  );

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") stepLightbox(-1);
      else if (e.key === "ArrowRight") stepLightbox(1);
      else if (e.key === "Escape") setLightboxImage(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxImage, stepLightbox]);

  if (activeAttachments.length === 0) return null;

  const getFullFileUrl = fileHref;
  const getDownloadUrl = (file: Attachment) => downloadHref(file.fileUrl);

  const renderFileIcon = (category: string) => {
    switch (category) {
      case "pdf":
        return (
          <div className="w-9 h-9 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-600 dark:text-red-400">
            <FileText size={18} />
          </div>
        );
      case "doc":
        return (
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-600 dark:text-blue-400">
            <FileText size={18} />
          </div>
        );
      case "sheet":
        return (
          <div className="w-9 h-9 rounded-lg bg-green-500/15 border border-green-500/30 flex items-center justify-center text-green-600 dark:text-green-400">
            <FileSpreadsheet size={18} />
          </div>
        );
      case "archive":
        return (
          <div className="w-9 h-9 rounded-lg bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-600 dark:text-purple-400">
            <FileArchive size={18} />
          </div>
        );
      case "code":
        return (
          <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
            <FileCode size={18} />
          </div>
        );
      case "video":
        return (
          <div className="w-9 h-9 rounded-lg bg-pink-500/15 border border-pink-500/30 flex items-center justify-center text-pink-600 dark:text-pink-400">
            <Film size={18} />
          </div>
        );
      case "audio":
        return (
          <div className="w-9 h-9 rounded-lg bg-yellow-500/15 border border-yellow-500/30 flex items-center justify-center text-yellow-600 dark:text-yellow-400">
            <Music size={18} />
          </div>
        );
      default:
        return (
          <div className="w-9 h-9 rounded-lg bg-gray-500/15 border border-gray-500/30 flex items-center justify-center text-[var(--theme-text-muted)]">
            <File size={18} />
          </div>
        );
    }
  };

  return (
    <div className="flex flex-col gap-2 mt-2">
      {/* 1. Image Gallery / Lightbox Thumbnails */}
      {images.length > 0 && (
        <div
          className={`grid gap-2 ${
            images.length === 1
              ? "grid-cols-1 max-w-md"
              : images.length === 2
                ? "grid-cols-2 max-w-lg"
                : "grid-cols-2 sm:grid-cols-3 max-w-xl"
          }`}
        >
          {images.map((img) => (
            <div
              key={img.id}
              className="relative group rounded-xl overflow-hidden border border-[var(--theme-border)] bg-[var(--theme-bg-app)] shadow-md transition hover:border-slack-green cursor-pointer"
              onClick={() => {
                setLightboxImage(img);
                setZoomLevel(1);
              }}
            >
              {/* Image Preview */}
              <div className="relative aspect-video max-h-64 flex items-center justify-center bg-[var(--theme-bg-app)] overflow-hidden">
                <img
                  src={getFullFileUrl(img.fileUrl)}
                  alt={img.fileName}
                  className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                  loading="lazy"
                  onError={() => {
                    setFailedImageIds((prev) => ({ ...prev, [img.id]: true }));
                  }}
                />
              </div>

              {/* Hover Overlay info & quick actions */}
              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-between p-2">
                <div className="flex items-center justify-end gap-1">
                  <a
                    href={getDownloadUrl(img)}
                    download={img.fileName}
                    onClick={(e) => e.stopPropagation()}
                    title="Download Image"
                    className="p-1.5 bg-black/60 hover:bg-black/90 text-white rounded-lg backdrop-blur transition"
                  >
                    <Download size={14} />
                  </a>
                </div>

                <div className="flex items-center justify-between text-[11px] text-[var(--theme-text)]">
                  <span
                    className="truncate max-w-[150px] font-medium"
                    title={img.fileName}
                  >
                    {img.fileName}
                  </span>
                  <span className="text-[var(--theme-text-muted)] font-mono text-[10px]">
                    {formatFileSize(img.fileSize)}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 2a. Voice messages */}
      {nonImages
        .filter((a) => a.isVoiceMessage)
        .map((voice) => (
          <VoiceMessagePlayer
            key={voice.id}
            src={voice.fileUrl}
            durationMs={voice.durationMs ?? 0}
            waveform={voice.waveform}
            trailing={
              <a
                href={getDownloadUrl(voice)}
                download={voice.fileName}
                title="Download voice message"
                aria-label="Download voice message"
                className="shrink-0 -mr-1 p-1.5 text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-bg-surface-hover)] rounded-lg transition"
              >
                <Download size={14} />
              </a>
            }
          />
        ))}

      {/* 2. Audio & Video Player Cards */}
      {nonImages
        .filter(
          (a) =>
            !a.isVoiceMessage &&
            ["video", "audio"].includes(
              getFileCategory(a.fileType, a.fileName),
            ),
        )
        .map((media) => {
          const category = getFileCategory(media.fileType, media.fileName);
          return (
            <div
              key={media.id}
              className="max-w-md bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-xl overflow-hidden shadow-lg p-3"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2 truncate">
                  {renderFileIcon(category)}
                  <div className="flex flex-col truncate">
                    <span
                      className="text-xs font-semibold text-[var(--theme-text)] truncate"
                      title={media.fileName}
                    >
                      {media.fileName}
                    </span>
                    <span className="text-[10px] text-[var(--theme-text-muted)] font-mono">
                      {formatFileSize(media.fileSize)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <a
                    href={getDownloadUrl(media)}
                    download={media.fileName}
                    title="Download media"
                    className="p-1.5 text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-bg-surface-hover)] rounded-lg transition"
                  >
                    <Download size={14} />
                  </a>
                </div>
              </div>

              {category === "video" ? (
                <video
                  controls
                  src={getFullFileUrl(media.fileUrl)}
                  className="w-full max-h-60 rounded-lg bg-black"
                />
              ) : (
                <audio
                  controls
                  src={getFullFileUrl(media.fileUrl)}
                  className="w-full h-10 mt-1"
                />
              )}
            </div>
          );
        })}

      {/* 3. Document, Archive, Code & Generic File Cards: click to preview (FilePreviewModal) */}
      {nonImages
        .filter(
          (a) =>
            !a.isVoiceMessage &&
            !["video", "audio"].includes(
              getFileCategory(a.fileType, a.fileName),
            ),
        )
        .map((file) => {
          const category = getFileCategory(file.fileType, file.fileName);
          return (
            <div
              key={file.id}
              role="button"
              tabIndex={0}
              title={`Preview ${file.fileName}`}
              onClick={() => setPreviewFile(file)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setPreviewFile(file);
                }
              }}
              className="flex items-center gap-[10px] w-[300px] max-w-full p-[10px] rounded-[10px] border transition group cursor-pointer hover:border-slack-green"
              style={{
                backgroundColor: "var(--theme-bg-app)",
                borderColor: "var(--theme-border)",
              }}
            >
              <span
                className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: "var(--theme-bg-surface)",
                  color: "var(--theme-text-muted)",
                }}
              >
                {category === "sheet" ? (
                  <FileSpreadsheet size={18} />
                ) : category === "archive" ? (
                  <FileArchive size={18} />
                ) : category === "code" ? (
                  <FileCode size={18} />
                ) : (
                  <FileText size={18} />
                )}
              </span>
              <div className="flex flex-col min-w-0 flex-1">
                <span
                  className="text-[13px] font-semibold truncate"
                  style={{ color: "var(--theme-text)" }}
                  title={file.fileName}
                >
                  {file.fileName}
                </span>
                <span
                  className="text-xs truncate"
                  style={{ color: "var(--theme-text-muted)" }}
                >
                  {fileTypeLabel(file.fileName, category)} ·{" "}
                  {formatFileSize(file.fileSize)}
                </span>
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                <a
                  href={getDownloadUrl(file)}
                  download={file.fileName}
                  onClick={(e) => e.stopPropagation()}
                  title="Download file"
                  className="p-1 rounded-md transition opacity-0 group-hover:opacity-100 hover:bg-[var(--theme-fill-hover)]"
                  style={{ color: "var(--theme-text-muted)" }}
                >
                  <Download size={14} />
                </a>
                <a
                  href={getFullFileUrl(file.fileUrl)}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  title="Open in new tab"
                  className="p-0.5 rounded-md transition hover:bg-[var(--theme-fill-hover)]"
                  style={{ color: "var(--theme-text-muted)" }}
                >
                  <PriorityUp size={16} />
                </a>
              </div>
            </div>
          );
        })}

      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
      />

      {/* 4. Interactive Image Lightbox Modal */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md flex flex-col items-center justify-between p-4 animate-in fade-in duration-150 text-white"
          onClick={() => setLightboxImage(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setLightboxImage(null);
          }}
          tabIndex={0}
        >
          {/* Top Bar */}
          <div
            className="w-full flex items-center justify-between text-white z-10"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col">
              <span className="font-bold text-sm truncate max-w-md text-white drop-shadow-sm">
                {lightboxImage.fileName}
              </span>
              <span className="text-xs text-neutral-300 font-mono">
                {hasMultiple && `${lightboxIndex + 1} / ${images.length} · `}
                {formatFileSize(lightboxImage.fileSize)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => setZoomLevel((z) => Math.max(0.5, z - 0.25))}
                title="Zoom Out"
                className="p-2 text-neutral-200 hover:text-white hover:bg-white/10 rounded-xl transition"
              >
                <ZoomOut size={18} />
              </button>
              <span className="text-xs font-mono text-neutral-200">
                {Math.round(zoomLevel * 100)}%
              </span>
              <button
                onClick={() => setZoomLevel((z) => Math.min(3, z + 0.25))}
                title="Zoom In"
                className="p-2 text-neutral-200 hover:text-white hover:bg-white/10 rounded-xl transition"
              >
                <ZoomIn size={18} />
              </button>
              <button
                onClick={() => setZoomLevel(1)}
                title="Reset Zoom"
                className="p-2 text-neutral-200 hover:text-white hover:bg-white/10 rounded-xl transition"
              >
                <Maximize2 size={18} />
              </button>

              <span className="w-px h-6 bg-white/20 mx-1" />

              <a
                href={getDownloadUrl(lightboxImage)}
                download={lightboxImage.fileName}
                title="Download"
                className="p-2 bg-slack-green hover:bg-slack-green/90 text-white rounded-xl transition flex items-center gap-1.5 text-xs font-semibold shadow-sm"
              >
                <Download size={16} />
                <span>Download</span>
              </a>

              <button
                onClick={() => setLightboxImage(null)}
                title="Close (Esc)"
                className="p-2 text-neutral-300 hover:text-white hover:bg-white/10 rounded-xl transition"
              >
                <X size={20} />
              </button>
            </div>
          </div>

          {/* Centered Zoomable Image */}
          <div
            className="flex-1 flex items-center justify-center overflow-auto w-full p-4"
            onClick={(e) => e.stopPropagation()}
          >
            {hasMultiple && (
              <button
                onClick={() => stepLightbox(-1)}
                title="Previous (←)"
                aria-label="Previous image"
                className="fixed left-4 top-1/2 -translate-y-1/2 p-3 bg-black/50 hover:bg-black/80 text-white rounded-full transition z-10"
              >
                <ChevronLeft size={24} />
              </button>
            )}
            <img
              key={lightboxImage.id}
              src={getFullFileUrl(lightboxImage.fileUrl)}
              alt={lightboxImage.fileName}
              style={{
                transform: `scale(${zoomLevel})`,
                transition: "transform 0.15s ease-out",
              }}
              className="max-h-[80vh] max-w-[90vw] object-contain rounded-lg shadow-2xl select-none"
            />
            {hasMultiple && (
              <button
                onClick={() => stepLightbox(1)}
                title="Next (→)"
                aria-label="Next image"
                className="fixed right-4 top-1/2 -translate-y-1/2 p-3 bg-black/50 hover:bg-black/80 text-white rounded-full transition z-10"
              >
                <ChevronRight size={24} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
