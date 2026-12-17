"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  X,
  Send,
  Trash2,
  Paperclip,
  Maximize2,
  Minimize2,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  List,
  ListOrdered,
  Quote,
  Code,
  Link2,
  Smile,
  Image as ImageIcon,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Undo2,
  Redo2,
  RemoveFormatting,
  FileText,
  File as FileIcon,
  Type,
  Palette,
} from "lucide-react";
import { useMailStore } from "@/stores/mailStore";
import { api } from "@/lib/api";

interface AttachedFile {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  contentBase64?: string;
  forwardedAttachmentId?: string;
  isInline?: boolean;
  cid?: string;
}

const MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MB

const COMMON_EMOJIS = [
  "😀", "😊", "👍", "🎉", "🙏", "🔥", "❤️", "✅",
  "👏", "🤝", "💡", "📎", "📅", "🚀", "✨", "😄",
  "😎", "🤔", "👀", "⚡", "💯", "📌", "📝", "👋",
];

const TEXT_COLORS = [
  { label: "Default", value: "#111827" },
  { label: "Muted", value: "#6b7280" },
  { label: "Teal", value: "#0d9488" },
  { label: "Blue", value: "#2563eb" },
  { label: "Red", value: "#dc2626" },
  { label: "Amber", value: "#d97706" },
  { label: "Green", value: "#16a34a" },
  { label: "Purple", value: "#7c3aed" },
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const MailComposeModal: React.FC = () => {
  const {
    showComposeModal,
    composeDraft,
    accounts,
    activeAccountId,
    closeCompose,
    fetchMessages,
    setSendStatus,
  } = useMailStore();

  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [toInput, setToInput] = useState("");
  const [ccInput, setCcInput] = useState("");
  const [bccInput, setBccInput] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [draftId, setDraftId] = useState<string | undefined>(undefined);
  const [attachments, setAttachments] = useState<AttachedFile[]>([]);
  const [inlineImages, setInlineImages] = useState<AttachedFile[]>([]);

  // UI controls
  const [isExpanded, setIsExpanded] = useState(false);
  const [showFormatBar, setShowFormatBar] = useState(true);
  const [showLinkPopover, setShowLinkPopover] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkText, setLinkText] = useState("");
  const [showEmojiPopover, setShowEmojiPopover] = useState(false);
  const [showColorPopover, setShowColorPopover] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Active formatting state
  const [activeFormats, setActiveFormats] = useState({
    bold: false,
    italic: false,
    underline: false,
    strikeThrough: false,
    insertUnorderedList: false,
    insertOrderedList: false,
  });

  const [isSending, setIsSending] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inlineImageInputRef = useRef<HTMLInputElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);

  // Initialize draft inputs
  useEffect(() => {
    if (showComposeModal) {
      const defaultAccount =
        activeAccountId || (accounts.length > 0 ? accounts[0].id : "");
      setSelectedAccountId(composeDraft?.accountId || defaultAccount);

      if (composeDraft?.to) {
        const toList = Array.isArray(composeDraft.to)
          ? composeDraft.to
              .map((r: any) => (typeof r === "string" ? r : r.address))
              .join(", ")
          : "";
        setToInput(toList);
      } else {
        setToInput("");
      }

      if (composeDraft?.cc) {
        const ccList = Array.isArray(composeDraft.cc)
          ? composeDraft.cc
              .map((r: any) => (typeof r === "string" ? r : r.address))
              .join(", ")
          : "";
        setCcInput(ccList);
        setShowCc(true);
      } else {
        setCcInput("");
        setShowCc(false);
      }

      setBccInput("");
      setShowBcc(false);
      setSubject(composeDraft?.subject || "");
      setDraftId(composeDraft?.draftId);
      setAttachments(
        (composeDraft?.forwardedAttachments || []).map((att) => ({
          id: `fwd-${att.id}`,
          forwardedAttachmentId: att.id,
          filename: att.filename,
          mimeType: att.mimeType || "application/octet-stream",
          size: att.size,
        }))
      );
      setInlineImages([]);
      setErrorMessage(null);
      setShowLinkPopover(false);
      setShowEmojiPopover(false);
      setShowColorPopover(false);

      const initialHtml =
        composeDraft?.bodyHtml ||
        (composeDraft?.bodyText
          ? escapeHtml(composeDraft.bodyText).replace(/\n/g, "<br />")
          : "");
      setBodyHtml(initialHtml);
      setBodyText(composeDraft?.bodyText || "");

      // Populate contentEditable safely on next frame
      requestAnimationFrame(() => {
        if (editorRef.current) {
          editorRef.current.innerHTML = initialHtml;
          setBodyText(editorRef.current.innerText || composeDraft?.bodyText || "");
        }
      });
    }
  }, [showComposeModal, composeDraft, activeAccountId, accounts]);

  // Autosave draft every 15 seconds
  useEffect(() => {
    if (!showComposeModal || !selectedAccountId) return;
    if (!toInput && !subject && !bodyText) return;

    const interval = setInterval(async () => {
      try {
        setIsSavingDraft(true);
        const toArray = toInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

        const res = await api.post("/api/mail/drafts", {
          accountId: selectedAccountId,
          to: toArray,
          subject,
          bodyText,
          bodyHtml,
          draftId,
        });

        if (res.data?.draftId) {
          setDraftId(res.data.draftId);
        }
      } catch {
        // Silently fail autosave
      } finally {
        setIsSavingDraft(false);
      }
    }, 15000);

    return () => clearInterval(interval);
  }, [showComposeModal, selectedAccountId, toInput, subject, bodyText, bodyHtml, draftId]);

  const syncEditorContent = useCallback(() => {
    if (!editorRef.current) return;
    setBodyHtml(editorRef.current.innerHTML);
    setBodyText(editorRef.current.innerText || "");
  }, []);

  const refreshActiveFormats = useCallback(() => {
    try {
      setActiveFormats({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        underline: document.queryCommandState("underline"),
        strikeThrough: document.queryCommandState("strikeThrough"),
        insertUnorderedList: document.queryCommandState("insertUnorderedList"),
        insertOrderedList: document.queryCommandState("insertOrderedList"),
      });
    } catch {
      // Ignore queryCommandState errors in unsupported browsers
    }
  }, []);

  const saveSelection = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
  };

  const restoreSelection = () => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    const sel = window.getSelection();
    if (sel && savedRangeRef.current) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    }
  };

  const execFormat = (command: string, value?: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(command, false, value);
    syncEditorContent();
    refreshActiveFormats();
  };

  const handleWrapInlineCode = () => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    const sel = window.getSelection();
    const selectedText = sel?.toString() || "code";
    document.execCommand(
      "insertHTML",
      false,
      `<code style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(148,163,184,0.18); padding: 1px 5px; border-radius: 4px; font-size: 0.9em;">${escapeHtml(
        selectedText
      )}</code>&nbsp;`
    );
    syncEditorContent();
  };

  const handleInsertBlockquote = () => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand("formatBlock", false, "blockquote");
    syncEditorContent();
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Support basic Markdown shortcuts on Space (e.g. "- ", "1. ", "# ", "## ", "> ")
    if (e.key === " ") {
      const sel = window.getSelection();
      if (sel && sel.isCollapsed && sel.anchorNode?.nodeType === Node.TEXT_NODE) {
        const textNode = sel.anchorNode as Text;
        const before = textNode.textContent?.slice(0, sel.anchorOffset) || "";

        if (before === "-" || before === "*") {
          e.preventDefault();
          textNode.textContent = textNode.textContent?.slice(sel.anchorOffset) || "";
          execFormat("insertUnorderedList");
          return;
        }
        if (before === "1.") {
          e.preventDefault();
          textNode.textContent = textNode.textContent?.slice(sel.anchorOffset) || "";
          execFormat("insertOrderedList");
          return;
        }
        if (before === "#") {
          e.preventDefault();
          textNode.textContent = textNode.textContent?.slice(sel.anchorOffset) || "";
          execFormat("formatBlock", "h2");
          return;
        }
        if (before === "##") {
          e.preventDefault();
          textNode.textContent = textNode.textContent?.slice(sel.anchorOffset) || "";
          execFormat("formatBlock", "h3");
          return;
        }
        if (before === ">") {
          e.preventDefault();
          textNode.textContent = textNode.textContent?.slice(sel.anchorOffset) || "";
          handleInsertBlockquote();
          return;
        }

        // Inline markdown: **bold** or *italic* or `code`
        const boldMatch = before.match(/\*\*([^*]+)\*\*$/);
        if (boldMatch) {
          e.preventDefault();
          const full = boldMatch[0];
          const inner = boldMatch[1];
          const range = document.createRange();
          range.setStart(textNode, sel.anchorOffset - full.length);
          range.setEnd(textNode, sel.anchorOffset);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand("insertHTML", false, `<strong>${escapeHtml(inner)}</strong>&nbsp;`);
          syncEditorContent();
          return;
        }

        const italicMatch = before.match(/(?<!\*)\*([^*]+)\*$/);
        if (italicMatch) {
          e.preventDefault();
          const full = italicMatch[0];
          const inner = italicMatch[1];
          const range = document.createRange();
          range.setStart(textNode, sel.anchorOffset - full.length);
          range.setEnd(textNode, sel.anchorOffset);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand("insertHTML", false, `<em>${escapeHtml(inner)}</em>&nbsp;`);
          syncEditorContent();
          return;
        }

        const codeMatch = before.match(/`([^`]+)`$/);
        if (codeMatch) {
          e.preventDefault();
          const full = codeMatch[0];
          const inner = codeMatch[1];
          const range = document.createRange();
          range.setStart(textNode, sel.anchorOffset - full.length);
          range.setEnd(textNode, sel.anchorOffset);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand(
            "insertHTML",
            false,
            `<code style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(148,163,184,0.18); padding: 1px 5px; border-radius: 4px; font-size: 0.9em;">${escapeHtml(
              inner
            )}</code>&nbsp;`
          );
          syncEditorContent();
          return;
        }
      }
    }
  };

  const addFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const currentTotal =
      attachments.reduce((sum, a) => sum + a.size, 0) +
      inlineImages.reduce((sum, a) => sum + a.size, 0);

    let runningTotal = currentTotal;
    const nextAttachments: AttachedFile[] = [];

    for (const file of files) {
      if (attachments.length + nextAttachments.length >= 15) {
        setErrorMessage("Maximum 15 attachments per email.");
        break;
      }
      if (runningTotal + file.size > MAX_TOTAL_BYTES) {
        setErrorMessage(
          `Cannot attach "${file.name}": total attachment size exceeds 25 MB limit.`
        );
        continue;
      }
      try {
        const contentBase64 = await readFileAsBase64(file);
        nextAttachments.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          filename: file.name,
          mimeType: file.type || "application/octet-stream",
          size: file.size,
          contentBase64,
        });
        runningTotal += file.size;
      } catch (err: any) {
        setErrorMessage(err.message || `Failed to read ${file.name}`);
      }
    }

    if (nextAttachments.length > 0) {
      setAttachments((prev) => [...prev, ...nextAttachments]);
    }
  };

  const handleInsertInlineImage = async (file: File) => {
    const currentTotal =
      attachments.reduce((sum, a) => sum + a.size, 0) +
      inlineImages.reduce((sum, a) => sum + a.size, 0);

    if (currentTotal + file.size > MAX_TOTAL_BYTES) {
      setErrorMessage("Total attachment size exceeds the 25 MB limit.");
      return;
    }

    try {
      const contentBase64 = await readFileAsBase64(file);
      const cid = `orbit-img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const mimeType = file.type || "image/png";

      setInlineImages((prev) => [
        ...prev,
        {
          id: cid,
          filename: file.name,
          mimeType,
          size: file.size,
          contentBase64,
          isInline: true,
          cid,
        },
      ]);

      restoreSelection();
      document.execCommand(
        "insertHTML",
        false,
        `<img src="data:${mimeType};base64,${contentBase64}" data-orbit-cid="${cid}" alt="${escapeHtml(
          file.name
        )}" style="max-width: 100%; height: auto; border-radius: 8px; margin: 8px 0; display: block;" /><br />`
      );
      syncEditorContent();
    } catch (err: any) {
      setErrorMessage(err.message || "Failed to insert image.");
    }
  };

  const handleConfirmInsertLink = () => {
    const rawUrl = linkUrl.trim();
    if (!rawUrl) {
      setShowLinkPopover(false);
      return;
    }
    const safeUrl = /^https?:\/\//i.test(rawUrl) || /^mailto:/i.test(rawUrl)
      ? rawUrl
      : `https://${rawUrl}`;
    const label = linkText.trim() || rawUrl;

    restoreSelection();
    document.execCommand(
      "insertHTML",
      false,
      `<a href="${escapeHtml(
        safeUrl
      )}" target="_blank" rel="noopener noreferrer" style="color: #0d9488; text-decoration: underline;">${escapeHtml(
        label
      )}</a>&nbsp;`
    );
    syncEditorContent();
    setLinkUrl("");
    setLinkText("");
    setShowLinkPopover(false);
  };

  const handleInsertEmoji = (emoji: string) => {
    restoreSelection();
    document.execCommand("insertText", false, emoji);
    syncEditorContent();
    setShowEmojiPopover(false);
  };

  const handleDiscard = async () => {
    if (draftId) {
      await api.delete(`/api/mail/messages/${draftId}`).catch(() => {});
    }
    closeCompose();
  };

  if (!showComposeModal) return null;

  const totalAttachmentBytes =
    attachments.reduce((sum, a) => sum + a.size, 0) +
    inlineImages.reduce((sum, a) => sum + a.size, 0);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccountId) {
      setErrorMessage("Please select an email account to send from.");
      return;
    }

    const toArray = toInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (toArray.length === 0) {
      setErrorMessage("Please specify at least one recipient in 'To'.");
      return;
    }

    const ccArray = ccInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const bccArray = bccInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    // Replace inline preview data URLs with cid: references for email clients
    let finalHtml = editorRef.current?.innerHTML || bodyHtml || "";
    const finalText = editorRef.current?.innerText || bodyText || "";
    const usedInlineAttachments: AttachedFile[] = [];

    if (editorRef.current && inlineImages.length > 0) {
      const clone = editorRef.current.cloneNode(true) as HTMLDivElement;
      const imgs = clone.querySelectorAll("img[data-orbit-cid]");
      imgs.forEach((img) => {
        const cid = img.getAttribute("data-orbit-cid");
        if (!cid) return;
        const match = inlineImages.find((item) => item.cid === cid);
        if (match) {
          img.setAttribute("src", `cid:${cid}`);
          img.removeAttribute("data-orbit-cid");
          if (!usedInlineAttachments.some((a) => a.cid === cid)) {
            usedInlineAttachments.push(match);
          }
        }
      });
      finalHtml = clone.innerHTML;
    }

    const forwardedAttachmentIds = attachments
      .filter((a) => !!a.forwardedAttachmentId)
      .map((a) => a.forwardedAttachmentId as string);

    const newAttachments = [
      ...attachments.filter((a) => !a.forwardedAttachmentId && !!a.contentBase64),
      ...usedInlineAttachments.filter((a) => !!a.contentBase64),
    ].map(({ filename, mimeType, size, contentBase64, isInline, cid }) => ({
      filename,
      mimeType,
      size,
      contentBase64: contentBase64 as string,
      isInline,
      cid,
    }));

    setIsSending(true);
    setUploadProgress(newAttachments.length > 0 ? 0 : null);
    setErrorMessage(null);

    try {
      const res = await api.post(
        "/api/mail/send",
        {
          accountId: selectedAccountId,
          to: toArray,
          cc: ccArray.length > 0 ? ccArray : undefined,
          bcc: bccArray.length > 0 ? bccArray : undefined,
          subject,
          bodyText: finalText,
          bodyHtml: finalHtml || escapeHtml(finalText).replace(/\n/g, "<br />"),
          inReplyTo: composeDraft?.inReplyTo,
          references: composeDraft?.references,
          replyToMessageId: composeDraft?.replyToMessageId,
          draftId,
          attachments: newAttachments.length > 0 ? newAttachments : undefined,
          forwardedAttachmentIds:
            forwardedAttachmentIds.length > 0 ? forwardedAttachmentIds : undefined,
        },
        {
          onUploadProgress: (progressEvent) => {
            if (newAttachments.length > 0 && progressEvent.total) {
              const pct = Math.min(
                99,
                Math.round((progressEvent.loaded * 100) / progressEvent.total)
              );
              setUploadProgress(pct);
            }
          },
        }
      );

      setSendStatus({
        jobId: res.data?.jobId,
        status: res.data?.queued ? "SENDING" : "SENT",
        subject: subject || "(No Subject)",
      });
      closeCompose();
      if (!res.data?.queued) {
        fetchMessages();
      }
    } catch (err: any) {
      setErrorMessage(
        err.response?.data?.error || err.message || "Failed to send email"
      );
    } finally {
      setIsSending(false);
      setUploadProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (e.dataTransfer.types.includes("Files")) {
            setIsDraggingOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) {
            setIsDraggingOver(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingOver(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            addFiles(e.dataTransfer.files);
          }
        }}
        className={`relative w-full rounded-2xl border flex flex-col shadow-2xl overflow-hidden transition-all ${
          isExpanded ? "max-w-5xl h-[88vh]" : "max-w-2xl h-[660px]"
        }`}
        style={{
          backgroundColor: "var(--theme-bg-surface)",
          borderColor: "var(--theme-border)",
        }}
      >
        {/* Drag-and-drop overlay */}
        {isDraggingOver && (
          <div className="absolute inset-0 z-50 bg-teal-600/15 backdrop-blur-xs border-2 border-dashed border-teal-500 rounded-2xl flex flex-col items-center justify-center gap-2 pointer-events-none">
            <Paperclip size={28} className="text-teal-500" />
            <span className="text-sm font-semibold text-[var(--theme-text)]">
              Drop files to attach
            </span>
          </div>
        )}

        {/* Hidden file inputs */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) {
              addFiles(e.target.files);
              e.target.value = "";
            }
          }}
        />
        <input
          ref={inlineImageInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleInsertInlineImage(file);
              e.target.value = "";
            }
          }}
        />

        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: "var(--theme-border)" }}
        >
          <div className="flex items-center gap-2">
            <span className="font-bold text-sm text-[var(--theme-text)]">
              New Message
            </span>
            {isSavingDraft && (
              <span className="text-[10px] text-[var(--theme-text-muted)] animate-pulse">
                Saving draft...
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setIsExpanded((v) => !v)}
              title={isExpanded ? "Default size" : "Full screen"}
              className="p-1.5 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
            >
              {isExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              type="button"
              onClick={closeCompose}
              title="Close"
              className="p-1.5 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Compose Form */}
        <form onSubmit={handleSend} className="flex-1 flex flex-col overflow-hidden">
          {errorMessage && (
            <div className="px-5 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-400 flex items-center justify-between">
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="opacity-70 hover:opacity-100 ml-2"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* Account Selector ("From") */}
          <div
            className="px-5 py-2.5 border-b flex items-center text-xs shrink-0"
            style={{ borderColor: "var(--theme-border)" }}
          >
            <span className="w-16 text-[var(--theme-text-muted)] font-medium">
              From:
            </span>
            <select
              value={selectedAccountId}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="flex-1 bg-transparent text-[var(--theme-text)] focus:outline-hidden text-xs"
            >
              {accounts.map((acc) => (
                <option
                  key={acc.id}
                  value={acc.id}
                  className="bg-[var(--theme-bg-app)]"
                >
                  {acc.displayName
                    ? `${acc.displayName} <${acc.email}>`
                    : acc.email}
                </option>
              ))}
            </select>
          </div>

          {/* To Field */}
          <div
            className="px-5 py-2.5 border-b flex items-center text-xs shrink-0"
            style={{ borderColor: "var(--theme-border)" }}
          >
            <span className="w-16 text-[var(--theme-text-muted)] font-medium">
              To:
            </span>
            <input
              type="text"
              required
              placeholder="recipient@example.com (comma-separated)"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              className="flex-1 bg-transparent text-[var(--theme-text)] focus:outline-hidden placeholder:text-[var(--theme-text-muted)] text-xs"
            />
            <div className="flex items-center gap-1 text-[11px] text-[var(--theme-text-muted)] ml-2">
              {!showCc && (
                <button
                  type="button"
                  onClick={() => setShowCc(true)}
                  className="hover:underline"
                >
                  Cc
                </button>
              )}
              {!showBcc && (
                <button
                  type="button"
                  onClick={() => setShowBcc(true)}
                  className="hover:underline ml-1"
                >
                  Bcc
                </button>
              )}
            </div>
          </div>

          {/* Optional Cc Field */}
          {showCc && (
            <div
              className="px-5 py-2 border-b flex items-center text-xs shrink-0"
              style={{ borderColor: "var(--theme-border)" }}
            >
              <span className="w-16 text-[var(--theme-text-muted)] font-medium">
                Cc:
              </span>
              <input
                type="text"
                placeholder="cc@example.com"
                value={ccInput}
                onChange={(e) => setCcInput(e.target.value)}
                className="flex-1 bg-transparent text-[var(--theme-text)] focus:outline-hidden placeholder:text-[var(--theme-text-muted)] text-xs"
              />
            </div>
          )}

          {/* Optional Bcc Field */}
          {showBcc && (
            <div
              className="px-5 py-2 border-b flex items-center text-xs shrink-0"
              style={{ borderColor: "var(--theme-border)" }}
            >
              <span className="w-16 text-[var(--theme-text-muted)] font-medium">
                Bcc:
              </span>
              <input
                type="text"
                placeholder="bcc@example.com"
                value={bccInput}
                onChange={(e) => setBccInput(e.target.value)}
                className="flex-1 bg-transparent text-[var(--theme-text)] focus:outline-hidden placeholder:text-[var(--theme-text-muted)] text-xs"
              />
            </div>
          )}

          {/* Subject Field */}
          <div
            className="px-5 py-2.5 border-b flex items-center text-xs shrink-0"
            style={{ borderColor: "var(--theme-border)" }}
          >
            <span className="w-16 text-[var(--theme-text-muted)] font-medium">
              Subject:
            </span>
            <input
              type="text"
              placeholder="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="flex-1 bg-transparent text-[var(--theme-text)] font-medium focus:outline-hidden placeholder:text-[var(--theme-text-muted)] text-xs"
            />
          </div>

          {/* Rich Text Editor Body Area */}
          <div className="flex-1 relative overflow-y-auto px-5 py-4">
            {!bodyText.trim() && !bodyHtml.trim() && inlineImages.length === 0 && (
              <div className="pointer-events-none absolute top-4 left-5 text-xs text-[var(--theme-text-muted)]">
                Write your email here... (supports **bold**, *italic*, `code`, lists, and drag &amp; drop files)
              </div>
            )}
            <div
              ref={editorRef}
              contentEditable
              suppressContentEditableWarning
              onInput={syncEditorContent}
              onKeyDown={handleEditorKeyDown}
              onKeyUp={refreshActiveFormats}
              onMouseUp={refreshActiveFormats}
              className="orbit-mail-editor w-full min-h-full bg-transparent text-[var(--theme-text)] focus:outline-hidden text-[13px] leading-relaxed"
              style={{ wordBreak: "break-word" }}
            />
            <style jsx global>{`
              .orbit-mail-editor h2 {
                font-size: 1.25rem;
                font-weight: 700;
                margin: 0.4rem 0;
              }
              .orbit-mail-editor h3 {
                font-size: 1.05rem;
                font-weight: 600;
                margin: 0.35rem 0;
              }
              .orbit-mail-editor ul {
                list-style-type: disc;
                padding-left: 1.4rem;
                margin: 0.35rem 0;
              }
              .orbit-mail-editor ol {
                list-style-type: decimal;
                padding-left: 1.4rem;
                margin: 0.35rem 0;
              }
              .orbit-mail-editor blockquote {
                border-left: 3px solid var(--theme-primary, #0d9488);
                padding-left: 0.75rem;
                margin: 0.4rem 0;
                opacity: 0.85;
              }
              .orbit-mail-editor a {
                color: #0d9488;
                text-decoration: underline;
              }
            `}</style>
          </div>

          {/* Attached Files Strip */}
          {attachments.length > 0 && (
            <div
              className="px-5 py-2 border-t flex flex-wrap items-center gap-2 max-h-28 overflow-y-auto shrink-0"
              style={{
                borderColor: "var(--theme-border)",
                backgroundColor: "var(--theme-bg-app)",
              }}
            >
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] max-w-[230px]"
                  style={{
                    borderColor: "var(--theme-border)",
                    backgroundColor: "var(--theme-bg-surface)",
                    color: "var(--theme-text)",
                  }}
                >
                  {att.mimeType.startsWith("image/") ? (
                    <ImageIcon size={13} className="shrink-0 text-teal-500" />
                  ) : att.mimeType.includes("pdf") || att.mimeType.includes("text") ? (
                    <FileText size={13} className="shrink-0 text-blue-400" />
                  ) : (
                    <FileIcon size={13} className="shrink-0 text-[var(--theme-text-muted)]" />
                  )}
                  <span className="truncate font-medium" title={att.filename}>
                    {att.filename}
                  </span>
                  <span className="text-[10px] text-[var(--theme-text-muted)] shrink-0">
                    ({formatFileSize(att.size)})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                    }
                    title="Remove attachment"
                    className="p-0.5 rounded hover:bg-red-500/15 text-[var(--theme-text-muted)] hover:text-red-400 shrink-0"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
              <span className="text-[10px] text-[var(--theme-text-muted)] ml-auto">
                {formatFileSize(totalAttachmentBytes)} / 25 MB
              </span>
            </div>
          )}

          {/* Rich Text Formatting Toolbar (toggled by Aa) */}
          {showFormatBar && (
            <div
              className="px-4 py-1.5 border-t flex flex-wrap items-center gap-0.5 shrink-0"
              style={{
                borderColor: "var(--theme-border)",
                backgroundColor: "var(--theme-bg-surface)",
              }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("undo")}
                title="Undo (Cmd+Z)"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("redo")}
                title="Redo (Cmd+Shift+Z)"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <Redo2 size={14} />
              </button>

              <div className="w-px h-4 bg-[var(--theme-border)] mx-1" />

              {/* Heading / Size dropdown */}
              <select
                aria-label="Text style"
                defaultValue="p"
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "p") execFormat("formatBlock", "div");
                  else execFormat("formatBlock", val);
                  e.target.value = "p";
                }}
                className="bg-transparent text-[11px] font-medium text-[var(--theme-text)] px-1.5 py-1 rounded-md hover:bg-[var(--theme-fill-hover)] focus:outline-hidden cursor-pointer"
              >
                <option value="p" className="bg-[var(--theme-bg-app)]">Normal</option>
                <option value="h2" className="bg-[var(--theme-bg-app)]">Heading 1</option>
                <option value="h3" className="bg-[var(--theme-bg-app)]">Heading 2</option>
              </select>

              <div className="w-px h-4 bg-[var(--theme-border)] mx-1" />

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("bold")}
                title="Bold (Cmd+B)"
                className={`p-1.5 rounded-md transition ${
                  activeFormats.bold
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)] font-bold"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <Bold size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("italic")}
                title="Italic (Cmd+I)"
                className={`p-1.5 rounded-md transition ${
                  activeFormats.italic
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <Italic size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("underline")}
                title="Underline (Cmd+U)"
                className={`p-1.5 rounded-md transition ${
                  activeFormats.underline
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <Underline size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("strikeThrough")}
                title="Strikethrough"
                className={`p-1.5 rounded-md transition ${
                  activeFormats.strikeThrough
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <Strikethrough size={14} />
              </button>

              {/* Text Color Popover */}
              <div className="relative">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    saveSelection();
                    setShowColorPopover((v) => !v);
                    setShowEmojiPopover(false);
                    setShowLinkPopover(false);
                  }}
                  title="Text color"
                  className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
                >
                  <Palette size={14} />
                </button>
                {showColorPopover && (
                  <div
                    className="absolute bottom-9 left-0 z-40 p-2 rounded-xl border shadow-xl flex items-center gap-1.5"
                    style={{
                      backgroundColor: "var(--theme-bg-surface)",
                      borderColor: "var(--theme-border)",
                    }}
                  >
                    {TEXT_COLORS.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          restoreSelection();
                          execFormat("foreColor", c.value);
                          setShowColorPopover(false);
                        }}
                        title={c.label}
                        className="w-5 h-5 rounded-full border border-black/15 hover:scale-110 transition"
                        style={{ backgroundColor: c.value }}
                      />
                    ))}
                  </div>
                )}
              </div>

              <div className="w-px h-4 bg-[var(--theme-border)] mx-1" />

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("justifyLeft")}
                title="Align left"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <AlignLeft size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("justifyCenter")}
                title="Align center"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <AlignCenter size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("justifyRight")}
                title="Align right"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <AlignRight size={14} />
              </button>

              <div className="w-px h-4 bg-[var(--theme-border)] mx-1" />

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("insertUnorderedList")}
                title="Bulleted list"
                className={`p-1.5 rounded-md transition ${
                  activeFormats.insertUnorderedList
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <List size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("insertOrderedList")}
                title="Numbered list"
                className={`p-1.5 rounded-md transition ${
                  activeFormats.insertOrderedList
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <ListOrdered size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleInsertBlockquote}
                title="Quote"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <Quote size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleWrapInlineCode}
                title="Inline code"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <Code size={14} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("removeFormat")}
                title="Clear formatting"
                className="p-1.5 rounded-md hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <RemoveFormatting size={14} />
              </button>
            </div>
          )}

          {/* Bottom Gmail-style Action Bar */}
          <div
            className="px-5 py-3 border-t flex items-center justify-between shrink-0 relative"
            style={{
              borderColor: "var(--theme-border)",
              backgroundColor: "var(--theme-bg-app)",
            }}
          >
            {uploadProgress !== null && (
              <div className="absolute top-0 left-0 right-0 h-0.5 bg-black/10 overflow-hidden">
                <div
                  className="h-full transition-all duration-150"
                  style={{
                    width: `${uploadProgress}%`,
                    backgroundColor: "var(--theme-primary)",
                  }}
                />
              </div>
            )}
            <div className="flex items-center gap-1.5">
              {/* Send Button */}
              <button
                type="submit"
                disabled={isSending}
                className="flex items-center gap-2 px-5 py-2 rounded-full text-xs font-bold transition shadow-sm hover:brightness-110 disabled:opacity-50 mr-1"
                style={{
                  backgroundColor: "var(--theme-primary)",
                  color: "var(--theme-primary-text, #ffffff)",
                }}
              >
                <Send size={13} className={isSending ? "animate-pulse" : ""} />
                <span>
                  {isSending
                    ? uploadProgress !== null
                      ? `Uploading ${uploadProgress}%...`
                      : "Sending..."
                    : "Send"}
                </span>
              </button>

              {/* Formatting Options Toggle (Aa) */}
              <button
                type="button"
                onClick={() => setShowFormatBar((v) => !v)}
                title="Formatting options"
                className={`px-2 py-1.5 rounded-lg text-xs font-semibold transition ${
                  showFormatBar
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <span className="inline-flex items-center gap-0.5">
                  <Type size={14} />
                  <span className="text-[11px] underline">a</span>
                </span>
              </button>

              {/* Attach Files */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach files"
                className="p-2 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition relative"
              >
                <Paperclip size={16} />
                {attachments.length > 0 && (
                  <span
                    className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full text-[9px] font-bold flex items-center justify-center text-white"
                    style={{ backgroundColor: "var(--theme-primary)" }}
                  >
                    {attachments.length}
                  </span>
                )}
              </button>

              {/* Insert Link */}
              <div className="relative">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    saveSelection();
                    const selText = window.getSelection()?.toString() || "";
                    setLinkText(selText);
                    setShowLinkPopover((v) => !v);
                    setShowEmojiPopover(false);
                    setShowColorPopover(false);
                  }}
                  title="Insert link"
                  className={`p-2 rounded-lg transition ${
                    showLinkPopover
                      ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                      : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                  }`}
                >
                  <Link2 size={16} />
                </button>

                {showLinkPopover && (
                  <div
                    className="absolute bottom-11 left-0 z-40 w-72 p-3 rounded-xl border shadow-2xl space-y-2"
                    style={{
                      backgroundColor: "var(--theme-bg-surface)",
                      borderColor: "var(--theme-border)",
                    }}
                  >
                    <div className="text-[11px] font-semibold text-[var(--theme-text)]">
                      Insert Link
                    </div>
                    <input
                      type="text"
                      placeholder="Display text (optional)"
                      value={linkText}
                      onChange={(e) => setLinkText(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-[var(--theme-bg-app)] text-[var(--theme-text)] focus:outline-hidden focus:border-teal-500"
                      style={{ borderColor: "var(--theme-border)" }}
                    />
                    <input
                      type="url"
                      placeholder="https://example.com"
                      value={linkUrl}
                      onChange={(e) => setLinkUrl(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleConfirmInsertLink();
                        }
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border text-xs bg-[var(--theme-bg-app)] text-[var(--theme-text)] focus:outline-hidden focus:border-teal-500"
                      style={{ borderColor: "var(--theme-border)" }}
                    />
                    <div className="flex justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowLinkPopover(false)}
                        className="px-2.5 py-1 rounded-lg text-[11px] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmInsertLink}
                        className="px-3 py-1 rounded-lg text-[11px] font-semibold text-white"
                        style={{ backgroundColor: "var(--theme-primary)" }}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Insert Emoji */}
              <div className="relative">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    saveSelection();
                    setShowEmojiPopover((v) => !v);
                    setShowLinkPopover(false);
                    setShowColorPopover(false);
                  }}
                  title="Insert emoji"
                  className={`p-2 rounded-lg transition ${
                    showEmojiPopover
                      ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                      : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                  }`}
                >
                  <Smile size={16} />
                </button>

                {showEmojiPopover && (
                  <div
                    className="absolute bottom-11 left-0 z-40 w-56 p-2 rounded-xl border shadow-2xl grid grid-cols-6 gap-1"
                    style={{
                      backgroundColor: "var(--theme-bg-surface)",
                      borderColor: "var(--theme-border)",
                    }}
                  >
                    {COMMON_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleInsertEmoji(emoji)}
                        className="h-8 rounded-lg hover:bg-[var(--theme-fill-hover)] text-base flex items-center justify-center transition"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Insert Inline Photo */}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  saveSelection();
                  inlineImageInputRef.current?.click();
                }}
                title="Insert inline photo"
                className="p-2 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                <ImageIcon size={16} />
              </button>
            </div>

            {/* Discard Draft */}
            <button
              type="button"
              onClick={handleDiscard}
              title="Discard draft"
              className="p-2 rounded-lg hover:bg-red-500/10 text-[var(--theme-text-muted)] hover:text-red-400 transition"
            >
              <Trash2 size={16} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
