'use client';

import React, { useRef, useEffect, useState, useImperativeHandle, forwardRef } from 'react';
import { Avatar } from '@/components/project/projectViewUtils';
import {
  Bold,
  Italic,
  Strikethrough,
  Heading1,
  Heading2,
  List,
  ListOrdered,
  Quote,
  Code,
  FileCode,
  Link as LinkIcon,
  AtSign,
  Users,
} from '@/components/ui/icons';

/** `@channel` notifies everyone in the channel; offered first in the autocomplete wherever members can be mentioned. */
const CHANNEL_MENTION: MentionUser = {
  id: '__channel__',
  username: 'channel',
  displayName: 'Notify everyone in this channel',
};

export interface MentionUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  status?: string;
  /** A user group: `username` is its @handle and `displayName` its name. Picking it inserts `@handle`. */
  isGroup?: boolean;
  memberCount?: number;
}

export interface RichTextEditorRef {
  insertEmoji: (emoji: string) => void;
  getMarkdown: () => string;
  getText: () => string;
  clear: () => void;
  focus: () => void;
  setMarkdown: (md: string) => void;
}

interface RichTextEditorProps {
  initialValue?: string;
  placeholder?: string;
  showToolbar?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onTyping?: (text: string) => void;
  onSubmit?: () => void;
  minHeight?: string;
  className?: string;
  mentionUsers?: MentionUser[];
  autoFocus?: boolean;
  /** Called with files (e.g. a screenshot) pasted from the clipboard; the paste is then not inserted into the text. */
  onPasteFiles?: (files: File[]) => void;
}

// Browsers name every pasted screenshot "image.png"; give each a distinct, readable name.
function namePastedFiles(files: File[]): File[] {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return files.map((f, i) => {
    if (f.name && !/^image\.[a-z0-9]+$/i.test(f.name)) return f;
    const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*$/, '');
    const suffix = files.length > 1 ? `-${i + 1}` : '';
    return new File([f], `pasted-image-${stamp}${suffix}.${ext}`, { type: f.type });
  });
}

function getInlineFormattingParent(node: Node | null, rootEl: HTMLElement): HTMLElement | null {
  const inlineTags = new Set(['code', 'b', 'strong', 'i', 'em', 's', 'strike', 'del', 'a', 'u']);
  let curr: Node | null = node;
  while (curr && curr !== rootEl) {
    if (curr.nodeType === Node.ELEMENT_NODE) {
      const tag = (curr as HTMLElement).tagName.toLowerCase();
      if (inlineTags.has(tag)) {
        return curr as HTMLElement;
      }
    }
    curr = curr.parentNode;
  }
  return null;
}

const CODE_BLOCK_PLACEHOLDER = '// type code here';

type Format = 'bold' | 'italic' | 'strike' | 'h1' | 'h2' | 'ul' | 'ol' | 'quote' | 'code' | 'codeBlock' | 'link';

// Elements that light a toolbar button while the selection is inside them.
const TAG_FORMATS: Record<string, Format> = {
  h1: 'h1',
  h2: 'h2',
  ul: 'ul',
  ol: 'ol',
  blockquote: 'quote',
  code: 'code',
  pre: 'codeBlock',
  a: 'link',
};

function queryState(command: string): boolean {
  try {
    return document.queryCommandState(command);
  } catch {
    return false;
  }
}

/** Formats applied where the selection is, as a stable key (e.g. "ul,bold") so an unchanged result skips a re-render. */
function getActiveFormats(root: HTMLElement): string {
  const sel = window.getSelection();
  const node = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).commonAncestorContainer : null;
  if (!node || !root.contains(node)) return '';

  const active = new Set<Format>();
  for (let n: Node | null = node; n && n !== root; n = n.parentNode) {
    const format = n.nodeType === Node.ELEMENT_NODE ? TAG_FORMATS[(n as Element).tagName.toLowerCase()] : undefined;
    if (format) active.add(format);
  }
  if (active.has('codeBlock')) active.delete('code'); // a code block's own <code> isn't inline code

  // Bold/italic/strike come from the browser, which also knows formatting switched on at an empty caret (not in the DOM
  // until something is typed). Headings are bold and quotes italic by CSS alone, so those don't light the buttons.
  if (queryState('bold') && !active.has('h1') && !active.has('h2')) active.add('bold');
  if (queryState('italic') && !active.has('quote')) active.add('italic');
  if (queryState('strikeThrough')) active.add('strike');
  return Array.from(active).join(',');
}

function ToolbarButton({
  title,
  active,
  onClick,
  children,
}: {
  title: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      // Keep focus (and the selection) in the editor
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`p-1.5 rounded-lg transition active:scale-95 ${
        active
          ? 'text-[var(--theme-primary)] bg-[var(--theme-bg-surface-hover)]'
          : 'text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-bg-surface-hover)]'
      }`}
    >
      {children}
    </button>
  );
}

/** Nearest ancestor (or self) with the given tag, stopping at the editor root. */
function closestInEditor(node: Node | null, tag: string, rootEl: HTMLElement): HTMLElement | null {
  let curr: Node | null = node;
  while (curr && curr !== rootEl) {
    if (curr.nodeType === Node.ELEMENT_NODE && (curr as HTMLElement).tagName.toLowerCase() === tag) {
      return curr as HTMLElement;
    }
    curr = curr.parentNode;
  }
  return null;
}

