import { marked } from 'marked';
import DOMPurify from 'dompurify';

// Configure marked with GitHub Flavored Markdown (tables, tasklists, autolinks)
// and soft line breaks (breaks: true) so single newlines naturally create line breaks,
// exactly like professional AI chat platforms (ChatGPT, Claude, GitHub).
marked.setOptions({
  gfm: true,
  breaks: true,
});

const SAFE_LINK_RE = /^(?:https?:|mailto:)/i;

// Enforce safe link attributes and block javascript:/data:/file: hrefs after sanitization.
let hookInstalled = false;
function ensureSanitizerHooks() {
  if (hookInstalled || typeof window === 'undefined') return;
  hookInstalled = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = (node.getAttribute('href') || '').trim();
      if (!SAFE_LINK_RE.test(href)) {
        node.removeAttribute('href');
      } else {
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cleanDSMLTags(text: string): string {
  if (!text) return '';
  let out = text;

  // 1) Whole envelope if the model wrapped its tool block.
  out = out.replace(/<\/?[|｜]?DSMLtool_calls[|｜]?>?[\s\S]*?<\/?[|｜]?DSMLtool_calls[|｜]?>/gi, '');

  // 2) Complete paired invoke/parameter blocks.
  const paired = /<[|｜]\s*DSML\s*[|｜]\s*invoke\b[\s\S]*?<\/[|｜]\s*DSML\s*[|｜]\s*invoke\s*>/gi;
  let prev: string;
  do {
    prev = out;
    out = out.replace(paired, '');
  } while (out !== prev);

  // 3) Any leftover lone <DSML ...> opener
  out = out.replace(/<[|｜]\s*DSML[^>]*?(?:\n|$)/gi, '');

  // 4) Clean up leftover stray end-tags.
  out = out.replace(/<\/[|｜]\s*DSML[^>]*>/gi, '');

  return out;
}

/**
 * Fixes common streaming markdown anomalies (unclosed code fences or dangling bold tags)
 * so live streaming doesn't render broken markup.
 */
function autoCloseMarkdown(text: string): string {
  let s = text;

  // Close unclosed code fences
  const codeBlockCount = (s.match(/```/g) || []).length;
  if (codeBlockCount % 2 !== 0) {
    s += '\n```';
  }

  // Close dangling bold `**` at end of text if unclosed
  const boldMatches = s.match(/\*\*/g) || [];
  if (boldMatches.length % 2 !== 0) {
    // If it's a heading-like bold e.g. "**可以访问!\n", close it before newline
    const lastIdx = s.lastIndexOf('**');
    const after = s.slice(lastIdx + 2);
    if (!after.includes('**')) {
      if (after.includes('\n')) {
        const nlIdx = s.indexOf('\n', lastIdx);
        s = s.slice(0, nlIdx) + '**' + s.slice(nlIdx);
      } else {
        s += '**';
      }
    }
  }

  return s;
}

/**
 * Production-grade sanitized Markdown renderer powered by `marked` + `DOMPurify`.
 * Supports full GFM (tables, blockquotes, nested lists, headings, inline code, code blocks)
 * while strictly blocking XSS payloads and unsafe URI schemes.
 */
export function renderMarkdown(rawMd: string): string {
  if (!rawMd) return '';
  const cleaned = cleanDSMLTags(rawMd);
  if (!cleaned.trim()) return '';

  const readyMd = autoCloseMarkdown(cleaned);

  try {
    ensureSanitizerHooks();
    const html = marked.parse(readyMd) as string;
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'button', 'script'],
      FORBID_ATTR: ['style'],
      ALLOWED_URI_REGEXP: SAFE_LINK_RE,
    });
  } catch (e) {
    console.warn('marked parse error:', e);
    return escapeHtml(cleaned);
  }
}
