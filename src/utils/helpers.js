export function formatDate(date) {
  if (!date?.year) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[(date.month || 1) - 1]} ${date.day || ''} ${date.year}`.trim();
}

export function stripHtml(html) {
  if (!html) return '';
  return html.replace(/<[^>]*>/g, '');
}

export function mediaErrorMessage(error) {
  if (!error) return null;
  const detail = error.code ? ` (error code ${error.code}: ${error.message || 'unknown error'})` : '';
  return `Video cannot be played${detail}`;
}

export function streamErrorMessage(httpCode, details) {
  if (httpCode === 429) return 'The video host is busy (HTTP 429) — wait a few minutes, then try again';
  if (httpCode) return `Stream blocked by the video host (HTTP ${httpCode}) — try a different server or episode`;
  return `Network error: ${details || 'connection failed'}`;
}
