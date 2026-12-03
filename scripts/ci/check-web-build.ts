import { readFileSync } from 'node:fs';

export interface Tag {
  name: string;
  attrs: Map<string, string>;
  /** Text between an opening script or style tag and its closing tag. */
  body: string;
}

const TAG = /<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Every tag in the page, comments removed. Attribute names are lower case. */
export function tagsOf(html: string): Tag[] {
  const source = html.replace(/<!--[\s\S]*?-->/g, '');
  const tags: Tag[] = [];
  for (const m of source.matchAll(TAG)) {
    const name = (m[1] as string).toLowerCase();
    const attrs = new Map<string, string>();
    for (const a of (m[2] as string).matchAll(ATTR)) {
      const key = (a[1] as string).toLowerCase();
      if (!attrs.has(key)) attrs.set(key, a[2] ?? a[3] ?? a[4] ?? '');
    }
    let body = '';
    if (name === 'script' || name === 'style') {
      const rest = source.slice((m.index ?? 0) + m[0].length);
      body = rest.slice(0, Math.max(0, rest.search(new RegExp(`</${name}\\s*>`, 'i'))));
    }
    tags.push({ name, attrs, body });
  }
  return tags;
}

const isBlockingMedia = (media: string | undefined): boolean => media === undefined || ['', 'all', 'screen'].includes(media.trim().toLowerCase());
const isStylesheet = (t: Tag): boolean => t.name === 'link' && (t.attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet');
const isStylePreload = (t: Tag): boolean =>
  t.name === 'link' && (t.attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('preload') && (t.attrs.get('as') ?? '').toLowerCase() === 'style';
const isOtherOrigin = (url: string): boolean => /^\s*(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(url);
/** Browsers ignore tabs, line breaks and other control characters or spaces inside a URL scheme. */
const withoutBlanks = (v: string): string => [...v].filter((c) => c.charCodeAt(0) > 32).join('');
const URL_ATTRS = ['href', 'src', 'action', 'formaction', 'data', 'xlink:href'];

/** What is wrong with a built page; an empty list means the page is safe under a same-origin-only header. */
export function pageProblems(html: string): string[] {
  const problems: string[] = [];
  for (const t of tagsOf(html)) {
    if (t.name === 'script' && !t.attrs.has('src')) problems.push('inline script');
    if (t.name === 'script' && t.attrs.has('src') && t.body.trim() !== '') problems.push('script with both a source and inline code');
    for (const [key, value] of t.attrs) {
      if (/^on[a-z]/.test(key)) problems.push(`event-handler attribute ${key} on <${t.name}>`);
      if (URL_ATTRS.includes(key) && withoutBlanks(value).toLowerCase().startsWith('javascript:')) {
        problems.push(`javascript: URL in ${key} on <${t.name}>`);
      }
    }
    if (isStylesheet(t) && !isBlockingMedia(t.attrs.get('media'))) problems.push(`stylesheet ${t.attrs.get('href') ?? ''} is not a blocking link (media="${t.attrs.get('media')}")`);
    if (isStylePreload(t)) problems.push(`stylesheet ${t.attrs.get('href') ?? ''} is preloaded instead of linked`);
    const ref = t.name === 'script' ? t.attrs.get('src') : isStylesheet(t) || isStylePreload(t) ? t.attrs.get('href') : undefined;
    if (ref !== undefined && isOtherOrigin(ref)) problems.push(`${t.name === 'script' ? 'script' : 'stylesheet'} ${ref} comes from another origin`);
  }
  return problems;
}

/** The paths of the scripts and stylesheets the page loads, resolved against its base. */
export function loadedAssets(html: string): { scripts: string[]; styles: string[] } {
  const tags = tagsOf(html);
  const base = tags.find((t) => t.name === 'base')?.attrs.get('href') ?? '/';
  const resolve = (ref: string): string => new URL(ref, new URL(base, 'http://page.invalid/')).pathname;
  const scripts = tags.filter((t) => t.name === 'script' && t.attrs.has('src')).map((t) => resolve(t.attrs.get('src') as string));
  const styles = tags.filter(isStylesheet).map((t) => resolve(t.attrs.get('href') ?? ''));
  return { scripts, styles };
}

export type Directive = 'script-src' | 'style-src';

/** Whether a Content-Security-Policy header lets a page load same-origin files of this kind, and run or apply inline ones. */
export function cspAllows(header: string, directive: Directive, what: 'same-origin' | 'inline'): boolean {
  const directives = new Map<string, string[]>();
  for (const part of header.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), values);
  }
  const values = directives.get(directive) ?? directives.get('default-src');
  if (!values) return true;
  return what === 'same-origin' ? values.includes("'self'") || values.includes('*') : values.includes("'unsafe-inline'");
}

function main(): void {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: check-web-build.ts <built index.html>');
    process.exit(2);
  }
  const problems = pageProblems(readFileSync(file, 'utf8'));
  if (problems.length > 0) {
    console.error(`The built page would be blocked or delayed by the security header:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith('check-web-build.ts')) main();
