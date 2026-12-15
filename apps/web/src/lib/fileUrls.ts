const SERVER_URL = (process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:4000').replace(/\/$/, '');

/** Absolute URL of a stored file (attachments carry server-relative paths). */
export const fileHref = (url: string) => {
  if (!url) return '';
  if (url.startsWith('http')) return url;
  return `${SERVER_URL}${url.startsWith('/') ? '' : '/'}${url}`;
};

/** Same file, served as an attachment so the browser saves it. */
export const downloadHref = (url: string) => {
  const base = fileHref(url);
  return `${base}${base.includes('?') ? '&' : '?'}download=1`;
};
