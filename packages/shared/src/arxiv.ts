const NEW_STYLE_RE = /^(\d{4}\.\d{4,5})(?:v\d+)?$/i;
const OLD_STYLE_RE = /^([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?$/i;

/**
 * Extracts a canonical arXiv ID (without version suffix) from an arXiv URL,
 * prefixed string (`arXiv:...`), or bare ID.
 *
 * Examples:
 * - "https://arxiv.org/abs/2612.05318v2" -> "2612.05318"
 * - "https://arxiv.org/pdf/1706.03762v7.pdf" -> "1706.03762"
 * - "https://arxiv.org/abs/hep-th/9901001v2" -> "hep-th/9901001"
 * - "1706.03762" -> "1706.03762"
 */
export function parseArxivId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let candidate = trimmed;

  // Handle full URLs
  if (/^https?:\/\//i.test(candidate)) {
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      return null;
    }

    const host = url.hostname.toLowerCase();
    if (host !== 'arxiv.org' && !host.endsWith('.arxiv.org')) {
      return null;
    }

    // Match /abs/<id>, /pdf/<id>(.pdf), /html/<id>, /src/<id>, /e-print/<id>
    const match = url.pathname.match(/^\/(?:abs|pdf|html|src|e-print)\/(.+?)\/?$/i);
    if (!match) {
      return null;
    }
    candidate = decodeURIComponent(match[1]);
  } else {
    // Strip optional "arXiv:" prefix
    candidate = candidate.replace(/^arxiv:\s*/i, '');
  }

  // Strip trailing ".pdf" if present
  candidate = candidate.replace(/\.pdf$/i, '').trim();

  const newMatch = candidate.match(NEW_STYLE_RE);
  if (newMatch) {
    return newMatch[1];
  }

  const oldMatch = candidate.match(OLD_STYLE_RE);
  if (oldMatch) {
    return oldMatch[1].toLowerCase();
  }

  return null;
}

export function buildArxivAbsUrl(arxivId: string): string {
  return `https://arxiv.org/abs/${arxivId}`;
}

export function buildArxivPdfUrl(arxivId: string): string {
  return `https://arxiv.org/pdf/${arxivId}.pdf`;
}
