import { NodeHtmlMarkdown } from 'node-html-markdown';

// The server and web store messages as markdown (see htmlToMarkdown in apps/web/.../RichTextEditor.tsx),
// but react-native-enriched-html emits HTML. Underline has no markdown form, so only its text survives.
const converter = new NodeHtmlMarkdown({
  bulletMarker: '-',
  strongDelimiter: '**',
  emDelimiter: '*',
  codeFence: '```',
  maxConsecutiveNewlines: 2,
});

// The editor's custom <codeblock> holds one line per row; turn it into a standard <pre><code>.
const CODEBLOCK = /<codeblock>([\s\S]*?)<\/codeblock>/g;
// A picked @mention: <mention text="Olivia Bennett" indicator="@" username="olivia">…</mention>.
const MENTION = /<mention\b[^>]*\btext="([^"]*)"[^>]*>[\s\S]*?<\/mention>/g;
// Letters only, so the converter leaves it alone; swapped back for the mention after conversion.
const placeholder = (i: number) => `ORBITMENTION${i}X`;

export function htmlToMarkdown(html: string): string {
  // Mentions go out as plain "@Name", the form web writes and the server matches. Kept out of the converter, which
  // would escape a username's "_" ("@john\_doe") and break the match.
  const mentions: string[] = [];
  const prepared = html
    .replace(/​/g, '')
    .replace(MENTION, (_, text: string) => {
      mentions.push(`@${text.replace(/^@/, '')}`);
      return placeholder(mentions.length - 1);
    })
    .replace(CODEBLOCK, (_, inner: string) => {
      const lines = inner
        .replace(/<\/p>\s*<p[^>]*>/g, '\n')
        .replace(/<\/?p[^>]*>/g, '')
        .replace(/<br\s*\/?>/g, '\n')
        .trim();
      return `<pre><code>${lines}</code></pre>`;
    });
  return mentions
    .reduce((md, mention, i) => md.replace(placeholder(i), () => mention), converter.translate(prepared))
    .trim();
}
