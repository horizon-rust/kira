// An error reduced to what may be logged or shown: its name, HTTP status, Discord code and a short message. Never
// the error object itself: discord.js errors carry the request URL and body, and an interaction's URL holds its token.
const TOKENISH = /[A-Za-z0-9_\-.]{48,}/g;
export function safeError(e) {
  const name = /^[A-Za-z]{1,40}$/.test(e?.name ?? '') ? e.name : 'Error';
  const parts = [name];
  if (Number.isInteger(e?.status)) parts.push(`status ${e.status}`);
  if (Number.isInteger(e?.code) || /^[A-Z_]{1,40}$/.test(String(e?.code ?? ''))) parts.push(`code ${e.code}`);
  const message = String(e?.message ?? e ?? '')
    .replace(/\bhttps?:\/\/\S+/gi, '[url]')
    .replace(/\/(?:interactions|webhooks)\/\S+/gi, '[route]')
    .replace(TOKENISH, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return message ? `${parts.join(' ')}: ${message}` : parts.join(' ');
}
