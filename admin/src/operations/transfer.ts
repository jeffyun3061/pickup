import type { Content } from '../api';
import { navigate } from '../router';

type Draft = { gameId: string; title: string; points: string[]; url: string };
let reviewDraft: Draft | null = null;
let sourceId: string | null = null;

// Public article IDs and app-store locale parameters are meaningful. Inspect
// credential parameter names, including encoded keys and hash-based routes.
export function privateLink(value?: string | null) {
  if (!value) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(value.trim())) return true;
  const marker = value.search(/[?#]/);
  if (marker < 0) return false;
  const query = value.slice(marker);
  for (const part of query.split(/[?#&;]/)) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = new URLSearchParams(part.slice(0, i) + '=').keys().next().value ?? '';
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (/^(key|auth|authorization|bearer|password|passwd|pwd|secret|session|sessionid|jsessionid|cookie|sig|keypairid)$/.test(key) ||
      /(token|apikey|accesskey|accesskeyid|authkey|secretkey|clientsecret|signature|credential)$/.test(key)) return true;
  }
  return false;
}

export function officialLink(value?: string) {
  if (!value || !/^https?:\/\/[^/\\\s?#@]+(?:[/?#]|$)/i.test(value) ||
      /[\\\r\n\t]/.test(value) || privateLink(value)) return '';
  try {
    const link = new URL(value);
    return link.hostname && !link.username && !link.password ? link.href : '';
  } catch { return ''; }
}

export function publicLink(value: string): boolean {
  return officialLink(value).startsWith('https://');
}

export function needsAttention(item: Content) {
  return Boolean(item.link_broken || item.summary_status === 'failed' || item.needs_review_reason ||
    !publicLink(item.official_url) || !item.summary_points.some(p => p.trim()));
}

export function takeReviewDraft() {
  const value = reviewDraft;
  reviewDraft = null;
  return value;
}

export function openReview(filter: string, draft?: Draft) {
  sessionStorage.removeItem('piky.admin.editContentId');
  sessionStorage.setItem('piky.admin.reviewFilter', filter);
  reviewDraft = draft ?? null;
  navigate('contents');
}

export function openItem(item: Content) {
  reviewDraft = null;
  sessionStorage.removeItem('piky.admin.reviewFilter');
  sessionStorage.setItem('piky.admin.editContentId', item.id);
  navigate('contents');
}

export function openSource(id: string) {
  sourceId = id;
  navigate('ingest');
}

export function takeSource() {
  const id = sourceId;
  sourceId = null;
  return id;
}

export function clearTransfer() {
  reviewDraft = null;
  sourceId = null;
  sessionStorage.removeItem('piky.admin.reviewFilter');
  sessionStorage.removeItem('piky.admin.editContentId');
}
