import { describe, expect, it } from 'vitest';
import { guessRoleFromFilename } from '../../data/aliases';
import {
  extractCursorCandidates,
  extractSweezyNetSvgs,
  normalizeCursorUrl,
  parsePlingContentId,
  validatePublicUrl,
} from '../../../worker/resolver';
import { buildTar } from '../tarGzWriter';
import { untarSync } from '../tarReader';

describe('worker/resolver validatePublicUrl', () => {
  it('blocks loopback, private, link-local, metadata, and numeric IPs', () => {
    const blocked = [
      'http://localhost/foo.zip',
      'http://127.0.0.1/foo.zip',
      'http://10.0.0.1/a.cur',
      'http://172.16.5.4/a.cur',
      'http://192.168.1.2/a.cur',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]/a.cur',
      'http://[::ffff:127.0.0.1]/a.cur',
      'http://[::ffff:7f00:1]/a.cur',
      'http://2130706433/a.cur',
      'http://0x7f000001/a.cur',
      'file:///etc/passwd',
      'https://user:pass@example.com/a.zip',
      'https://example.com:8443/a.zip',
    ];
    for (const bad of blocked) {
      expect(() => validatePublicUrl(bad), bad).toThrow();
    }
  });

  it('allows normal public http/https URLs', () => {
    expect(validatePublicUrl('https://github.com/user/repo').hostname).toBe('github.com');
    expect(validatePublicUrl('https://www.gnome-look.org/p/1234567').hostname).toBe('www.gnome-look.org');
  });
});

describe('worker/resolver hosting normalizers', () => {
  it('normalizes GitHub, GitLab, Codeberg, Drive, Dropbox, and rw-designer links', () => {
    expect(normalizeCursorUrl('https://github.com/foo/bar').url).toBe(
      'https://github.com/foo/bar/archive/HEAD.zip',
    );
    expect(normalizeCursorUrl('https://github.com/foo/bar/blob/main/a.cur').url).toBe(
      'https://raw.githubusercontent.com/foo/bar/main/a.cur',
    );
    expect(normalizeCursorUrl('https://gitlab.com/foo/bar/-/blob/main/a.cur').url).toBe(
      'https://gitlab.com/foo/bar/-/raw/main/a.cur',
    );
    expect(normalizeCursorUrl('https://codeberg.org/foo/bar/src/branch/main/a.cur').url).toBe(
      'https://codeberg.org/foo/bar/raw/branch/main/a.cur',
    );
    expect(normalizeCursorUrl('https://drive.google.com/file/d/ABC_123/view?usp=sharing').url).toContain(
      'drive.usercontent.google.com/download?id=ABC_123',
    );
    expect(normalizeCursorUrl('https://www.dropbox.com/s/xyz/pack.zip?dl=0').url).toContain('dl=1');
    expect(normalizeCursorUrl('https://www.rw-designer.com/cursor-detail/99999').url).toBe(
      'http://www.rw-designer.com/cursor-extern.php?id=99999',
    );
  });

  it('extracts Pling/GNOME-Look/KDE Store content IDs', () => {
    expect(parsePlingContentId('https://www.gnome-look.org/p/1914825')).toBe('1914825');
    expect(parsePlingContentId('https://store.kde.org/p/1197198/')).toBe('1197198');
    expect(parsePlingContentId('https://www.pling.com/p/2000123')).toBe('2000123');
    expect(parsePlingContentId('https://example.com/p/123')).toBeNull();
  });
});

