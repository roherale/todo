import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cspAllows, loadedAssets, pageProblems } from './check-web-build.js';

const page = (head: string, body = '<app-root></app-root><script src="main-1.js" type="module"></script>') =>
  `<!doctype html><html><head><base href="/"><style>body{margin:0}</style>${head}</head><body>${body}</body></html>`;
const good = page('<link rel="stylesheet" href="styles-1.css">');

describe('built page check', () => {
  it('UC-DEPLOY-14: a page with same-origin scripts, blocking stylesheet links and inline styles passes', () => {
    expect(pageProblems(good)).toEqual([]);
    expect(pageProblems(page('<link rel="stylesheet" href="s.css" media=" ALL "><link rel="stylesheet" href="u.css" media="Screen"><link rel="stylesheet" href="t.css" media="screen"><link rel="icon" href="favicon.ico">'))).toEqual([]);
    expect(pageProblems(page('<link rel="stylesheet" href="s.css">', '<p style="color:red">x</p><script src="a.js"></script>'))).toEqual([]);
  });

  it('UC-DEPLOY-14: the page that broke production (a print-media stylesheet swapped in by an inline script) fails on both counts', () => {
    const broken = page(
      '<link rel="stylesheet" href="styles-1.css" media="print" data-beasties-media="all"><noscript><link rel="stylesheet" href="styles-1.css"></noscript>',
      "<app-root></app-root><script src=\"main-1.js\" type=\"module\"></script><script>document.querySelectorAll('link[data-beasties-media]').forEach(function(l){l.media='all'})</script>",
    );
    const problems = pageProblems(broken);
    expect(problems).toContain('inline script');
    expect(problems.some((p) => p.includes('not a blocking link'))).toBe(true);
  });

  it('UC-DEPLOY-14: any inline script fails, whatever its type or attributes, and so does one with both a source and code', () => {
    expect(pageProblems(page('', '<script>alert(1)</script>'))).toEqual(['inline script']);
    expect(pageProblems(page('', '<script type="module">import("./x.js")</script>'))).toEqual(['inline script']);
    expect(pageProblems(page('', '<SCRIPT>x</SCRIPT>'))).toEqual(['inline script']);
    expect(pageProblems(page('', '<script src="a.js">run()</script>'))).toEqual(['script with both a source and inline code']);
    expect(pageProblems(page('', '<script src="a.js"></script><script src="b.js">  </script>'))).toEqual([]);
  });

  it('UC-DEPLOY-14: an event-handler attribute on any tag fails, in any case and quoting', () => {
    for (const tag of ['<body onload="x()">', '<img src="a.png" onerror=x()>', "<a href=\"/\" onClick='x()'>", '<link rel="stylesheet" href="s.css" onload="this.media=\'all\'">']) {
      const problems = pageProblems(page('', tag));
      expect(problems.length, tag).toBeGreaterThan(0);
      expect(problems.join(), tag).toMatch(/event-handler attribute on[a-z]+/);
    }
    // Attributes that merely start with the same letters, or sit in text, are not handlers.
    expect(pageProblems(page('', '<details open role="group" ontology-x="1"></details>'))).toEqual(['event-handler attribute ontology-x on <details>']);
    expect(pageProblems(page('', '<details open role="group"></details>'))).toEqual([]);
    expect(pageProblems(page('', '<div data-online="1" one="2">onload="x" is text</div>'))).toEqual(['event-handler attribute one on <div>']);
  });

  it('UC-DEPLOY-14: a javascript: URL fails, even with mixed case, tabs or line breaks inside the scheme', () => {
    for (const url of ['javascript:alert(1)', 'JavaScript:x', ' java\tscript:x', 'jav\nascript:x']) {
      expect(pageProblems(page('', `<a href="${url}">x</a>`)), JSON.stringify(url)).toEqual(['javascript: URL in href on <a>']);
    }
    expect(pageProblems(page('', '<form action="javascript:x()"></form>'))).toEqual(['javascript: URL in action on <form>']);
    expect(pageProblems(page('', '<a href="/javascript:x">x</a><a href="#">y</a>'))).toEqual([]);
  });

  it('UC-DEPLOY-14: a stylesheet link that is not blocking fails: print or other media, or a preload', () => {
    for (const media of ['print', 'PRINT', 'screen and (min-width: 1px)', 'not all', 'speech']) {
      const problems = pageProblems(page(`<link rel="stylesheet" href="s.css" media="${media}">`));
      expect(problems.length, media).toBe(1);
      expect(problems[0], media).toContain('not a blocking link');
    }
    expect(pageProblems(page('<link rel="preload" as="style" href="s.css">'))).toEqual(['stylesheet s.css is preloaded instead of linked']);
    expect(pageProblems(page('<link rel="alternate stylesheet" href="s.css" media="print">')).length).toBe(1);
    expect(pageProblems(page('<link rel="preload" as="font" href="f.woff2"><link rel="stylesheet" href="s.css" media="">'))).toEqual([]);
  });

  it('UC-DEPLOY-14: a script or stylesheet from another origin fails, whatever the spelling; same-origin paths pass', () => {
    for (const url of ['https://cdn.example.test/a.js', 'http://x.test/a.js', '//cdn.example.test/a.js', 'data:text/javascript,1', 'blob:abc']) {
      expect(pageProblems(page('', `<script src="${url}"></script>`)), url).toEqual([`script ${url} comes from another origin`]);
      expect(pageProblems(page(`<link rel="stylesheet" href="${url}">`)), url).toEqual([`stylesheet ${url} comes from another origin`]);
    }
    expect(pageProblems(page('<link rel="stylesheet" href="/a/s.css">', '<script src="./m.js"></script><script src="../n.js"></script>'))).toEqual([]);
    expect(pageProblems(page('', '<a href="https://example.test/">link</a><img src="https://example.test/i.png">'))).toEqual([]);
  });

  it('UC-DEPLOY-14: tags inside comments are ignored, and the page is read tag by tag whatever the whitespace or case', () => {
    expect(pageProblems(page('<!-- <script>x</script> <link rel="stylesheet" href="s.css" media="print"> -->'))).toEqual([]);
    expect(pageProblems(page('<LINK\n  REL="stylesheet"\n  HREF="s.css"\n  MEDIA="print">')).length).toBe(1);
    expect(pageProblems(page('<link rel="stylesheet" href="s.css" title="a > b" media="print">')).length).toBe(1);
  });

  it('UC-DEPLOY-14: the built page in the repository passes', () => {
    expect(pageProblems(builtPage())).toEqual([]);
  });

  it('UC-DEPLOY-14: loaded assets are the scripts and stylesheets, resolved against the base', () => {
    const html = page('<link rel="stylesheet" href="s.css"><link rel="icon" href="f.ico"><link rel="preload" as="style" href="p.css">', '<script src="a.js"></script><script>inline()</script><script src="/x/b.js"></script>');
    expect(loadedAssets(html)).toEqual({ scripts: ['/a.js', '/x/b.js'], styles: ['/s.css'] });
    expect(loadedAssets('<base href="/app/"><script src="m.js"></script><link rel="stylesheet" href="s.css">')).toEqual({ scripts: ['/app/m.js'], styles: ['/app/s.css'] });
    expect(loadedAssets('<script src="m.js"></script>')).toEqual({ scripts: ['/m.js'], styles: [] });
  });

  it('UC-DEPLOY-15: the header reading allows same-origin files and inline code only where the header says so', () => {
    const csp = "default-src 'self';img-src 'self' https:;script-src 'self';style-src 'self' https: 'unsafe-inline'";
    expect(cspAllows(csp, 'script-src', 'same-origin')).toBe(true);
    expect(cspAllows(csp, 'script-src', 'inline')).toBe(false);
    expect(cspAllows(csp, 'style-src', 'same-origin')).toBe(true);
    expect(cspAllows(csp, 'style-src', 'inline')).toBe(true);
    // A missing directive falls back to default-src.
    expect(cspAllows("default-src 'self'", 'style-src', 'inline')).toBe(false);
    expect(cspAllows("default-src 'none'", 'script-src', 'same-origin')).toBe(false);
    expect(cspAllows("script-src 'none'; default-src 'self'", 'script-src', 'same-origin')).toBe(false);
    expect(cspAllows("default-src 'self'; script-src https://cdn.example.test", 'script-src', 'same-origin')).toBe(false);
    expect(cspAllows("script-src 'self' 'unsafe-inline'", 'script-src', 'inline')).toBe(true);
    // Only the first of a repeated directive counts.
    expect(cspAllows("script-src 'self'; script-src 'none'", 'script-src', 'same-origin')).toBe(true);
    expect(cspAllows("script-src 'none'; script-src 'self'", 'script-src', 'same-origin')).toBe(false);
    // No policy at all restricts nothing.
    expect(cspAllows('', 'script-src', 'same-origin')).toBe(true);
  });
});

/** The web build output. A missing build fails the test: it is never skipped. */
function builtPage(): string {
  return readFileSync(new URL('../../packages/web/dist/web/browser/index.html', import.meta.url), 'utf8');
}
