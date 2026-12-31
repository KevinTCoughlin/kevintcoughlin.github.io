import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execPath } from 'node:process';
import { describe, expect, it } from 'bun:test';

const REPO_ROOT = resolve(import.meta.dir, '..');

function withTempWorkspace(run) {
  const dir = mkdtempSync(join(tmpdir(), 'blog-csp-hash-'));
  try {
    mkdirSync(join(dir, 'blog', 'posts'), { recursive: true });
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(dir, 'node_modules'));
    cpSync(join(REPO_ROOT, 'scripts', 'blog.js'), join(dir, 'scripts', 'blog.js'));
    cpSync(join(REPO_ROOT, '.oxfmtrc.json'), join(dir, '.oxfmtrc.json'));
    cpSync(join(REPO_ROOT, 'index.html'), join(dir, 'index.html'));
    cpSync(join(REPO_ROOT, 'sitemap.xml'), join(dir, 'sitemap.xml'));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('scripts/blog.js CSP hash stamping', () => {
  it('updates only the CSP meta tag when a post description mentions a sha256 hash', () => {
    withTempWorkspace((dir) => {
      const descriptionHash = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-csp-hash-example.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          `description: Example CSP token ${descriptionHash} stays verbatim in meta description.`,
          'tags:',
          '  - security',
          '---',
          '',
          '# CSP hash example',
          '',
          'Testing that meta descriptions containing a sha256 token are not overwritten.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postHtml = readFileSync(join(outDir, 'blog', 'csp-hash-example', 'index.html'), 'utf8');
      expect(postHtml).toContain(
        `<meta name="description" content="Example CSP token ${descriptionHash} stays verbatim in meta description." />`
      );
      expect(postHtml).not.toContain(`'${descriptionHash}'`);
    });
  });

  it('stamps the CSP meta tag on index.html even when an earlier sha256 token appears in head', () => {
    withTempWorkspace((dir) => {
      const descriptionHash = 'sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';
      const indexPath = join(dir, 'index.html');
      const originalIndex = readFileSync(indexPath, 'utf8');
      const modifiedIndex = originalIndex
        .replace(
          /<meta\s+name="description"\s+content="[^"]*"\s*\/>/,
          `<meta name="description" content="Mentions ${descriptionHash} before CSP." />`
        )
        .replace(
          /(http-equiv="Content-Security-Policy"[\s\S]*?)sha256-[A-Za-z0-9+/]+={0,2}/,
          '$1sha256-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC='
        );
      writeFileSync(indexPath, modifiedIndex);
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-hello.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          'tags:',
          '  - notes',
          '---',
          '',
          '# Hello',
          '',
          'A short post.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const builtIndex = readFileSync(join(outDir, 'index.html'), 'utf8');
      expect(builtIndex).toContain(`Mentions ${descriptionHash} before CSP.`);
      expect(builtIndex).not.toContain('sha256-CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=');
    });
  });
});

describe('scripts/blog.js Atom feed fragment rewriting', () => {
  it('rewrites anchor fragment links without mutating href="#..." inside highlighted code blocks', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-fragment-links-in-code.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Fragment links in code',
          '',
          'Jump straight to [details](#details) below.',
          '',
          '```bash',
          'echo \'<a href="#details">Details</a>\'',
          '```',
          '',
          '```js',
          'const snippet = \'<a href="#details">Details</a>\';',
          '```',
          '',
          '## Details',
          '',
          'More context here.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/fragment-links-in-code/';
      const postHtml = readFileSync(
        join(outDir, 'blog', 'fragment-links-in-code', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain('<a href="#details">details</a>');

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      expect(feedXml).toContain(
        `'&amp;#x3C;a href=&quot;#details&quot;&gt;Details&amp;#x3C;/a&gt;'`
      );
      expect(feedXml).not.toContain(`&amp;#x3C;a href=&quot;${postUrl}#details&quot;&gt;`);
    });
  });

  it('ignores non-anchor tags and comment tokens inside their attributes', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-fragment-tag-boundaries.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Fragment tag boundaries',
          '',
          '<span title="<!--">Note</span>',
          '',
          'Jump to [details](#details).',
          '',
          '<span title=\'<a href="#details">Literal</a>\'>Attr</span>',
          '',
          '<a-note href="#details">Custom</a-note>',
          '',
          '<!-- real comment -->',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/fragment-tag-boundaries/';
      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      expect(feedXml).toContain(
        `&lt;span title='&lt;a href=&quot;#details&quot;&gt;Literal&lt;/a&gt;'&gt;Attr&lt;/span&gt;`
      );
      expect(feedXml).toContain('&lt;a-note href=&quot;#details&quot;&gt;Custom&lt;/a-note&gt;');
    });
  });
});

