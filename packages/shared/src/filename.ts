const MAX_TITLE_BASENAME_LEN = 120;

/**
 * Sanitizes a paper title into a safe, human-readable PDF filename:
 * "<Sanitized Title>.pdf".
 */
export function sanitizePdfFilename(title: string): string {
  let cleaned = title
    .normalize('NFC')
    // Replace newlines, tabs, and ASCII control chars with spaces
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    // Replace colon with readable separator
    .replace(/:/g, ' - ')
    // Strip remaining filesystem-unsafe characters
    .replace(/[/\\*?"<>|]/g, '')
    // Collapse whitespace
    .replace(/\s+/g, ' ')
    .trim();

  // Strip leading/trailing dots and spaces so we never produce hidden files or trailing dots
  cleaned = cleaned.replace(/^[.\s]+|[.\s]+$/g, '');

  if (cleaned.length > MAX_TITLE_BASENAME_LEN) {
    const sliced = cleaned.slice(0, MAX_TITLE_BASENAME_LEN);
    const lastSpace = sliced.lastIndexOf(' ');
    // Respect word boundary if it keeps at least 60% of the allowed length
    if (lastSpace >= Math.floor(MAX_TITLE_BASENAME_LEN * 0.6)) {
      cleaned = sliced.slice(0, lastSpace);
    } else {
      cleaned = sliced;
    }
    cleaned = cleaned.replace(/^[.\s-]+|[.\s-]+$/g, '');
  }

  if (!cleaned) {
    cleaned = 'Untitled Paper';
  }

  return `${cleaned}.pdf`;
}

/**
 * Validates that a PDF filename stored in meta.json is a safe bare filename
 * with no path separators or traversal sequences.
 */
export function isSafeBareFilename(filename: string): boolean {
  if (!filename || filename.length > 200) return false;
  if (filename.includes('/') || filename.includes('\\') || filename.includes('\0')) return false;
  if (filename === '.' || filename === '..' || filename.startsWith('.')) return false;
  if (!filename.toLowerCase().endsWith('.pdf')) return false;
  return true;
}