describe('worker/resolver extractCursorCandidates', () => {
  it('prioritizes archives over .cur/.ani over CSS over cursor images and filters junk', () => {
    const withArchive = `
      <a href="/downloads/theme.tar.xz">xz</a>
      <a href="/downloads/theme.zip">zip</a>
      <img src="/img/cursor-arrow.png" alt="arrow cursor" />
    `;
    const res1 = extractCursorCandidates(withArchive, 'https://example.com/cursors/');
    expect(res1.category).toBe('archive');
    expect(res1.urls[0]).toBe('https://example.com/downloads/theme.zip');

    const withCur = `
      <img src="/img/logo.png" alt="site logo" />
      <a href="http://www.rw-designer.com/cursor-extern.php?id=42">Download</a>
    `;
    const res2 = extractCursorCandidates(withCur, 'https://www.rw-designer.com/cursor-set/demo');
    expect(res2.category).toBe('cursor-files');
    expect(res2.urls).toEqual(['http://www.rw-designer.com/cursor-extern.php?id=42']);

    const withCss = `<style>body { cursor: url('/assets/ptr.png'), auto; }</style>`;
    const res3 = extractCursorCandidates(withCss, 'https://example.com/');
    expect(res3.category).toBe('css-cursors');
    expect(res3.urls).toEqual(['https://example.com/assets/ptr.png']);

    const withImages = `
      <img src="/avatar.png" alt="user avatar" />
      <img src="/pack/pointer.png" alt="hover cursor" />
    `;
    const res4 = extractCursorCandidates(withImages, 'https://example.com/');
    expect(res4.category).toBe('images');
    expect(res4.urls).toEqual(['https://example.com/pack/pointer.png']);
  });

  it('prefers Sweezy complete-pack, ignores related slugs, and preserves --cursor/--pointer roles', () => {
    const html = `
      <a href="/cursor/sukuna-flame-arrow-hand/downloads/windows-cursor/">Cursor</a>
      <a href="/cursor/sukuna-flame-arrow-hand/downloads/windows-pointer/">Pointer</a>
      <a href="/cursor/sukuna-flame-arrow-hand/downloads/roblox-cursor/">Roblox</a>
      <a href="/cursor/sukuna-flame-arrow-hand/downloads/cursor-image/">PNG</a>
      <a href="/cursor/sukuna-flame-arrow-hand/downloads/complete-pack/">Pack</a>
      <a href="/cursor/other-cursor/downloads/windows-cursor/">Other</a>
    `;
    const res = extractCursorCandidates(html, 'https://sweezy-cursors.com/cursor/sukuna-flame-arrow-hand/');
    expect(res.category).toBe('archive');
    expect(res.urls).toEqual(['https://sweezy-cursors.com/cursor/sukuna-flame-arrow-hand/downloads/complete-pack/']);

    expect(guessRoleFromFilename('jujutsu-kaisen-sukuna-flame-arrow-hand--cursor-image.png').role).toBe('default');
    expect(guessRoleFromFilename('jujutsu-kaisen-sukuna-flame-arrow-hand--pointer-image.png').role).toBe('pointer');
    expect(guessRoleFromFilename('Jujutsu Kaisen Sukuna Flame Arrow & Hand Cursor--cursor--SweezyCursors.cur').role).toBe('default');
    expect(guessRoleFromFilename('Jujutsu Kaisen Sukuna Flame Arrow & Hand Cursor--pointer--SweezyCursors.cur').role).toBe('pointer');
  });

  it('ignores og-image/icon-512 and renders sweezycursors.net/#cursor-<id> packs as vector SVGs', () => {
    const spaHtml = `
      <html><head>
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <img src="/og-image.png" alt="cursor preview" />
        <img src="/icon-512.png" alt="cursor icon" />
      </head><body>
        <script>const PACKS = [{id:'sakura-breeze',n:'Sakura Breeze',cat:'Anime',e:'sakura',c:['#FFC4DD','#FF5D8F']}];</script>
      </body></html>
    `;
    const res = extractCursorCandidates(spaHtml, 'https://sweezycursors.net/#cursor-sakura-breeze');
    expect(res.category).toBe('none');
    expect(res.urls).toEqual([]);
    expect(res.note).toContain('sweezycursors.net');

    const svgs = extractSweezyNetSvgs(spaHtml, 'https://sweezycursors.net/#cursor-sakura-breeze');
    expect(svgs).not.toBeNull();
    expect(svgs?.suggestedName).toBe('Sakura-Breeze');
    expect(svgs?.inlineAssets.map((a) => a.name)).toEqual([
      'sakura-breeze--cursor.svg',
      'sakura-breeze--pointer.svg',
    ]);
    expect(svgs?.inlineAssets[0].text).toContain('#FFC4DD');
    expect(svgs?.inlineAssets[1].text).toContain('<svg');
  });
});

describe('tarReader', () => {
  it('extracts regular files from a POSIX USTAR tar built by tarGzWriter and skips symlinks', () => {
    const payload = new TextEncoder().encode('hello cursor');
    const tar = buildTar([
      { type: 'dir', path: 'Pack' },
      { type: 'file', path: 'Pack/normal.cur', data: payload },
      { type: 'symlink', path: 'Pack/arrow', target: 'normal.cur' },
    ]);
    const extracted = untarSync(tar);
    expect(extracted).toHaveLength(1);
    expect(extracted[0].path).toBe('Pack/normal.cur');
    expect(new TextDecoder().decode(extracted[0].bytes)).toBe('hello cursor');
  });
});