describe('scripts/blog.js root-relative URL rewriting', () => {
  it('rewrites root-relative href/src attributes without mutating data-* or attribute values', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-root-relative-url-scope.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Root-relative URL scope',
          '',
          'Read the [blog](/blog/) or visit [cdn](//cdn.example.com/asset.png).',
          '',
          '<a data-href="/keep-data" href=\'/blog/tags/\'>Tags</a>',
          '',
          '<img data-src="/keep.png" SRC="/favicon.png" alt="Icon" />',
          '',
          '<span title=\'example href="/keep-title" src="/keep-src"\'>Note</span>',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postHtml = readFileSync(
        join(outDir, 'blog', 'root-relative-url-scope', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/blog/">blog</a>');
      expect(postHtml).toContain('<a href="//cdn.example.com/asset.png">cdn</a>');
      expect(postHtml).toContain(
        `<a data-href="/keep-data" href='https://kevintcoughlin.com/blog/tags/'>Tags</a>`
      );
      expect(postHtml).toContain(
        '<img data-src="/keep.png" SRC="https://kevintcoughlin.com/favicon.png" alt="Icon" />'
      );
      expect(postHtml).toContain(
        `<span title='example href="/keep-title" src="/keep-src"'>Note</span>`
      );
    });
  });

  it('rewrites unquoted root href=/ and src=/ attributes without swallowing the slash as self-closing', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-unquoted-root-slash.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Unquoted root slash',
          '',
          '<a href=/>Home</a> and <img src=/>',
          '',
          '<a href=/blog/>Blog</a>',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postHtml = readFileSync(
        join(outDir, 'blog', 'unquoted-root-slash', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain('<a href=https://kevintcoughlin.com/>Home</a>');
      expect(postHtml).toContain('<img src=https://kevintcoughlin.com/>');
      expect(postHtml).toContain('<a href=https://kevintcoughlin.com/blog/>Blog</a>');
    });
  });

  it('leaves root-relative and fragment links inside HTML comments untouched', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-22-html-comments-url-rewrite.md'),
        [
          '---',
          'published: 2026-12-22T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# HTML comments URL rewrite',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '<!-- <a href="/commented-root/">root</a> <img src="/commented.png" /> <a href="#details">frag</a> -->',
          '',
          '<!--',
          '<a href="/multiline-root/">multi</a>',
          '<a href="#details">multi-frag</a>',
          '-->',
          '',
          '<a title="<!--" href="/after-open-comment/">Real link</a>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/html-comments-url-rewrite/';
      const postHtml = readFileSync(
        join(dir, '_out', 'blog', 'html-comments-url-rewrite', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain('<a href="#details">details</a>');
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/blog/">blog</a>');
      expect(postHtml).toContain(
        '<!-- <a href="/commented-root/">root</a> <img src="/commented.png" /> <a href="#details">frag</a> -->'
      );
      expect(postHtml).toContain('<a href="/multiline-root/">multi</a>');
      expect(postHtml).toContain(
        '<a title="<!--" href="https://kevintcoughlin.com/after-open-comment/">Real link</a>'
      );

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      expect(feedXml).toContain(
        '&lt;!-- &lt;a href=&quot;/commented-root/&quot;&gt;root&lt;/a&gt; &lt;img src=&quot;/commented.png&quot; /&gt; &lt;a href=&quot;#details&quot;&gt;frag&lt;/a&gt; --&gt;'
      );
      expect(feedXml).toContain('&lt;a href=&quot;#details&quot;&gt;multi-frag&lt;/a&gt;');
    });
  });

  it('leaves raw-text element bodies untouched while still rewriting opening tag URLs', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-30-raw-text-url-rewrite.md'),
        [
          '---',
          'published: 2026-12-30T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Raw text URL rewrite',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '<script type="text/javascript">',
          'const root = \'<a href="/script-root/">r</a>\';',
          'const frag = \'<a href="#details">f</a>\';',
          '</script>',
          '',
          '<style type="text/css">',
          '/* <a href="/style-root/">r</a> <a href="#details">f</a> */',
          '</style>',
          '',
          '<textarea>',
          '<a href="/textarea-root/">r</a> <a href="#details">f</a>',
          '</textarea>',
          '',
          '<script src="/app.js" type="text/javascript"></script>',
          '',
          '<script-widget href="/widget/">Widget</script-widget>',
          '',
          '<!-- <script> -->',
          '',
          '<a href="/after-commented-script/">After</a>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/raw-text-url-rewrite/';
      const postHtml = readFileSync(
        join(outDir, 'blog', 'raw-text-url-rewrite', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/blog/">blog</a>');
      expect(postHtml).toContain(`const root = '<a href="/script-root/">r</a>';`);
      expect(postHtml).toContain('/* <a href="/style-root/">r</a> <a href="#details">f</a> */');
      expect(postHtml).toContain('<a href="/textarea-root/">r</a> <a href="#details">f</a>');
      expect(postHtml).toContain(
        '<script src="https://kevintcoughlin.com/app.js" type="text/javascript"></script>'
      );
      expect(postHtml).toContain(
        '<script-widget href="https://kevintcoughlin.com/widget/">Widget</script-widget>'
      );
      expect(postHtml).toContain(
        '<a href="https://kevintcoughlin.com/after-commented-script/">After</a>'
      );

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      expect(feedXml).toContain(
        `const root = '&lt;a href=&quot;/script-root/&quot;&gt;r&lt;/a&gt;';`
      );
      expect(feedXml).toContain(`const frag = '&lt;a href=&quot;#details&quot;&gt;f&lt;/a&gt;';`);
      expect(feedXml).toContain(
        '/* &lt;a href=&quot;/style-root/&quot;&gt;r&lt;/a&gt; &lt;a href=&quot;#details&quot;&gt;f&lt;/a&gt; */'
      );
      expect(feedXml).toContain(
        '&lt;a href=&quot;/textarea-root/&quot;&gt;r&lt;/a&gt; &lt;a href=&quot;#details&quot;&gt;f&lt;/a&gt;'
      );
      expect(feedXml).toContain(
        '&lt;script src=&quot;https://kevintcoughlin.com/app.js&quot; type=&quot;text/javascript&quot;&gt;&lt;/script&gt;'
      );
    });
  });

  it('handles abruptly closed comments, raw-text end tags with trailing tokens, and slash/quote-adjacent attributes', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-30-html-token-boundaries.md'),
        [
          '---',
          'published: 2026-12-30T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# HTML token boundaries',
          '',
          '<!--> <a href="/after-abrupt/">Abrupt</a> <!-- end -->',
          '',
          '<!---> <a href="/after-abrupt-dash/">Abrupt dash</a> <!-- end2 -->',
          '',
          '<script>const x = 1;</script foo>',
          '',
          '<a href="/after-script/">After script</a>',
          '',
          '<a/href="/slash-root/">Slash</a>',
          '',
          '<a class="x"href="/adjacent-root/">Adjacent</a>',
          '',
          '<a/href="#details">Slash frag</a>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/html-token-boundaries/';
      const postHtml = readFileSync(
        join(outDir, 'blog', 'html-token-boundaries', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/after-abrupt/">Abrupt</a>');
      expect(postHtml).toContain(
        '<a href="https://kevintcoughlin.com/after-abrupt-dash/">Abrupt dash</a>'
      );
      expect(postHtml).toContain(
        '<a href="https://kevintcoughlin.com/after-script/">After script</a>'
      );
      expect(postHtml).toContain('<a/href="https://kevintcoughlin.com/slash-root/">Slash</a>');
      expect(postHtml).toContain(
        '<a class="x"href="https://kevintcoughlin.com/adjacent-root/">Adjacent</a>'
      );

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(
        `&lt;a/href=&quot;${postUrl}#details&quot;&gt;Slash frag&lt;/a&gt;`
      );
    });
  });

  it('handles HTML5 comment end bang closing sequences (--!>) when rewriting URLs', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-30-comment-end-bang.md'),
        [
          '---',
          'published: 2026-12-30T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Comment end bang',
          '',
          '<!-- foo --!> <a href="/after-bang/">Bang</a> <!-- end -->',
          '',
          '<!----!> <a href="/after-empty-bang/">Empty</a> <!-- end2 -->',
          '',
          '<!-- foo --!> <a href="#details">Bang frag</a> <!-- end3 -->',
          '',
          '<!---!> <a href="/still-commented/">Not closed</a> -->',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/comment-end-bang/';
      const postHtml = readFileSync(join(outDir, 'blog', 'comment-end-bang', 'index.html'), 'utf8');
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/after-bang/">Bang</a>');
      expect(postHtml).toContain(
        '<a href="https://kevintcoughlin.com/after-empty-bang/">Empty</a>'
      );
      expect(postHtml).toContain('<a href="/still-commented/">Not closed</a>');

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;Bang frag&lt;/a&gt;`);
      expect(feedXml).toContain('&lt;a href=&quot;/still-commented/&quot;&gt;Not closed&lt;/a&gt;');
    });
  });

  it('leaves root-relative and fragment links inside unclosed HTML comments untouched', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-30-unclosed-comment.md'),
        [
          '---',
          'published: 2026-12-30T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Unclosed comment',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '## Details',
          '',
          '<!---!> <a href="/unclosed-root/">Root</a> <a href="#details">Frag</a>',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/unclosed-comment/';
      const postHtml = readFileSync(join(outDir, 'blog', 'unclosed-comment', 'index.html'), 'utf8');
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/blog/">blog</a>');
      expect(postHtml).toContain('<a href="/unclosed-root/">Root</a>');
      expect(postHtml).not.toContain('https://kevintcoughlin.com/unclosed-root/');

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      expect(feedXml).toContain('&lt;a href=&quot;/unclosed-root/&quot;&gt;Root&lt;/a&gt;');
      expect(feedXml).toContain('&lt;a href=&quot;#details&quot;&gt;Frag&lt;/a&gt;');
      expect(feedXml).not.toContain(`${postUrl}#details&quot;&gt;Frag`);
    });
  });

  it('leaves links inside bogus comments, processing instructions, CDATA, and end tags untouched', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-30-non-tag-tokens.md'),
        [
          '---',
          'published: 2026-12-30T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Non-tag tokens',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '<!note <a href="/bogus-root/">b</a>>',
          '',
          '<!note <a href="#details">bf</a>>',
          '',
          '<?pi <a href="/pi-root/">p</a>?>',
          '',
          '<?pi <a href="#details">pf</a>?>',
          '',
          '<![CDATA[<a href="/cdata-root/">c</a> <a href="#details">cf</a>]]>',
          '',
          '</div <a href="/end-root/">e</a>>',
          '',
          '</div <a href="#details">ef</a>>',
          '',
          '<a title="<!" href="/after-open/">After</a>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/non-tag-tokens/';
      const postHtml = readFileSync(join(outDir, 'blog', 'non-tag-tokens', 'index.html'), 'utf8');
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/blog/">blog</a>');
      expect(postHtml).toContain(
        '<a title="<!" href="https://kevintcoughlin.com/after-open/">After</a>'
      );
      for (const token of ['bogus-root', 'pi-root', 'cdata-root', 'end-root']) {
        expect(postHtml).toContain(`<a href="/${token}/">`);
        expect(postHtml).not.toContain(`https://kevintcoughlin.com/${token}/`);
      }

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      for (const label of ['bf', 'pf', 'cf', 'ef']) {
        expect(feedXml).toContain(`&lt;a href=&quot;#details&quot;&gt;${label}&lt;/a&gt;`);
        expect(feedXml).not.toContain(`${postUrl}#details&quot;&gt;${label}`);
      }
    });
  });

  it('leaves links after <plaintext> untouched through EOF, even after </plaintext>', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-30-plaintext.md'),
        [
          '---',
          'published: 2026-12-30T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Plaintext element',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '<a title="<plaintext>" href="/before-plaintext/">Before</a>',
          '',
          '<plaintext><a href="/plain-root/">Root</a> <a href="#details">Frag</a>',
          '</plaintext><a href="/after-close/">After</a> <a href="#details">AfterFrag</a>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/plaintext/';
      const postHtml = readFileSync(join(outDir, 'blog', 'plaintext', 'index.html'), 'utf8');
      expect(postHtml).toContain('<a href="https://kevintcoughlin.com/blog/">blog</a>');
      expect(postHtml).toContain(
        '<a title="<plaintext>" href="https://kevintcoughlin.com/before-plaintext/">Before</a>'
      );
      expect(postHtml).toContain('<a href="/plain-root/">Root</a>');
      expect(postHtml).toContain('<a href="/after-close/">After</a>');
      expect(postHtml).not.toContain('https://kevintcoughlin.com/plain-root/');
      expect(postHtml).not.toContain('https://kevintcoughlin.com/after-close/');

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(`&lt;a href=&quot;${postUrl}#details&quot;&gt;details&lt;/a&gt;`);
      expect(feedXml).toContain('&lt;a href=&quot;#details&quot;&gt;Frag&lt;/a&gt;');
      expect(feedXml).toContain('&lt;a href=&quot;#details&quot;&gt;AfterFrag&lt;/a&gt;');
      expect(feedXml).not.toContain(`${postUrl}#details&quot;&gt;Frag`);
      expect(feedXml).not.toContain(`${postUrl}#details&quot;&gt;AfterFrag`);
    });
  });

  it('treats quotes inside unquoted attribute values as literal characters', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-31-unquoted-attr-quotes.md'),
        [
          '---',
          'published: 2026-12-31T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Unquoted attribute quotes',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '<div>',
          '<a title=it\'s href="/blog/">Apos</a>',
          '<a title=it\'s href="#details">AposFrag</a>',
          '<a title=a"b href="/tags/">Quote</a>',
          '<img alt=it\'src="/keep-alt/" />',
          '</div>',
          '',
          "<script data-x=it's>const a = '<a href=\"/script-keep/\">s</a>';</script>",
          '',
          '<style data-x=it\'s>/* <a href="/style-keep/">st</a> */</style>',
          '',
          '<textarea data-x=it\'s><a href="/textarea-keep/">ta</a></textarea>',
          '',
          '<div>',
          '<plaintext data-x=it\'s><a href="/plain-keep/">p</a>',
          '</div>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/unquoted-attr-quotes/';
      const postHtml = readFileSync(
        join(outDir, 'blog', 'unquoted-attr-quotes', 'index.html'),
        'utf8'
      );
      expect(postHtml).toContain(`<a title=it's href="https://kevintcoughlin.com/blog/">Apos</a>`);
      expect(postHtml).toContain(`<a title=a"b href="https://kevintcoughlin.com/tags/">Quote</a>`);
      expect(postHtml).toContain(`<img alt=it'src="/keep-alt/" />`);
      expect(postHtml).not.toContain('https://kevintcoughlin.com/keep-alt/');
      expect(postHtml).toContain(`const a = '<a href="/script-keep/">s</a>';`);
      expect(postHtml).not.toContain('https://kevintcoughlin.com/script-keep/');
      expect(postHtml).toContain(`/* <a href="/style-keep/">st</a> */`);
      expect(postHtml).toContain(`<a href="/textarea-keep/">ta</a>`);
      expect(postHtml).toContain(`<plaintext data-x=it's><a href="/plain-keep/">p</a>`);
      expect(postHtml).not.toContain('https://kevintcoughlin.com/plain-keep/');

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain(
        `&lt;a title=it's href=&quot;${postUrl}#details&quot;&gt;AposFrag&lt;/a&gt;`
      );
    });
  });

  it('skips malformed end tags and bogus comments starting with </ while rewriting links after </>', () => {
    withTempWorkspace((dir) => {
      writeFileSync(
        join(dir, 'blog', 'posts', '2026-12-31-bogus-end-tags.md'),
        [
          '---',
          'published: 2026-12-31T00:00:00Z',
          'tags:',
          '  - html',
          '---',
          '',
          '# Bogus end tags',
          '',
          'Jump to [details](#details) or visit [blog](/blog/).',
          '',
          '<div>',
          '</div<a href="/bogus-div/">bd</a>>',
          '</div<a href="#details">bdf</a>>',
          '</1<a href="/bogus-num/">bn</a>>',
          '</1<a href="#details">bnf</a>>',
          '</><a href="/after-empty/">ae</a>',
          '</div foo=">"><a href="/after-end-gt/">ag</a>',
          '</div>',
          '',
          '## Details',
          '',
          'Done.',
          '',
        ].join('\n')
      );

      const outDir = join(dir, '_out');
      const result = spawnSync(execPath, ['scripts/blog.js', '--out', outDir], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);

      const postUrl = 'https://kevintcoughlin.com/blog/bogus-end-tags/';
      const postHtml = readFileSync(join(outDir, 'blog', 'bogus-end-tags', 'index.html'), 'utf8');
      expect(postHtml).toContain('</div<a href="/bogus-div/">bd</a>>');
      expect(postHtml).not.toContain('https://kevintcoughlin.com/bogus-div/');
      expect(postHtml).toContain('</1<a href="/bogus-num/">bn</a>>');
      expect(postHtml).not.toContain('https://kevintcoughlin.com/bogus-num/');
      expect(postHtml).toContain('</><a href="https://kevintcoughlin.com/after-empty/">ae</a>');
      expect(postHtml).toContain(
        '</div foo=">"><a href="https://kevintcoughlin.com/after-end-gt/">ag</a>'
      );

      const feedXml = readFileSync(join(outDir, 'blog', 'feed.atom'), 'utf8');
      expect(feedXml).toContain('&lt;/div&lt;a href=&quot;#details&quot;&gt;bdf&lt;/a&gt;&gt;');
      expect(feedXml).toContain('&lt;/1&lt;a href=&quot;#details&quot;&gt;bnf&lt;/a&gt;&gt;');
      expect(feedXml).not.toContain(`${postUrl}#details&quot;&gt;bdf`);
      expect(feedXml).not.toContain(`${postUrl}#details&quot;&gt;bnf`);
    });
  });
});
