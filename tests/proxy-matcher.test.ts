import { describe, expect, it } from 'vitest';
import { config } from '@/proxy';

/** Next compiles each matcher as an anchored regular expression over the path. */
const [source] = config.matcher;
const runs = (path: string) => new RegExp(`^${source}$`).test(path);

describe('proxy matcher: which requests go through the login check', () => {
  it('is written with real escaped dots (a lone backslash-dot in a string literal becomes "any character")', () => {
    expect(source).toContain('\\.');
  });

  it('covers every page, API route and export', () => {
    for (const p of ['/', '/login', '/amazon', '/planner', '/sku-master/new', '/sku-master/0b8f0a5e', '/api/export/amazon-plan', '/users', '/no-access'])
      expect(runs(p), p).toBe(true);
  });

  it('skips only Next assets and real image files', () => {
    for (const p of ['/_next/static/chunks/app.js', '/_next/image', '/favicon.ico', '/logo.svg', '/public/photo.png', '/a/b/pic.jpg', '/pic.jpeg', '/anim.gif', '/hero.webp', '/x.ico'])
      expect(runs(p), p).toBe(false);
  });

  it('does NOT skip a route that merely ends in the letters of an image type', () => {
    for (const p of ['/amazon-svg', '/reports/ico', '/settings/png', '/planning-jpg', '/favicon-ico', '/faviconxico', '/api/export/webp', '/gif'])
      expect(runs(p), p).toBe(true);
  });

  it('does NOT skip a path that has an image name in the middle, or only a different extension', () => {
    for (const p of ['/logo.svg/edit', '/favicon.ico/x', '/data.csv', '/report.xlsx', '/export.png.php'])
      expect(runs(p), p).toBe(true);
  });
});