/** Turn a code block back into plain lines (one div per line) and put the caret at its end. */
function unwrapCodeBlock(pre: HTMLElement, sel: Selection) {
  const text = (pre.textContent || '').replace(/​/g, '');
  const lines = text === CODE_BLOCK_PLACEHOLDER ? [''] : text.split('\n');
  const frag = document.createDocumentFragment();
  let last: HTMLElement | null = null;
  for (const line of lines) {
    const div = document.createElement('div');
    if (line) div.textContent = line;
    else div.appendChild(document.createElement('br'));
    frag.appendChild(div);
    last = div;
  }
  pre.replaceWith(frag);
  if (last) {
    const range = document.createRange();
    range.selectNodeContents(last);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function isCursorAtEndOfNode(range: Range, inlineEl: HTMLElement): boolean {
  if (!range.collapsed) return false;
  try {
    const testRange = document.createRange();
    testRange.selectNodeContents(inlineEl);
    testRange.setStart(range.endContainer, range.endOffset);
    return testRange.toString().replace(/\u200B/g, '').length === 0;
  } catch (err) {
    return false;
  }
}

function isCursorAtStartOfNode(range: Range, inlineEl: HTMLElement): boolean {
  if (!range.collapsed) return false;
  try {
    const testRange = document.createRange();
    testRange.selectNodeContents(inlineEl);
    testRange.setEnd(range.startContainer, range.startOffset);
    return testRange.toString().replace(/\u200B/g, '').length === 0;
  } catch (err) {
    return false;
  }
}

// Convert live DOM tree from contentEditable to clean markdown
export function htmlToMarkdown(html: string): string {
  if (!html) return '';

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  function nodeToMd(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '').replace(/\u200B/g, '');
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return '';
    }

    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const children = Array.from(el.childNodes).map(nodeToMd).join('').replace(/\u200B/g, '');

    switch (tag) {
      case 'b':
      case 'strong':
        return children.trim() ? `**${children.trim()}**` : '';
      case 'i':
      case 'em':
        return children.trim() ? `*${children.trim()}*` : '';
      case 's':
      case 'strike':
      case 'del':
        return children.trim() ? `~~${children.trim()}~~` : '';
      case 'h1':
        return `\n# ${children.trim()}\n`;
      case 'h2':
        return `\n## ${children.trim()}\n`;
      case 'h3':
        return `\n### ${children.trim()}\n`;
      case 'code':
        if (el.parentElement?.tagName.toLowerCase() === 'pre') {
          return children;
        }
        return children.trim() ? `\`${children.trim()}\`` : '';
      case 'pre':
        return `\n\`\`\`\n${children.trim()}\n\`\`\`\n`;
      case 'blockquote': {
        const lines = children.trim().split('\n');
        return `\n${lines.map((l) => `> ${l}`).join('\n')}\n`;
      }
      case 'ul':
        return `\n${children.trim()}\n`;
      case 'ol':
        return `\n${children.trim()}\n`;
      case 'li':
        return `- ${children.trim()}\n`;
      case 'a':
        return `[${children.trim()}](${el.getAttribute('href') || ''})`;
      case 'p':
      case 'div':
        return children ? `\n${children}` : '\n';
      case 'br':
        return '\n';
      default:
        return children;
    }
  }

  const rawMd = Array.from(doc.body.childNodes).map(nodeToMd).join('');
  return rawMd
    .replace(/\u200B/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function markdownToHtml(md: string): string {
  if (!md) return '';
  const lines = md.split('\n');
  const htmlLines = lines.map((line) => {
    let safe = line
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    if (safe.startsWith('### ')) {
      return `<h3>${safe.slice(4)}</h3>`;
    }
    if (safe.startsWith('## ')) {
      return `<h2>${safe.slice(3)}</h2>`;
    }
    if (safe.startsWith('# ')) {
      return `<h1>${safe.slice(2)}</h1>`;
    }
    if (safe.startsWith('&gt; ') || safe.startsWith('> ')) {
      return `<blockquote>${safe.replace(/^(&gt;|>)\s*/, '')}</blockquote>`;
    }
    if (safe.startsWith('- ') || safe.startsWith('* ')) {
      return `<ul><li>${safe.slice(2)}</li></ul>`;
    }
    safe = safe.replace(/\*\*\*(.*?)\*\*\*/g, '<b><i>$1</i></b>');
    safe = safe.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
    safe = safe.replace(/\*(.*?)\*/g, '<i>$1</i>');
    safe = safe.replace(/~~(.*?)~~/g, '<del>$1</del>');
    safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
    safe = safe.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

    if (!safe.trim()) return '<br>';
    return `<div>${safe}</div>`;
  });

  return htmlLines.join('');
}

export const RichTextEditor = forwardRef<RichTextEditorRef, RichTextEditorProps>(
  (
    {
      initialValue,
      placeholder = 'Type a message...',
      showToolbar = true,
      onKeyDown,
      onTyping,
      onPasteFiles,
      onSubmit,
      minHeight = '60px',
      className = '',
      mentionUsers = [],
      autoFocus = false,
    },
    ref
  ) => {
    const editorRef = useRef<HTMLDivElement | null>(null);

    // Toolbar buttons light up for the formatting under the caret / selection
    const [activeKey, setActiveKey] = useState('');
    const activeFormats = React.useMemo(() => new Set(activeKey.split(',')), [activeKey]);
    const refreshActiveFormats = () => {
      if (showToolbar && editorRef.current) setActiveKey(getActiveFormats(editorRef.current));
    };
    useEffect(() => {
      if (!showToolbar) return;
      const onSelectionChange = () => {
        if (editorRef.current) setActiveKey(getActiveFormats(editorRef.current));
      };
      document.addEventListener('selectionchange', onSelectionChange);
      return () => document.removeEventListener('selectionchange', onSelectionChange);
    }, [showToolbar]);

    // Mention Autocomplete State
    const [mentionState, setMentionState] = useState<{
      isOpen: boolean;
      query: string;
      atIndex: number;
      node: Node | null;
      offset: number;
    }>({
      isOpen: false,
      query: '',
      atIndex: -1,
      node: null,
      offset: 0,
    });
    const [selectedMentionIdx, setSelectedMentionIdx] = useState(0);

    const filteredMentionUsers = React.useMemo(() => {
      if (!mentionUsers || !mentionState.isOpen) return [];
      const q = mentionState.query.toLowerCase();
      const options = mentionUsers.length > 0 ? [CHANNEL_MENTION, ...mentionUsers] : mentionUsers;
      return options
        .filter(
          (u) =>
            u.username.toLowerCase().includes(q) ||
            u.displayName.toLowerCase().includes(q)
        )
        .slice(0, 8);
    }, [mentionUsers, mentionState.isOpen, mentionState.query]);

    useEffect(() => {
      setSelectedMentionIdx(0);
    }, [filteredMentionUsers.length, mentionState.query]);

    /** Text inserted for a picked member: their display name (what people read), else the username. */
    const mentionLabel = (user: MentionUser) => {
      // MarkdownRenderer maps the display name back to the member when the message is shown, and the server matches
      // @display name for notifications. @channel and names that would break the mention link keep the username.
      const display = user.displayName?.trim();
      if (user.isGroup) return user.username; // the server notifies a group by its handle, never by its name
      return user !== CHANNEL_MENTION && display && !/[[\]()@]/.test(display) ? display : user.username;
    };

    /** Replaces text[atIndex, offset) of a text node with `@label ` and puts the caret after it. */
    const writeMention = (node: Node, atIndex: number, offset: number, user: MentionUser) => {
      const sel = window.getSelection();
      const text = node.textContent || '';
      const before = text.slice(0, atIndex);
      const mentionText = `@${mentionLabel(user)} `;
      node.textContent = before + mentionText + text.slice(offset);
      if (sel) {
        const newOffset = before.length + mentionText.length;
        const newRange = document.createRange();
        newRange.setStart(node, newOffset);
        newRange.setEnd(node, newOffset);
        sel.removeAllRanges();
        sel.addRange(newRange);
      }
    };

    const closeMention = () => setMentionState((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));

    /**
     * Opens/updates the @ suggestions for the text before the caret. The query may contain spaces while it is still the
     * start of someone's display name ("@Olivia Be"), so full names can be typed with the list open. When a typed name is
     * finished with a space (`autofill`, only on real typing) and it exactly matches one member's username or display
     * name, it is replaced with that member's mention, the same as picking them from the list.
     */
    const checkMentionTrigger = (autofill = false) => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
        setMentionState((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
        return;
      }
      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      if (node.nodeType !== Node.TEXT_NODE) {
        setMentionState((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
        return;
      }
      const text = node.textContent || '';
      const offset = range.startOffset;
      const textBeforeCursor = text.slice(0, offset);

      // Trigger on @ preceded by start of line or whitespace; up to 4 words (spaces may be typed as nbsp in contentEditable)
      const match = textBeforeCursor.match(/(?:^|\s)@([^\s@]*(?:[  ][^\s@]*){0,4})$/);
      if (!match) {
        closeMention();
        return;
      }
      const query = match[1].replace(/ /g, ' ');
      const atIndex = textBeforeCursor.lastIndexOf('@');
      const q = query.toLowerCase();

      if (q.includes(' ')) {
        const stillTypingAName = mentionUsers.some((u) => u.displayName?.toLowerCase().startsWith(q));
        if (!stillTypingAName) {
          // The name is finished. Auto-fill it if it exactly names one member.
          const typed = q.trimEnd();
          const exact = mentionUsers.filter(
            (u) => u.username.toLowerCase() === typed || u.displayName?.toLowerCase().trim() === typed,
          );
          const editor = editorRef.current;
          if (autofill && exact.length === 1 && editor && /[  ]$/.test(match[1])) {
            // Already written exactly as the mention (e.g. picked from the list, then more spaces typed): leave it alone.
            if (query.trimEnd() !== mentionLabel(exact[0])) {
              writeMention(node, atIndex, offset, exact[0]);
              onTyping?.(editor.innerText.replace(/​/g, ''));
            }
          }
          closeMention();
          return;
        }
      }

      setMentionState({
        isOpen: true,
        query,
        atIndex,
        node,
        offset,
      });
    };

    const handleSelectMention = (user: MentionUser) => {
      const editor = editorRef.current;
      if (!editor) return;

      const node = mentionState.node;
      if (node && editor.contains(node) && node.nodeType === Node.TEXT_NODE) {
        writeMention(node, mentionState.atIndex, mentionState.offset, user);
      } else {
        document.execCommand('insertText', false, `@${mentionLabel(user)} `);
      }

      setMentionState({
        isOpen: false,
        query: '',
        atIndex: -1,
        node: null,
        offset: 0,
      });

      if (onTyping) {
        onTyping(editor.innerText.replace(/\u200B/g, ''));
      }
      editor.focus();
    };

    useEffect(() => {
      if (initialValue !== undefined && editorRef.current) {
        editorRef.current.innerHTML = markdownToHtml(initialValue);
      }
    }, [initialValue]);

    useImperativeHandle(ref, () => ({
      insertEmoji: (emoji: string) => {
        const editor = editorRef.current;
        if (!editor) return;

        editor.focus();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const textNode = document.createTextNode(emoji);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.setEndAfter(textNode);
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          editor.innerHTML += emoji;
        }

        if (onTyping) {
          onTyping(editor.innerText);
        }
      },
      getMarkdown: () => {
        if (!editorRef.current) return '';
        return htmlToMarkdown(editorRef.current.innerHTML);
      },
      getText: () => {
        return (editorRef.current?.innerText || '').replace(/\u200B/g, '').trim();
      },
      setMarkdown: (md: string) => {
        if (editorRef.current) {
          editorRef.current.innerHTML = markdownToHtml(md);
        }
      },
      clear: () => {
        if (editorRef.current) {
          editorRef.current.innerHTML = '';
        }
      },
      focus: () => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus();
        try {
          const sel = window.getSelection();
          if (sel) {
            const range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch (_) {}
      },
    }));

    useEffect(() => {
      if (autoFocus && editorRef.current) {
        const timer = setTimeout(() => {
          const editor = editorRef.current;
          if (!editor) return;
          editor.focus();
          try {
            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              range.selectNodeContents(editor);
              range.collapse(false);
              sel.removeAllRanges();
              sel.addRange(range);
            }
          } catch (_) {}
        }, 50);
        return () => clearTimeout(timer);
      }
    }, [autoFocus]);

    // Live Formatting Handlers
    const executeCommand = (command: string, value: string | undefined = undefined) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      document.execCommand(command, false, value);
      if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
    };

    const handleFormatHeading = (level: 1 | 2) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;

      const tag = level === 1 ? 'H1' : 'H2';
      const anchorNode = sel.anchorNode;
      const parentEl = anchorNode?.nodeType === Node.ELEMENT_NODE
        ? (anchorNode as HTMLElement)
        : anchorNode?.parentElement;

      if (parentEl && parentEl.tagName === tag) {
        document.execCommand('formatBlock', false, '<div>');
      } else {
        document.execCommand('formatBlock', false, `<${tag}>`);
      }

      if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
    };

    const handleFormatInlineCode = () => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;

      const range = sel.getRangeAt(0);
      // Text in a code block is already code; inline code there would nest code inside code.
      if (closestInEditor(range.commonAncestorContainer, 'pre', editor)) return;
      const selectedText = range.toString();

      if (selectedText) {
        // Check if already in a code tag
        const parent = sel.anchorNode?.parentElement;
        if (parent && parent.tagName.toLowerCase() === 'code') {
          const textNode = document.createTextNode(parent.textContent || '');
          parent.parentNode?.replaceChild(textNode, parent);
        } else {
          const codeEl = document.createElement('code');
          codeEl.className =
            'bg-[var(--theme-bg-surface-hover)] text-amber-700 dark:text-[#ECB22E] px-1.5 py-0.5 rounded font-mono text-xs border border-[var(--theme-border)] font-medium';
          codeEl.textContent = selectedText;
          range.deleteContents();
          range.insertNode(codeEl);

          // Add trailing empty text node so right arrow immediately steps into normal text
          const postNode = document.createTextNode('\u200B');
          codeEl.parentNode?.insertBefore(postNode, codeEl.nextSibling);

          range.setStartAfter(codeEl);
          range.setEndAfter(codeEl);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else {
        const codeEl = document.createElement('code');
        codeEl.className =
          'bg-[var(--theme-bg-surface-hover)] text-amber-700 dark:text-[#ECB22E] px-1.5 py-0.5 rounded font-mono text-xs border border-[var(--theme-border)] font-medium';
        codeEl.textContent = 'code';
        range.insertNode(codeEl);

        const postNode = document.createTextNode('\u200B');
        codeEl.parentNode?.insertBefore(postNode, codeEl.nextSibling);

        range.selectNodeContents(codeEl);
        sel.removeAllRanges();
        sel.addRange(range);
      }

      if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
    };

    const handleFormatCodeBlock = () => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;

      const range = sel.getRangeAt(0);

      // Already inside a code block: toggle it back to plain text instead of nesting another block.
      const existingPre = closestInEditor(range.commonAncestorContainer, 'pre', editor);
      if (existingPre) {
        unwrapCodeBlock(existingPre, sel);
        if (onTyping) onTyping(editor.innerText.replace(/​/g, ''));
        return;
      }

      // Inside inline code: drop that formatting first so we never get code inside code.
      const inlineCode = closestInEditor(range.commonAncestorContainer, 'code', editor);
      if (inlineCode) {
        const text = document.createTextNode(inlineCode.textContent || '');
        inlineCode.replaceWith(text);
        range.selectNodeContents(text);
      }

      const selectedText = range.toString();

      const pre = document.createElement('pre');
      pre.className =
        'bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-lg p-2.5 my-1.5 font-mono text-xs text-[var(--theme-text)] block overflow-x-auto';
      const code = document.createElement('code');
      code.textContent = selectedText || CODE_BLOCK_PLACEHOLDER;
      pre.appendChild(code);

      range.deleteContents();
      range.insertNode(pre);

      // Create a newline after pre for easy continuation
      const p = document.createElement('div');
      p.innerHTML = '<br>';
      pre.parentNode?.insertBefore(p, pre.nextSibling);

      range.selectNodeContents(code);
      sel.removeAllRanges();
      sel.addRange(range);

      if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
    };

    const handleFormatLink = () => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();

      const sel = window.getSelection();
      const selectedText = sel?.toString();
      const url = prompt('Enter URL:', 'https://');
      if (url) {
        if (selectedText) {
          document.execCommand('createLink', false, url);
        } else {
          document.execCommand('insertHTML', false, `<a href="${url}" target="_blank" class="text-blue-600 dark:text-blue-400 hover:underline">${url}</a>`);
        }
      }
      if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
    };

    const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      const editor = editorRef.current;

      // 1. Arrow Right Escape from inline formatting tags (code, b, strong, i, em, s, a, etc.)
      if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && editor) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          const inlineEl = getInlineFormattingParent(range.endContainer, editor);
          if (inlineEl && isCursorAtEndOfNode(range, inlineEl)) {
            e.preventDefault();
            let nextNode = inlineEl.nextSibling;
            if (!nextNode || nextNode.nodeType !== Node.TEXT_NODE) {
              const textNode = document.createTextNode('\u200B');
              inlineEl.parentNode?.insertBefore(textNode, inlineEl.nextSibling);
              nextNode = textNode;
            }
            const newRange = document.createRange();
            if (nextNode.nodeType === Node.TEXT_NODE) {
              const text = nextNode.textContent || '';
              const offset = text.startsWith('\u200B') ? 1 : 0;
              newRange.setStart(nextNode, offset);
              newRange.setEnd(nextNode, offset);
            } else {
              newRange.setStartAfter(inlineEl);
              newRange.setEndAfter(inlineEl);
            }
            sel.removeAllRanges();
            sel.addRange(newRange);
            return;
          }
        }
      }

      // 2. Arrow Left Escape from start of inline formatting tags
      if (e.key === 'ArrowLeft' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && editor) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          const inlineEl = getInlineFormattingParent(range.startContainer, editor);
          if (inlineEl && isCursorAtStartOfNode(range, inlineEl)) {
            e.preventDefault();
            let prevNode = inlineEl.previousSibling;
            if (!prevNode || prevNode.nodeType !== Node.TEXT_NODE) {
              const textNode = document.createTextNode('\u200B');
              inlineEl.parentNode?.insertBefore(textNode, inlineEl);
              prevNode = textNode;
            }
            const newRange = document.createRange();
            newRange.setStart(prevNode, 0);
            newRange.setEnd(prevNode, 0);
            sel.removeAllRanges();
            sel.addRange(newRange);
            return;
          }
        }
      }

      // 3. Live delimiter conversion on typing closing backtick `
      if (e.key === '`' && !e.ctrlKey && !e.metaKey && editor) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          if (
            range.collapsed &&
            range.startContainer.nodeType === Node.TEXT_NODE &&
            // Backticks inside a code block are literal code, not inline-code markers.
            !closestInEditor(range.startContainer, 'pre', editor)
          ) {
            const textNode = range.startContainer;
            const fullText = textNode.textContent || '';
            const beforeCursor = fullText.slice(0, range.startOffset);
            const lastBacktickIdx = beforeCursor.lastIndexOf('`');

            if (lastBacktickIdx !== -1) {
              const codeText = beforeCursor.slice(lastBacktickIdx + 1);
              if (codeText.length > 0 && !codeText.includes('\n')) {
                e.preventDefault();
                const textBefore = beforeCursor.slice(0, lastBacktickIdx);
                const textAfter = fullText.slice(range.startOffset);

                const codeEl = document.createElement('code');
                codeEl.className =
                  'bg-[var(--theme-bg-surface-hover)] text-amber-700 dark:text-[#ECB22E] px-1.5 py-0.5 rounded font-mono text-xs border border-[var(--theme-border)] font-medium';
                codeEl.textContent = codeText;

                const parent = textNode.parentNode;
                if (parent) {
                  const frag = document.createDocumentFragment();
                  if (textBefore) frag.appendChild(document.createTextNode(textBefore));
                  frag.appendChild(codeEl);
                  const postNode = document.createTextNode('\u200B' + textAfter);
                  frag.appendChild(postNode);

                  parent.replaceChild(frag, textNode);

                  const newRange = document.createRange();
                  newRange.setStart(postNode, 1);
                  newRange.setEnd(postNode, 1);
                  sel.removeAllRanges();
                  sel.addRange(newRange);

                  if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
                  return;
                }
              }
            }
          }
        }
      }

      // 4. Space after inline code tag OR space after "- / * / •" to create bullet list
      if (e.key === ' ' && !e.shiftKey && !e.ctrlKey && !e.metaKey && editor) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          const inlineEl = getInlineFormattingParent(range.endContainer, editor);

          // If at end of code tag, exit code tag and insert regular space
          if (inlineEl && inlineEl.tagName.toLowerCase() === 'code' && isCursorAtEndOfNode(range, inlineEl)) {
            e.preventDefault();
            let nextNode = inlineEl.nextSibling;
            if (!nextNode || nextNode.nodeType !== Node.TEXT_NODE) {
              const textNode = document.createTextNode(' ');
              inlineEl.parentNode?.insertBefore(textNode, inlineEl.nextSibling);
              nextNode = textNode;
            } else {
              nextNode.textContent = ' ' + (nextNode.textContent || '').replace(/^\u200B/, '');
            }
            const newRange = document.createRange();
            newRange.setStart(nextNode, 1);
            newRange.setEnd(nextNode, 1);
            sel.removeAllRanges();
            sel.addRange(newRange);
            if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
            return;
          }

          // Auto-convert "- " / "• " / "* " into bullet list
          const node = sel.anchorNode;
          const parentLi = node instanceof HTMLElement ? node.closest('li') : node?.parentElement?.closest('li');
          if (!parentLi) {
            const text = node?.textContent || '';
            const offset = sel.anchorOffset;
            if ((text === '-' || text === '•' || text === '*') && offset === 1) {
              e.preventDefault();
              if (node && node.nodeType === Node.TEXT_NODE) {
                node.textContent = '';
              }
              document.execCommand('insertUnorderedList');
              if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
              return;
            }

            // Auto-convert typed URL before space into a clickable link
            if (node && node.nodeType === Node.TEXT_NODE && offset > 0) {
              const textBefore = text.slice(0, offset);
              const urlMatch = textBefore.match(/(https?:\/\/[^\s]+)$/);
              if (urlMatch) {
                const url = urlMatch[1];
                const urlStart = textBefore.lastIndexOf(url);
                const parentA = node.parentElement?.closest('a');
                if (!parentA) {
                  e.preventDefault();
                  const fullText = node.textContent || '';
                  const beforeUrl = fullText.slice(0, urlStart);
                  const afterUrl = fullText.slice(offset);

                  node.textContent = beforeUrl;

                  const linkEl = document.createElement('a');
                  linkEl.href = url;
                  linkEl.target = '_blank';
                  linkEl.rel = 'noreferrer';
                  linkEl.className = 'text-blue-600 dark:text-blue-400 underline hover:opacity-80';
                  linkEl.textContent = url;

                  const spaceNode = document.createTextNode(' ' + afterUrl);
                  node.parentNode?.insertBefore(linkEl, node.nextSibling);
                  linkEl.parentNode?.insertBefore(spaceNode, linkEl.nextSibling);

                  const newRange = document.createRange();
                  newRange.setStart(spaceNode, 1);
                  newRange.setEnd(spaceNode, 1);
                  sel.removeAllRanges();
                  sel.addRange(newRange);

                  if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
                  return;
                }
              }
            }
          }
        }
      }

      // Mention Autocomplete Keyboard Navigation
      if (mentionState.isOpen && filteredMentionUsers.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedMentionIdx((prev) => (prev + 1) % filteredMentionUsers.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedMentionIdx((prev) => (prev - 1 + filteredMentionUsers.length) % filteredMentionUsers.length);
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const target = filteredMentionUsers[selectedMentionIdx];
          if (target) {
            handleSelectMention(target);
          }
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setMentionState((prev) => ({ ...prev, isOpen: false }));
          return;
        }
      }

      // 5. Enter key handling: Continue bullet lists on next line OR submit message
      if (e.key === 'Enter') {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && editor) {
          const range = sel.getRangeAt(0);
          const node = sel.anchorNode;
          const parentLi = node instanceof HTMLElement ? node.closest('li') : node?.parentElement?.closest('li');

          if (parentLi && editor.contains(parentLi)) {
            e.preventDefault();
            const liRawText = parentLi.textContent?.replace(/\u200B/g, '').trim() || '';

            // If empty bullet: exit bullet list
            if (!liRawText) {
              const parentList = parentLi.parentElement; // <ul> or <ol>
              parentLi.remove();
              const newDiv = document.createElement('div');
              newDiv.innerHTML = '<br>';
              if (parentList && parentList.nextSibling) {
                parentList.parentNode?.insertBefore(newDiv, parentList.nextSibling);
              } else if (parentList && parentList.parentNode) {
                parentList.parentNode.appendChild(newDiv);
              } else {
                editor.appendChild(newDiv);
              }
              const newRange = document.createRange();
              newRange.setStart(newDiv, 0);
              newRange.setEnd(newDiv, 0);
              sel.removeAllRanges();
              sel.addRange(newRange);
            } else {
              // Create next bullet <li>
              const newLi = document.createElement('li');
              const splitRange = document.createRange();
              splitRange.selectNodeContents(parentLi);
              splitRange.setStart(range.endContainer, range.endOffset);
              const trailingFrag = splitRange.extractContents();

              if (trailingFrag.textContent?.trim() || trailingFrag.childNodes.length > 0) {
                newLi.appendChild(trailingFrag);
              } else {
                newLi.innerHTML = '<br>';
              }

              parentLi.parentNode?.insertBefore(newLi, parentLi.nextSibling);

              const newRange = document.createRange();
              newRange.setStart(newLi, 0);
              newRange.setEnd(newLi, 0);
              sel.removeAllRanges();
              sel.addRange(newRange);
            }

            if (onTyping) onTyping(editor.innerText.replace(/\u200B/g, ''));
            return;
          }
        }

        // Outside list: Shift+Enter inserts newline, plain Enter submits
        if (!e.shiftKey) {
          e.preventDefault();
          if (onSubmit) onSubmit();
          return;
        }
      }

      // Keyboard Formatting Shortcuts
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'b' || e.key === 'B') {
          e.preventDefault();
          executeCommand('bold');
          return;
        }
        if (e.key === 'i' || e.key === 'I') {
          e.preventDefault();
          executeCommand('italic');
          return;
        }
        if (e.key === 'u' || e.key === 'U') {
          e.preventDefault();
          executeCommand('underline');
          return;
        }
        if (e.key === 'e' || e.key === 'E') {
          e.preventDefault();
          handleFormatInlineCode();
          return;
        }
      }

      if (onKeyDown) {
        onKeyDown(e);
      }
    };

    const handleInput = () => {
      if (editorRef.current && onTyping) {
        onTyping(editorRef.current.innerText.replace(/\u200B/g, ''));
      }
      checkMentionTrigger(true);
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      // 1. Check if clipboard contains files (e.g. copied screenshot, image, file)
      const items = e.clipboardData?.items;
      if (items && items.length > 0) {
        const files: File[] = [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.kind === 'file') {
            const file = item.getAsFile();
            if (file) {
              files.push(file);
            }
          }
        }

        if (files.length > 0 && onPasteFiles) {
          e.preventDefault();
          onPasteFiles(namePastedFiles(files));
          return;
        }
      }

      // 2. Also check e.clipboardData.files directly
      if (e.clipboardData?.files && e.clipboardData.files.length > 0 && onPasteFiles) {
        const fileList = Array.from(e.clipboardData.files);
        if (fileList.length > 0) {
          e.preventDefault();
          onPasteFiles(namePastedFiles(fileList));
          return;
        }
      }

      // 3. Auto-link pasted URLs (e.g., https://... or http://...)
      const pastedText = e.clipboardData?.getData('text/plain') || '';
      const urlRegex = /^https?:\/\/[^\s]+$/i;
      if (pastedText && urlRegex.test(pastedText.trim())) {
        e.preventDefault();
        const cleanUrl = pastedText.trim();
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();

          const linkEl = document.createElement('a');
          linkEl.href = cleanUrl;
          linkEl.target = '_blank';
          linkEl.rel = 'noreferrer';
          linkEl.className = 'text-blue-600 dark:text-blue-400 underline hover:opacity-80';
          linkEl.textContent = cleanUrl;

          range.insertNode(linkEl);

          // Add trailing space / zero-width separator so typing continues normally outside the <a> tag
          const postNode = document.createTextNode(' ');
          linkEl.parentNode?.insertBefore(postNode, linkEl.nextSibling);

          const newRange = document.createRange();
          newRange.setStartAfter(postNode);
          newRange.setEndAfter(postNode);
          sel.removeAllRanges();
          sel.addRange(newRange);

          if (editorRef.current && onTyping) {
            onTyping(editorRef.current.innerText.replace(/\u200B/g, ''));
          }
          return;
        }
      }

      // Allow default text paste flow, but update typing state on next tick
      setTimeout(() => {
        if (editorRef.current && onTyping) {
          onTyping(editorRef.current.innerText.replace(/\u200B/g, ''));
        }
      }, 0);
    };

    const toolbarGroups: { format: Format; title: string; icon: React.ReactNode; run: () => void }[][] = [
      [
        { format: 'bold', title: 'Bold (Ctrl+B)', icon: <Bold size={14} />, run: () => executeCommand('bold') },
        { format: 'italic', title: 'Italic (Ctrl+I)', icon: <Italic size={14} />, run: () => executeCommand('italic') },
        { format: 'strike', title: 'Strikethrough', icon: <Strikethrough size={14} />, run: () => executeCommand('strikeThrough') },
      ],
      [
        { format: 'h1', title: 'Heading 1', icon: <Heading1 size={14} />, run: () => handleFormatHeading(1) },
        { format: 'h2', title: 'Heading 2', icon: <Heading2 size={14} />, run: () => handleFormatHeading(2) },
      ],
      [
        { format: 'ul', title: 'Bullet List', icon: <List size={14} />, run: () => executeCommand('insertUnorderedList') },
        { format: 'ol', title: 'Numbered List', icon: <ListOrdered size={14} />, run: () => executeCommand('insertOrderedList') },
        { format: 'quote', title: 'Blockquote', icon: <Quote size={14} />, run: () => executeCommand('formatBlock', '<blockquote>') },
      ],
      [
        { format: 'code', title: 'Inline Code', icon: <Code size={14} />, run: handleFormatInlineCode },
        { format: 'codeBlock', title: 'Code Block', icon: <FileCode size={14} />, run: handleFormatCodeBlock },
        { format: 'link', title: 'Link', icon: <LinkIcon size={14} />, run: handleFormatLink },
      ],
    ];

    return (
      <div className={`relative flex flex-col w-full ${className}`}>
        {/* Live Format Toolbar */}
        {showToolbar && (
          <div className="flex items-center gap-0.5 px-2.5 py-1.5 bg-[var(--theme-bg-surface)] border-b border-[var(--theme-border)] overflow-x-auto select-none">
            {toolbarGroups.map((group, i) => (
              <React.Fragment key={i}>
                {i > 0 && <span className="w-px h-4 bg-[var(--theme-bg-surface-hover)] mx-1 shrink-0" />}
                {group.map(({ format, title, icon, run }) => (
                  <ToolbarButton
                    key={format}
                    title={title}
                    active={activeFormats.has(format)}
                    onClick={() => {
                      run();
                      // Formatting switched on at an empty caret doesn't move the selection, so no selectionchange fires
                      refreshActiveFormats();
                    }}
                  >
                    {icon}
                  </ToolbarButton>
                ))}
              </React.Fragment>
            ))}
          </div>
        )}

        {/* Live ContentEditable Typing Area */}
        <div className="relative w-full">
          {/* Floating Mention Autocomplete Popover */}
          {mentionState.isOpen && filteredMentionUsers.length > 0 && (
            <div className="absolute bottom-full mb-2 left-2 sm:left-4 z-50 w-72 max-h-56 bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100">
              <div className="px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--theme-text-muted)] border-b border-[var(--theme-border)] bg-[var(--theme-bg-surface)] flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-slack-green">
                  <AtSign size={12} />
                  Members
                </span>
                <span className="text-[9px] text-[var(--theme-text-muted)] font-normal">
                  ↑↓ to navigate • ↵ to select
                </span>
              </div>
              <div className="flex-1 overflow-y-auto max-h-48 py-1 divide-y divide-[var(--theme-border)]">
                {filteredMentionUsers.map((u, idx) => (
                  <div
                    key={u.id}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectMention(u);
                    }}
                    className={`flex items-center gap-2.5 px-3 py-1.5 cursor-pointer text-xs transition ${
                      idx === selectedMentionIdx
                        ? 'bg-slack-activeChannel text-white font-semibold'
                        : 'text-[var(--theme-text)] hover:bg-[var(--theme-bg-surface-hover)]'
                    }`}
                  >
                    {u === CHANNEL_MENTION || u.isGroup ? (
                      <span className="shrink-0 w-5 h-5 rounded flex items-center justify-center bg-[var(--theme-bg-surface-hover)]">
                        <Users size={12} />
                      </span>
                    ) : (
                      <div className="relative shrink-0">
                        <Avatar name={u.displayName || u.username} src={u.avatarUrl} size={20} />
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ring-1 ring-[var(--theme-bg-surface)] ${
                            u.status === 'ONLINE' ? 'bg-slack-green' : 'bg-gray-500'
                          }`}
                        />
                      </div>
                    )}
                    <div className="flex-1 min-w-0 flex items-center gap-1.5">
                      <span className="truncate font-medium">{u.displayName}</span>
                      <span
                        className={`text-[10px] truncate ${
                          idx === selectedMentionIdx ? 'text-[var(--theme-text)]' : 'text-[var(--theme-text-muted)]'
                        }`}
                      >
                        @{u.username}
                        {u.isGroup && u.memberCount !== undefined && ` · ${u.memberCount} ${u.memberCount === 1 ? 'person' : 'people'}`}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div
            ref={editorRef}
            contentEditable
            onPaste={handlePaste}
            onKeyDown={handleEditorKeyDown}
            onInput={handleInput}
            onKeyUp={() => {
              checkMentionTrigger();
              // Ctrl+B / Ctrl+I at an empty caret change formatting without moving the selection
              refreshActiveFormats();
            }}
            onClick={() => checkMentionTrigger()}
            style={{ minHeight, color: 'var(--theme-text-primary)' }}
            data-placeholder={placeholder}
            className="w-full bg-transparent px-[14px] py-[13px] text-sm focus:outline-none overflow-y-auto max-h-60 leading-5 font-sans empty:before:content-[attr(data-placeholder)] empty:before:text-[var(--theme-text-muted)] empty:before:pointer-events-none [&_h1]:text-lg [&_h1]:font-bold [&_h1]:my-1 [&_h2]:text-base [&_h2]:font-bold [&_h2]:my-1 [&_b]:font-bold [&_strong]:font-bold [&_i]:italic [&_ul]:list-disc [&_ul]:list-inside [&_ul]:my-1 [&_ol]:list-decimal [&_ol]:list-inside [&_ol]:my-1 [&_blockquote]:border-l-4 [&_blockquote]:border-[var(--theme-primary)] [&_blockquote]:px-2.5 [&_blockquote]:py-1 [&_blockquote]:my-1 [&_blockquote]:rounded-r [&_blockquote]:italic [&_a]:text-[var(--theme-primary-hover)] [&_a]:underline"
          />
        </div>
      </div>
    );
  }
);

RichTextEditor.displayName = 'RichTextEditor';
