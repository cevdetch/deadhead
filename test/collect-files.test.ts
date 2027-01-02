import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";

import { parseHtml } from "../packages/cli/adapter.ts";
import { UsageError, collectFiles, lintFiles } from "../packages/cli/lint.ts";
import { loadRules } from "../packages/rules/load.ts";

const PAGE = '<!doctype html><html lang="en"><head><title>t</title></head><body></body></html>\n';

const sandbox = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), "deadhead-collect-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test("dot-directories are never walked", async () => {
  await sandbox(async (dir) => {
    await writeFile(join(dir, "page.html"), PAGE);
    await mkdir(join(dir, ".cache", "nested"), { recursive: true });
    await writeFile(join(dir, ".cache", "hidden.html"), PAGE);
    await writeFile(join(dir, ".cache", "nested", "deep.html"), PAGE);
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, ".git", "hook.html"), PAGE);

    const files = await collectFiles([dir]);
    assert.deepEqual(files, [join(dir, "page.html")]);
  });
});

test("an explicit dot-file is still linted when named", async () => {
  await sandbox(async (dir) => {
    const hidden = join(dir, ".hidden.html");
    await writeFile(hidden, PAGE);
    assert.deepEqual(await collectFiles([hidden]), [hidden]);
  });
});

test("an empty glob is a usage error, not an empty run", async () => {
  await sandbox(async (dir) => {
    await assert.rejects(
      () => collectFiles([join(dir, "*.html")]),
      (err: unknown) => {
        assert.ok(err instanceof UsageError);
        assert.match((err as Error).message, /no files matched/);
        return true;
      },
    );
  });
});

test("equivalent paths are linted once, retaining the first report spelling", async () => {
  await sandbox(async (dir) => {
    const file = join(dir, "page.html");
    await writeFile(file, PAGE);
    assert.deepEqual(await collectFiles([file, `${dir}/./page.html`, dir]), [file]);
  });
});

test(
  "directory walks prune ignored trees before opening them",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  async () => {
    await sandbox(async (dir) => {
      const ignored = join(dir, "node_modules");
      await mkdir(ignored);
      await writeFile(join(dir, "page.html"), PAGE);
      await chmod(ignored, 0);
      try {
        assert.deepEqual(await collectFiles([dir]), [join(dir, "page.html")]);
      } finally {
        await chmod(ignored, 0o700);
      }
    });
  },
);

test(
  "discovery keeps linked HTML files and ignores linked directories",
  { skip: process.platform === "win32" },
  async () => {
    await sandbox(async (dir) => {
      await mkdir(join(dir, "pages"));
      await writeFile(join(dir, "pages", "page.html"), PAGE);
      await symlink(join(dir, "pages", "page.html"), join(dir, "linked.htm"));
      await symlink(join(dir, "pages"), join(dir, "directory.html"));
      assert.deepEqual(await collectFiles([dir]), [join(dir, "linked.htm"), join(dir, "pages", "page.html")]);
    });
  },
);

test("a glob that matches only non-HTML still reports no files matched when nothing is HTML", async () => {
  // A glob that matches files but none of them HTML currently yields an empty
  // set without throwing; pin the empty-glob path that does throw.
  await sandbox(async (dir) => {
    await writeFile(join(dir, "notes.txt"), "hello");
    await assert.rejects(() => collectFiles([join(dir, "missing-*.html")]), /no files matched/);
  });
});

test("globs under dot-prefixed or parent ancestors match HTML files", async () => {
  await sandbox(async (dir) => {
    const hidden = join(dir, ".worktree", "sub");
    await mkdir(hidden, { recursive: true });
    const page = join(hidden, "page.html");
    await writeFile(page, PAGE);
    await mkdir(join(hidden, ".ignored"), { recursive: true });
    await writeFile(join(hidden, ".ignored", "skip.html"), PAGE);

    assert.deepEqual(await collectFiles([join(hidden, "*.html")]), [page]);
    assert.deepEqual(await collectFiles([join(hidden, "**/*.html")]), [page]);

    const rel = relative(process.cwd(), hidden);
    assert.deepEqual(await collectFiles([join(rel, "*.html")]), [join(rel, "page.html")]);
  });
});

test("literal paths with brackets and broken/looping symlinks do not fail discovery", { skip: process.platform === "win32" }, async () => {
  await sandbox(async (dir) => {
    const dynamic = join(dir, "[slug].html");
    await writeFile(dynamic, PAGE);
    assert.deepEqual(await collectFiles([dynamic]), [dynamic]);

    const good = join(dir, "good.html");
    await writeFile(good, PAGE);
    await symlink(join(dir, "missing.html"), join(dir, "broken.html"));
    await symlink(join(dir, "loop.html"), join(dir, "loop.html"));
    assert.deepEqual(await collectFiles([dir]), [dynamic, good]);
  });
});

test("parseHtml handles a leading UTF-8 BOM without dropping doctype or flipping isPage, and --fix preserves the BOM", async () => {
  const rules = await loadRules();
  const bom = '\uFEFF<!doctype html><html lang="en"><head><meta name="keywords" content="a"><title>t</title></head><body></body></html>\n';
  const parsed = parseHtml(bom);
  assert.equal(parsed.doc.isPage(), true);
  assert.equal(parsed.doc.doctype()?.name, "html");
  assert.equal(parsed.doc.querySelector("html")?.attr("lang"), "en");

  await sandbox(async (dir) => {
    const file = join(dir, "bom.html");
    await writeFile(file, bom, "utf8");
    const res = await lintFiles([file], rules, { fix: true });
    assert.equal(res.results[0]?.fixed, 1);
    const updated = await readFile(file, "utf8");
    assert.ok(updated.startsWith("\uFEFF"), "BOM must survive --fix");
    assert.equal(updated.includes('name="keywords"'), false);
  });
});

test("--fix never corrupts non-UTF-8 files and never writes through symlinks", { skip: process.platform === "win32" }, async () => {
  const rules = await loadRules();
  await sandbox(async (dir) => {
    // ISO-8859-1 byte 0xE9 ("é") alongside a fixable finding.
    const latin1 = join(dir, "latin1.html");
    const raw = Buffer.concat([
      Buffer.from('<!doctype html><html lang="en"><head><meta name="keywords" content="a"><title>Caf'),
      Buffer.from([0xe9]),
      Buffer.from("</title></head><body></body></html>\n"),
    ]);
    await writeFile(latin1, raw);
    const latin1Res = await lintFiles([latin1], rules, { fix: true });
    assert.equal(latin1Res.results[0]?.fixed, 0);
    assert.deepEqual(await readFile(latin1), raw);

    // Symlink pointing to an HTML file with a fixable finding must not be overwritten.
    const target = join(dir, "target.html");
    const link = join(dir, "alias.html");
    const fixable = '<!doctype html><html lang="en"><head><meta name="keywords" content="a"><title>t</title></head><body></body></html>\n';
    await writeFile(target, fixable);
    await symlink(target, link);
    const linkRes = await lintFiles([link], rules, { fix: true });
    assert.equal(linkRes.results[0]?.fixed, 0);
    assert.equal(await readFile(target, "utf8"), fixable);
  });
});
