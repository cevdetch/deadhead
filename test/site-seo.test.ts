/**
 * The SEO gate must work on a synthetic dist, never the real site/dist: this
 * suite runs in the root `bun run test`, which does not build the site.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/site-seo.ts", import.meta.url));

export const HOME_DESCRIPTION =
  "A documentation-driven linter for the HTML head: it finds deprecated, unnecessary and harmful markup, and every finding links to a sourced explanation.";

type Parts = { title?: string; description?: string; head?: string; body?: string };

/** One page; by default valid for every check this suite knows. */
const page = ({
  title = "A page",
  description = "A synthetic page, described at a length the checks accept.",
  head = "",
  body = "<h1>A page</h1>",
}: Parts = {}) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="${description}">${head}</head><body>${body}</body></html>`;

const ld = (value: object) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

/** The credit every page carries, as `personReference()` writes it. */
const PERSON = {
  "@type": "Person",
  "@id": "https://cevdet.ch/#person",
  name: "Cevdet Haran",
  url: "https://cevdet.ch/",
};

export const WEBSITE_LD = ld({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": "https://deadhead.cevdet.ch/#website",
      url: "https://deadhead.cevdet.ch/",
      name: "deadhead",
      inLanguage: "en",
      publisher: PERSON,
    },
    {
      "@type": "SoftwareSourceCode",
      "@id": "https://deadhead.cevdet.ch/#code",
      url: "https://deadhead.cevdet.ch/",
      name: "deadhead",
      codeRepository: "https://github.com/cevdetch/deadhead",
      license: "https://spdx.org/licenses/MIT.html",
      author: PERSON,
    },
  ],
});

export const ARTICLE_LD = ld({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      headline: "Rule meta/a",
      description: "A synthetic page, described at a length the checks accept.",
      url: "https://deadhead.cevdet.ch/rules/meta/a",
      datePublished: "2026-09-28T00:00:00.000Z",
      dateModified: "2026-09-29T00:00:00.000Z",
      image: "https://deadhead.cevdet.ch/og/meta/a.png",
      author: PERSON,
      citation: ["https://example.com/one", "https://example.com/two"],
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Rules", item: "https://deadhead.cevdet.ch/rules" },
        { "@type": "ListItem", position: 2, name: "meta", item: "https://deadhead.cevdet.ch/rules#meta" },
        { "@type": "ListItem", position: 3, name: "Rule meta/a" },
      ],
    },
  ],
});

/** The smallest dist that passes: a home page and one rule page. */
const defaultPages = (): Record<string, string> => ({
  "index.html": page({
    title: "deadhead: lint the HTML head for dead and harmful markup",
    description: HOME_DESCRIPTION,
    head: WEBSITE_LD,
  }),
  "rules/meta/a.html": page({ title: "Rule meta/a", head: ARTICLE_LD }),
  "llms.txt":
    "# deadhead\n\n> A linter.\n\n## meta/\n\n- [meta/a](https://deadhead.cevdet.ch/rules/meta/a.md): a rule.\n",
  "llms-full.txt": "# deadhead\n\n# Rule meta/a\n",
  "rules/meta/a.md": "# Rule meta/a\n\n> A synthetic rule.\n",
  _headers:
    '/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n/rules/*.md\n  Link: <https://deadhead.cevdet.ch/rules/:splat>; rel="canonical"\n',
});

async function runGate(pages: Record<string, string>): Promise<{ status: number | null; out: string }> {
  const dir = await mkdtemp(join(tmpdir(), "site-seo-"));
  try {
    for (const [rel, html] of Object.entries(pages)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), html);
    }
    const result = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    return { status: result.status, out: result.stdout + result.stderr };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("passes a dist whose pages each carry one h1", async () => {
  const { status, out } = await runGate(defaultPages());
  assert.equal(status, 0, out);
  assert.match(out, /SEO checks passed on 2 pages/);
});

test("fails a page with no h1 or with two", async () => {
  const pages = defaultPages();
  pages["rules/meta/a.html"] = page({ head: ARTICLE_LD, body: "<p>no heading</p>" });
  pages["rules/meta/b.html"] = page({ title: "Rule meta/b", head: ARTICLE_LD, body: "<h1>one</h1><h1>two</h1>" });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.html: 0 <h1> elements/);
  assert.match(out, /rules\/meta\/b\.html: 2 <h1> elements/);
});

test("skips a file with no head, such as a verification page", async () => {
  const pages = defaultPages();
  pages["google0123.html"] = "google-site-verification: google0123.html";
  const { status, out } = await runGate(pages);
  assert.equal(status, 0, out);
});

test("fails a home title or description holding < or >", async () => {
  const pages = defaultPages();
  pages["index.html"] = page({
    title: "deadhead: lint HTML &lt;head&gt;",
    description: HOME_DESCRIPTION.replace("the HTML head", "HTML &lt;head&gt;"),
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /index\.html: title holds < or >/);
  assert.match(out, /index\.html: description holds < or >/);
});

test("fails a home description under 120 characters", async () => {
  const pages = defaultPages();
  pages["index.html"] = page({
    title: "deadhead",
    description: "A linter for the HTML head, with sources for every finding.",
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /index\.html: description is 59 characters, want 120-160/);
});

test("fails a home page without a WebSite node", async () => {
  const pages = defaultPages();
  pages["index.html"] = page({ title: "deadhead", description: HOME_DESCRIPTION });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /index\.html: no JSON-LD WebSite node with name and url/);
});

test("fails a home page without a SoftwareSourceCode node", async () => {
  const pages = defaultPages();
  pages["index.html"] = page({
    title: "deadhead",
    description: HOME_DESCRIPTION,
    head: ld({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "deadhead",
      url: "https://deadhead.cevdet.ch/",
      publisher: PERSON,
    }),
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /index\.html: no JSON-LD SoftwareSourceCode node with codeRepository and license/);
});

test("fails a credit that is not the shared person reference", async () => {
  for (const credit of [
    { ...PERSON, sameAs: ["https://github.com/cevdetch"] },
    { ...PERSON, name: "Cevdet" },
    { "@id": "https://cevdet.ch/#person" },
  ]) {
    const pages = defaultPages();
    pages["rules/meta/a.html"] = page({
      title: "Rule meta/a",
      head: ARTICLE_LD.replace(JSON.stringify(PERSON), JSON.stringify(credit)),
    });
    const { status, out } = await runGate(pages);
    assert.equal(status, 1);
    assert.match(out, /rules\/meta\/a\.html: TechArticle author is not the shared person reference/);
  }
});

test("fails a rule page without a BreadcrumbList", async () => {
  const pages = defaultPages();
  pages["rules/meta/a.html"] = page({
    title: "Rule meta/a",
    head: ARTICLE_LD.replace('"@type":"BreadcrumbList"', '"@type":"ItemList"'),
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.html: no JSON-LD BreadcrumbList node/);
});

test("fails a JSON-LD block that does not parse", async () => {
  const pages = defaultPages();
  pages["rules/meta/a.html"] = page({ head: '<script type="application/ld+json">{"@type": </script>' });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.html: JSON-LD does not parse/);
});

test("fails a rule page whose TechArticle lacks a field", async () => {
  const pages = defaultPages();
  pages["rules/meta/a.html"] = page({
    title: "Rule meta/a",
    head: ARTICLE_LD.replace('"dateModified":"2026-09-29T00:00:00.000Z",', ""),
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.html: TechArticle lacks dateModified/);
});

test("fails a rule page citing fewer than two sources", async () => {
  const pages = defaultPages();
  pages["rules/meta/a.html"] = page({
    title: "Rule meta/a",
    head: ARTICLE_LD.replace('"https://example.com/one",', ""),
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.html: TechArticle cites 1 sources, want 2 or more/);
});

test("fails an llms.txt that misses a rule's markdown copy", async () => {
  const pages = defaultPages();
  pages["rules/meta/b.html"] = page({ title: "Rule meta/b", head: ARTICLE_LD });
  pages["rules/meta/b.md"] = "# Rule meta/b\n";
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /llms\.txt: no link to \/rules\/meta\/b\.md/);
});

test("fails a rule page without its markdown copy", async () => {
  const pages = defaultPages();
  delete pages["rules/meta/a.md"];
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.md: missing/);
});

test("fails an llms.txt without the proposal's H1 and summary", async () => {
  const pages = defaultPages();
  pages["llms.txt"] = "- [meta/a](https://deadhead.cevdet.ch/rules/meta/a.md): a rule.\n";
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /llms\.txt: must open with "# " and a "> " summary/);
});

test("fails a dist without llms-full.txt", async () => {
  const pages = defaultPages();
  delete pages["llms-full.txt"];
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /llms-full\.txt: missing/);
});

test("fails a TechArticle date without a time zone", async () => {
  const pages = defaultPages();
  pages["rules/meta/a.html"] = page({
    title: "Rule meta/a",
    head: ARTICLE_LD.replace("2026-09-29T00:00:00.000Z", "2026-09-29"),
  });
  const { status, out } = await runGate(pages);
  assert.equal(status, 1);
  assert.match(out, /rules\/meta\/a\.html: TechArticle dateModified is not a datetime with a time zone: 2026-09-29/);
});

test("fails a _headers without the canonical Link for markdown copies", async () => {
  for (const headers of [
    "/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n",
    // The header under another path's block does not count.
    '/rules/*.md\n/_astro/*\n  Link: <https://deadhead.cevdet.ch/rules/:splat>; rel="canonical"\n',
  ]) {
    const pages = defaultPages();
    pages["_headers"] = headers;
    const { status, out } = await runGate(pages);
    assert.equal(status, 1);
    assert.match(
      out,
      /_headers: \/rules\/\*\.md lacks "Link: <https:\/\/deadhead\.cevdet\.ch\/rules\/:splat>; rel="canonical""/,
    );
  }
});
