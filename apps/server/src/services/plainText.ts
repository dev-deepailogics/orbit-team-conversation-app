/**
 * Message markdown → single-line plain text for surfaces that can't render it (push, desktop and in-app notifications).
 * ponytail: regex strip of the markdown Orbit emits, not a parser; exotic syntax may leave a stray symbol.
 */
export function toPlainText(markdown: string, maxLength?: number): string {
  const text = (markdown ?? '')
    .replace(/```\w*\n?([\s\S]*?)```/g, '$1') // code fences → their content
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links → label
    .replace(/^\s{0,3}(?:#{1,6}|>)\s?/gm, '') // headings, quotes
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '') // list markers
    .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, '$2') // bold, strike
    .replace(/(\*|_|`)(?=\S)([^\n]*?\S)\1/g, '$2') // italic, inline code
    .replace(/\s+/g, ' ')
    .trim();
  return maxLength && text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}
