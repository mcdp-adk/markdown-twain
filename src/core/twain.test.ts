import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeTranslation,
  joinResponseParts,
  LATENCY_MS,
  type MemoryStore,
  memoryStore,
  QUIET_MS,
  type Reply,
  SENTINEL,
  type SentRequest,
  scenario,
  withoutTranslations,
} from "./scenario-harness.ts";

afterEach(() => {
  vi.useRealTimers();
});

const DOC = "file:///doc.md";

describe("scenario 14: pre-flight checks", () => {
  it("rejects an empty model without refreshing or requesting", async () => {
    const s = scenario({ settings: { model: "" } });
    expect(await s.setDisplayMode("bilingual")).toEqual({ message: "Select a model.", fix: "selectModel" });
    expect(s.twain.displayMode).toBe("originalOnly");
    expect(s.refreshes).toBe(0);
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.requests).toHaveLength(0);
  });

  it("rejects an unsupported VS Code display language with its original tag", async () => {
    const s = scenario({ settings: { targetLanguage: "auto", displayLanguage: "xx-XX" } });
    expect(await s.setDisplayMode("bilingual")).toEqual({
      message: "VS Code's display language \"xx-XX\" isn't in the Target language list.",
      fix: "openTargetLanguageSetting",
    });
    expect(s.twain.displayMode).toBe("originalOnly");
    expect(s.refreshes).toBe(0);
  });

  it("returns to originalOnly when a translated mode is picked after the key disappears", async () => {
    const env: Record<string, string | undefined> = { OPENROUTER_API_KEY: "key" };
    const s = scenario({ env });
    await s.setDisplayMode("bilingual");
    delete env.OPENROUTER_API_KEY;
    expect(await s.setDisplayMode("translationOnly")).toMatchObject({ fix: "setApiKey" });
    expect(s.twain.displayMode).toBe("originalOnly");
  });

  it("does not complete a pending mode pick after settings change", async () => {
    const s = scenario({ secretLatencyMs: LATENCY_MS * 10 });
    const pickingMode = s.setDisplayMode("bilingual");
    s.settings.model = "";
    s.twain.settingsChanged();
    await s.advance(LATENCY_MS * 10);
    expect(await pickingMode).toBeUndefined();
    expect(s.twain.displayMode).toBe("originalOnly");
    expect(s.refreshes).toBe(0);
  });

  it("halts before the first dispatch when a preset key is removed", async () => {
    const env: Record<string, string | undefined> = { OPENROUTER_API_KEY: "key" };
    const s = scenario({ env });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    delete env.OPENROUTER_API_KEY;
    await s.settle();
    const error = { message: "No API key for OpenRouter.", fix: "setApiKey" };
    expect(s.requests).toHaveLength(0);
    expect(s.twain.status).toEqual({ kind: "halted", error });
    expect(s.runEnds).toEqual([{ kind: "halted", error }]);
  });

  it("checks current settings before dispatch after the model is cleared", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    s.settings.model = "";
    await s.settle();
    const error = { message: "Select a model.", fix: "selectModel" };
    expect(s.requests).toHaveLength(0);
    expect(s.runEnds).toEqual([{ kind: "halted", error }]);
  });

  it("does not dispatch a stale Custom request after its key source changes", async () => {
    const s = scenario({
      settings: {
        provider: "custom",
        customBaseUrl: "http://localhost:1234/v1",
        customApiKeyEnv: "FIRST_KEY",
      },
      env: { FIRST_KEY: "first", SECOND_KEY: "second" },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    s.settings.customApiKeyEnv = "SECOND_KEY";
    await s.settle();
    expect(s.requests).toHaveLength(0);
    expect(s.twain.status).toEqual({ kind: "idle" });
  });

  it("checks again before translating Blocks after the Document brief", async () => {
    const env: Record<string, string | undefined> = { OPENROUTER_API_KEY: "key" };
    const s = scenario({
      env,
      briefReply: () => {
        delete env.OPENROUTER_API_KEY;
        return { content: "A brief." };
      },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();
    const error = { message: "No API key for OpenRouter.", fix: "setApiKey" };
    expect(s.requests.map((request) => request.kind)).toEqual(["brief"]);
    expect(s.runEnds).toEqual([{ kind: "halted", error }]);
  });
});

describe("startup default Display mode", () => {
  it.each(["bilingual", "translationOnly"] as const)(
    "applies the %s default like a user pick and translates the preview",
    async (mode) => {
      const s = scenario();
      expect(await s.twain.applyDefaultDisplayMode(mode)).toBeUndefined();
      expect(s.twain.displayMode).toBe(mode);
      s.render(DOC, "Hello.\n");
      await s.settle();
      expect(s.render(DOC, "Hello.\n")).toContain("译 Hello.");
    },
  );

  it("keeps originalOnly and reports the fix when the LLM connection is broken", async () => {
    const s = scenario({ settings: { model: "" } });
    expect(await s.twain.applyDefaultDisplayMode("bilingual")).toEqual({
      message: "Select a model.",
      fix: "selectModel",
    });
    expect(s.twain.displayMode).toBe("originalOnly");
    expect(s.refreshes).toBe(0);
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.requests).toHaveLength(0);
  });

  it.each([["originalOnly"], [undefined], ["all"], [123]])(
    "ignores default %s without refreshing or requesting",
    async (raw) => {
      const s = scenario();
      expect(await s.twain.applyDefaultDisplayMode(raw)).toBeUndefined();
      expect(s.twain.displayMode).toBe("originalOnly");
      expect(s.refreshes).toBe(0);
      s.render(DOC, "Hello.\n");
      await s.settle();
      expect(s.requests).toHaveLength(0);
    },
  );
});

const MIXED = `---
title: Front matter is not a Block
---

# Heading

A paragraph with a [link](https://example.com) and \`code\`.

- tight item one
- tight item two

| Head | Other |
| --- | --- |
| cell | \`only code\` |

\`\`\`js
const fence = "untouched";
\`\`\`

    indented code

$$
x^2
$$

<div>An HTML block</div>

![alt text is not a Block](image.png)

> A quoted paragraph.
`;

describe("scenario 1: bilingual", () => {
  it("puts a translation under every Block and leaves everything else untouched", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;

    // Nothing is cached yet, so the first render shows the source as it is.
    expect(s.render(DOC, MIXED)).toBe(s.plainRender(MIXED));
    expect(s.sent).toHaveLength(0);

    // The batches go out once the Document brief lands.
    await s.advance(QUIET_MS + LATENCY_MS * 1.5);
    expect(s.sent).toHaveLength(2);

    await s.settle();
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.sent.flatMap((request) => request.blocks)).toEqual([
      "Heading",
      "A paragraph with a [link](https://example.com) and `code`.",
      "tight item one",
      "tight item two",
      "Head",
      "Other",
      "cell",
      "A quoted paragraph.",
    ]);

    const html = s.render(DOC, MIXED);
    expect(withoutTranslations(html)).toBe(s.plainRender(MIXED));
    expect(html.match(/class="twain-t"/g)).toHaveLength(8);
    // Block-level Blocks get an outer div after their closing tag.
    expect(html).toContain('</h1>\n<div class="twain-t">译 Heading</div>');
    expect(html).toContain(
      '</p>\n<div class="twain-t">译 A paragraph with a <a href="https://example.com">link</a> and <code>code</code>.</div>',
    );
    expect(html).toContain('</p>\n<div class="twain-t">译 A quoted paragraph.</div>');
    // Tight-list paragraphs and table cells get an inner span.
    expect(html).toContain('<li>tight item one<span class="twain-t">译 tight item one</span></li>');
    expect(html).toContain('<th>Head<span class="twain-t">译 Head</span></th>');
    expect(html).toContain('<td>cell<span class="twain-t">译 cell</span></td>');
    expect(html).toContain("<td><code>only code</code></td>");

    // Everything was cached, so the refresh render sends nothing more.
    await s.settle();
    expect(s.sent).toHaveLength(2);
    expect(s.refreshes - refreshesBefore).toBe(1);
  });

  it("sends each Block as raw inline Markdown with soft breaks joined", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, "One line\n   and the next.\n\nA hard  \nbreak and\\\nanother.\n");
    await s.settle();

    expect(s.sent[0].blocks).toEqual(["One line and the next.", "A hard  \nbreak and\\\nanother."]);
    expect(s.sent[0].body.messages).toEqual([
      { role: "system", content: expect.stringContaining("Simplified Chinese") },
      {
        role: "user",
        content:
          "Translate to Simplified Chinese:\n\n\nOne line and the next.\n\n%%\n\nA hard  \nbreak and\\\nanother.",
      },
    ]);
    expect(s.sent[0].body.stream).toBe(false);
    expect(s.sent[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(s.sent[0].headers).toEqual({
      Authorization: "Bearer sk-or-env-key",
      "Content-Type": "application/json",
    });
  });

  it("strips a leading think block and trims the translation", async () => {
    const s = scenario({
      reply: (request) => ({
        content: `<think>\nLet me think.\n</think>\n\n  ${fakeTranslation(request.input)}  \n`,
      }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();

    expect(s.render(DOC, "Hello.\n")).toBe('<p>Hello.</p>\n<div class="twain-t">译 Hello.</div>');
  });

  it("queues nothing for a render without env.currentDocument", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.renderWithoutDocument("Hello.\n");
    await s.settle();

    expect(s.sent).toHaveLength(0);
  });
});

describe("scenario 2: translationOnly and originalOnly", () => {
  it("replaces only inline content, retaining source heading ids and preview containers", async () => {
    const s = scenario({
      decorateMarkdownIt: (md) =>
        md.core.ruler.push("preview-attributes", (state) => {
          for (const token of state.tokens) {
            if (token.type === "heading_open") token.attrSet("id", "source-heading");
            if (token.type === "paragraph_open") token.attrSet("data-line", "3");
          }
        }),
    });
    const doc = "# Source Heading\n\nA [link](#source-heading) and `code`.\n\n- a list item\n";
    await s.setDisplayMode("translationOnly");
    expect(s.render(DOC, doc)).toBe(s.plainRender(doc));
    await s.settle();

    const html = s.render(DOC, doc);
    expect(html).toContain('<h1 id="source-heading">译 Source Heading</h1>');
    expect(html).toContain(
      '<p data-line="3">译 A <a href="#source-heading">link</a> and <code>code</code>.</p>',
    );
    expect(html).toContain("<li>译 a list item</li>");
    expect(html).not.toContain('class="twain-t"');
    expect(html).not.toContain("<div");
  });

  it("keeps the active run when switching between translated modes", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS * 1.5);

    await s.setDisplayMode("translationOnly");
    expect(s.aborted).toBe(0);
    await s.settle();
    expect(s.sent).toHaveLength(1);
    expect(s.render(DOC, "Hello.\n")).toBe("<p>译 Hello.</p>\n");
  });

  it("starts in originalOnly, renders byte-identical to the unplugged renderer, and sends nothing", async () => {
    const s = scenario();
    expect(s.twain.displayMode).toBe("originalOnly");

    expect(s.render(DOC, MIXED)).toBe(s.plainRender(MIXED));
    await s.settle();
    expect(s.sent).toHaveLength(0);
    expect(s.refreshes).toBe(0);
  });

  it("brings back the untouched preview after bilingual", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, MIXED);
    await s.settle();
    const refreshesBefore = s.refreshes;

    await s.setDisplayMode("originalOnly");
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.render(DOC, MIXED)).toBe(s.plainRender(MIXED));
  });
});

describe("scenario 3: editing", () => {
  const V1 = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";

  it("re-translates only the edited Block, from the latest render", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, V1);
    await s.settle();
    s.render(DOC, V1);
    expect(s.sent).toHaveLength(1);
    const refreshesBefore = s.refreshes;

    // Two renders inside the quiet period: only the latest one's misses are sent.
    s.render(DOC, V1.replace("Second paragraph.", "Second draft."));
    await s.advance(QUIET_MS / 2);
    s.render(DOC, V1.replace("Second paragraph.", "Second, final."));
    await s.advance(QUIET_MS / 2);
    expect(s.sent).toHaveLength(1);

    await s.advance(QUIET_MS / 2);
    expect(s.sent.slice(1).map((request) => request.input)).toEqual(["Second, final."]);

    await s.settle();
    expect(s.refreshes - refreshesBefore).toBe(1);
    const html = s.render(DOC, V1.replace("Second paragraph.", "Second, final."));
    expect(html).toContain('<div class="twain-t">译 First paragraph.</div>');
    expect(html).toContain('<div class="twain-t">译 Second, final.</div>');
    expect(html).toContain('<div class="twain-t">译 Third paragraph.</div>');
  });

  it("lets misses from an edit join the run in progress", async () => {
    const latencyMs = 3 * QUIET_MS;
    const s = scenario({ latencyMs });
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render(DOC, V1);
    await s.advance(QUIET_MS + latencyMs + QUIET_MS / 2);
    expect(s.sent).toHaveLength(1);

    // The run is still in flight when the edit's misses are added.
    s.render(DOC, `${V1}\nFourth paragraph.\n`);
    await s.advance(QUIET_MS);
    await s.settle();

    expect(s.sent.map((request) => request.blocks)).toEqual([
      ["First paragraph.", "Second paragraph.", "Third paragraph."],
      ["Fourth paragraph."],
    ]);
    expect(s.refreshes - refreshesBefore).toBe(1);
  });
});

describe("scenario 4: batching", () => {
  const paragraphs = (n: number, length = 0) =>
    Array.from({ length: n }, (_, i) => `Paragraph ${i + 1}.`.padEnd(length, "x"));

  it("packs up to 4 Blocks per request in document order, joined with %%", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    const doc = `${paragraphs(5).join("\n\n")}\n\nA soft\nbreak.\n`;
    s.render(DOC, doc);
    await s.settle();

    expect(s.sent.map((request) => request.input)).toEqual([
      "Paragraph 1.\n\n%%\n\nParagraph 2.\n\n%%\n\nParagraph 3.\n\n%%\n\nParagraph 4.",
      "Paragraph 5.\n\n%%\n\nA soft break.",
    ]);
    expect(s.refreshes - refreshesBefore).toBe(1);
    const html = s.render(DOC, doc);
    expect(html).toContain('<div class="twain-t">译 Paragraph 4.</div>');
    expect(html).toContain('<div class="twain-t">译 A soft break.</div>');
  });

  it("packs up to 1,000 characters per request, and sends a longer Block on its own", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    const [a, b, c] = paragraphs(3, 400);
    const long = "Long.".padEnd(1200, "x");
    s.render(DOC, [a, b, c, long, "Short."].join("\n\n"));
    await s.settle();

    expect(s.sent.map((request) => request.blocks)).toEqual([[a, b], [c], [long], ["Short."]]);
  });

  it("uses the same system prompt, with the batch and sentinel rules, for every request", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, `${paragraphs(5).join("\n\n")}\n`);
    await s.settle();

    const [batch, single] = s.sent.map((request) => request.body.messages[0].content);
    expect(single).toBe(batch);
    expect(batch).toContain("## Multi-paragraph Translation Rules");
    expect(batch).toContain(
      "## Already-translated Input Rule\nOutput only {{NO_TRANSLATION_NEEDED}} when only non-translatable names, brands, handles, URLs, numbers, or code differ from Simplified Chinese.",
    );
  });

  it("sends each Block on its own when a batch comes back with the wrong response part count", async () => {
    const s = scenario({
      // A model that ignores the separators and answers in one piece.
      reply: (request) => ({ content: request.blocks.map(fakeTranslation).join("\n\n") }),
    });
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    const doc = paragraphs(3).join("\n\n");
    s.render(DOC, doc);
    await s.settle();

    expect(s.sent.map((request) => request.blocks)).toEqual([
      ["Paragraph 1.", "Paragraph 2.", "Paragraph 3."],
      ["Paragraph 1."],
      ["Paragraph 2."],
      ["Paragraph 3."],
    ]);
    expect(s.refreshes - refreshesBefore).toBe(1);
    const html = s.render(DOC, doc);
    expect(html).toContain('<div class="twain-t">译 Paragraph 1.</div>');
    expect(html).toContain('<div class="twain-t">译 Paragraph 3.</div>');
  });
});

describe("scenario 5: sentinel and empty responses", () => {
  // Names only: sent, since it is Latin, and answered with the sentinel.
  const NAMES = "markdown-twain, VS Code and Read Frog";
  const EMPTY = "The model skips this one.";
  const doc = `First paragraph.\n\n${NAMES}\n\n${EMPTY}\n`;
  const answer = (block: string): string => {
    if (block === NAMES) return SENTINEL;
    if (block === EMPTY) return "";
    return fakeTranslation(block);
  };
  const reply = (request: SentRequest): Reply => ({ content: joinResponseParts(request.blocks.map(answer)) });

  it("renders a sentinel Block as source in every mode and never requests it again", async () => {
    const s = scenario({ reply });
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();
    expect(s.sent).toHaveLength(1);

    const bilingual = s.render(DOC, doc);
    expect(bilingual).toContain(`<p>${NAMES}</p>\n<p>`);
    expect(bilingual).not.toContain("NO_TRANSLATION_NEEDED");
    await s.setDisplayMode("translationOnly");
    const translationOnly = s.render(DOC, doc);
    expect(translationOnly).toContain(`<p>${NAMES}</p>`);
    expect(translationOnly).toContain("<p>译 First paragraph.</p>");
    await s.settle();

    // The retry from picking a translated mode re-sends only the empty Block.
    expect(s.sent.map((request) => request.blocks)).toEqual([["First paragraph.", NAMES, EMPTY], [EMPTY]]);
  });

  it("leaves an empty response part as source, doesn't re-request it on the next render, and sends it again on a retry", async () => {
    const s = scenario({ reply });
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render(DOC, doc);
    await s.settle();
    expect(s.refreshes - refreshesBefore).toBe(1);

    expect(s.render(DOC, doc)).toContain(`<p>${EMPTY}</p>\n`);
    expect(s.render(DOC, doc)).not.toContain(`<div class="twain-t"></div>`);
    await s.settle();
    expect(s.sent).toHaveLength(1);

    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();
    expect(s.sent.map((request) => request.blocks)).toEqual([["First paragraph.", NAMES, EMPTY], [EMPTY]]);
  });

  it("fires finishedWithFailures once, leaves the status someFailed, and sends the Block again on a Retry", async () => {
    let skip = true;
    const s = scenario({
      reply: (request) => ({
        content: joinResponseParts(
          request.blocks.map((block) => (block === EMPTY && !skip ? fakeTranslation(block) : answer(block))),
        ),
      }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    expect(s.runEnds).toEqual([{ kind: "finishedWithFailures", count: 1, total: 3 }]);
    expect(s.twain.status).toEqual({ kind: "someFailed", count: 1, total: 3 });

    // The refresh render starts no run, so nothing more fires.
    s.render(DOC, doc);
    await s.settle();
    expect(s.runEnds).toHaveLength(1);
    expect(s.twain.status).toEqual({ kind: "someFailed", count: 1, total: 3 });

    skip = false;
    const refreshesBefore = s.refreshes;
    s.retry();
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.twain.status).toEqual({ kind: "idle" });
    s.render(DOC, doc);
    await s.settle();

    expect(s.sent.map((request) => request.blocks)).toEqual([["First paragraph.", NAMES, EMPTY], [EMPTY]]);
    expect(s.runEnds).toHaveLength(1);
    expect(s.twain.status).toEqual({ kind: "idle" });
    expect(s.render(DOC, doc)).toContain(`<div class="twain-t">译 ${EMPTY}</div>`);
  });

  it("treats a sentinel answer to a single-Block request the same way", async () => {
    const s = scenario({ reply });
    await s.setDisplayMode("bilingual");
    s.render(DOC, `${NAMES}\n`);
    await s.settle();

    expect(s.render(DOC, `${NAMES}\n`)).toBe(s.plainRender(`${NAMES}\n`));
    await s.setDisplayMode("bilingual");
    s.render(DOC, `${NAMES}\n`);
    await s.settle();
    expect(s.sent).toHaveLength(1);
  });

  it("treats a response part identical to its Block like the sentinel", async () => {
    const soft = "markdown-twain, VS Code\nand Read Frog";
    const doc = `First paragraph.\n\n${soft}\n`;
    // A model that echoes the Block instead of answering with the sentinel; the echo is of what was sent.
    const s = scenario({
      reply: (request) => ({
        content: joinResponseParts(
          request.blocks.map((block) =>
            block.startsWith("markdown-twain") ? block : fakeTranslation(block),
          ),
        ),
      }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    const html = s.render(DOC, doc);
    expect(html).toContain('<div class="twain-t">译 First paragraph.</div>');
    expect(html.match(/class="twain-t"/g)).toHaveLength(1);
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();
    expect(s.sent).toHaveLength(1);
  });

  it("fails a Block whose per-Block fallback comes back empty", async () => {
    const s = scenario({
      reply: (request) => {
        // Batches lose their separators; on its own, the second Block comes back empty.
        if (request.blocks.length > 1) return { content: request.blocks.map(fakeTranslation).join("\n\n") };
        return { content: request.input === "Second." ? "" : fakeTranslation(request.input) };
      },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "First.\n\nSecond.\n");
    await s.settle();

    const html = s.render(DOC, "First.\n\nSecond.\n");
    expect(html).toContain('<div class="twain-t">译 First.</div>');
    expect(html.match(/class="twain-t"/g)).toHaveLength(1);
    await s.settle();
    expect(s.sent).toHaveLength(3);
  });
});

describe("Blocks already in the Target language", () => {
  it("sends nothing for a document already in the Target language, not even a Document brief", async () => {
    const doc = "# 安装\n\n请在 VS Code 里检查文件设置。\n\n| 名称 | 数量 |\n| --- | --- |\n| 苹果 | 42 |\n";
    const s = scenario();
    await s.setDisplayMode("bilingual");
    expect(s.render(DOC, doc)).toBe(s.plainRender(doc));
    await s.settle();
    expect(s.requests).toHaveLength(0);

    await s.setDisplayMode("translationOnly");
    expect(s.render(DOC, doc)).toBe(s.plainRender(doc));
    await s.settle();
    expect(s.requests).toHaveLength(0);
  });

  it("sends the other Blocks of a mixed document, and keeps a translation when a Block in the Target language is added", async () => {
    const heading = "## Permission denied\n";
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, heading);
    await s.settle();
    expect(s.render(DOC, heading)).toContain('<div class="twain-t">译 Permission denied</div>');

    const edited = `${heading}\n请检查文件设置。\n\n操作提示：Do not delete this file.\n`;
    expect(s.render(DOC, edited)).toContain('<div class="twain-t">译 Permission denied</div>');
    await s.settle();
    expect(s.sent.map((request) => request.blocks)).toEqual([
      ["Permission denied"],
      ["操作提示：Do not delete this file."],
    ]);

    // With an empty cache the same document sends the same Blocks.
    const fresh = scenario();
    await fresh.setDisplayMode("bilingual");
    fresh.render(DOC, edited);
    await fresh.settle();
    expect(fresh.sent.map((request) => request.blocks)).toEqual([
      ["Permission denied", "操作提示：Do not delete this file."],
    ]);
  });

  it("judges visible prose so Markdown formatting, contractions, commas, autolinks, and angle brackets do not suppress translation", async () => {
    const doc = [
      "操作提示：Do **not** delete this file.",
      "操作提示：Do not [delete this file](https://example.com).",
      "提示：Please don't delete it.",
      "提示：Yes, please delete it.",
      "提示：<https://example.com>Do not delete it.",
      "提示：[https://example.com](https://example.com)Do not delete it.",
      "1 < please translate this sentence > 0",
      "使用 VS Code 打开[设置](https://example.com/settings)。",
      "运行 npm run build 构建项目",
      "选择你的学习路径 {#pick-your-learning-path}",
      "Vue (发音为 /vjuː/，类似 **view**) 是一款用于构建用户界面的 JavaScript 框架。",
      "`npm run build`",
    ].join("\n\n");
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();
    expect(s.sent.flatMap((request) => request.blocks)).toEqual([
      "操作提示：Do **not** delete this file.",
      "操作提示：Do not [delete this file](https://example.com).",
      "提示：Please don't delete it.",
      "提示：Yes, please delete it.",
      "提示：<https://example.com>Do not delete it.",
      "提示：[https://example.com](https://example.com)Do not delete it.",
      "1 < please translate this sentence > 0",
    ]);
  });

  it("skips a queued Document brief when the document turns into Target language before dispatch, even mid-quiet-period", async () => {
    const docA = "file:///a.md";
    const docB = "file:///b.md";
    const s = scenario({ settings: { maxConcurrentRequests: 1 }, latencyMs: 5_000 });
    await s.setDisplayMode("bilingual");

    s.render(docA, "English A.\n");
    await s.advance(QUIET_MS);
    s.render(docB, "English B.\n");
    await s.advance(QUIET_MS);

    // Edit B to pure Target language just before A finishes, so A releases the slot during B's quiet period.
    await s.advance(4_000 - 100);
    s.render(docB, "全部改成简体中文。\n");
    await s.settle();

    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
    expect(s.sent.flatMap((request) => request.blocks)).toEqual(["English A."]);
  });
});

describe("scenario 6: Document brief", () => {
  const doc = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");

  it("is the first request for a document, and its text appears in every batch's system prompt", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render(DOC, doc);
    await s.advance(QUIET_MS);
    expect(s.requests.map((request) => request.kind)).toEqual(["brief"]);

    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation", "translation"]);
    expect(s.refreshes - refreshesBefore).toBe(1);
    for (const request of s.sent) {
      expect(request.system).toContain('\nDocument brief: A brief of "Paragraph 1.".\nKey terms: none.');
    }
    expect(s.render(DOC, doc)).toContain('<div class="twain-t">译 Paragraph 6.</div>');
  });

  it("is written from the first 12,000 characters of the document's text, with the translation's request parameters", async () => {
    const s = scenario({ settings: { reasoningEffort: "low" } });
    await s.setDisplayMode("bilingual");
    const head = `# Title\n\n${"Words and more words. ".repeat(1000)}`.slice(0, 12_000);
    const long = `${head}The part past the limit.\n`;
    s.render(DOC, long);
    await s.settle();

    const [brief, batch] = s.requests;
    expect(brief.kind).toBe("brief");
    expect(brief.input.endsWith(`\n${head}`)).toBe(true);
    expect(brief.input).not.toContain("past the limit");
    expect(brief.system).not.toBe(batch.system);
    expect(brief.url).toBe(batch.url);
    expect(brief.headers).toEqual(batch.headers);
    const { messages: _brief, ...briefParameters } = brief.body;
    const { messages: _batch, ...batchParameters } = batch.body;
    expect(briefParameters).toEqual(batchParameters);
    expect(briefParameters).toMatchObject({
      model: "test/model",
      stream: false,
      reasoning: { effort: "low" },
    });
  });

  it("leaves every Block a miss until it lands, then sends the latest render's misses", async () => {
    const s = scenario({ latencyMs: 3 * QUIET_MS });
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render(DOC, "First draft.\n");
    await s.advance(QUIET_MS);
    expect(s.requests.map((request) => request.kind)).toEqual(["brief"]);

    // An edit while the brief is in flight: still all source, and no second brief.
    expect(s.render(DOC, "Final text.\n")).toBe(s.plainRender("Final text.\n"));
    await s.advance(QUIET_MS);
    expect(s.requests).toHaveLength(1);

    await s.settle();
    expect(s.sent.map((request) => request.blocks)).toEqual([["Final text."]]);
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.render(DOC, "Final text.\n")).toContain('<div class="twain-t">译 Final text.</div>');
  });

  it("sends nothing when the latest render before it lands has no misses", async () => {
    const s = scenario({ latencyMs: 3 * QUIET_MS });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Half-typed text.\n");
    await s.advance(QUIET_MS);
    s.render(DOC, "```\ncode only\n```\n");
    await s.settle();

    expect(s.requests.map((request) => request.kind)).toEqual(["brief"]);
  });

  it("halts the run when the Document brief request fails after retries", async () => {
    let failBrief = true;
    const s = scenario({
      secrets: { "apiKey.openrouter": "sk-very-secret" },
      briefReply: () =>
        failBrief
          ? { status: 500, body: { error: { message: "Upstream error" } } }
          : { content: "A brief of the document.\nKey terms: none." },
    });
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render(DOC, doc);
    await s.settle();

    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "brief", "brief"]);
    expect(s.refreshes - refreshesBefore).toBe(1);
    const log = s.logLines.join("\n");
    expect(log).toContain("Document brief request failed: 500 Upstream error");
    expect(log).toContain("6 Blocks");
    expect(s.twain.status).toEqual({ kind: "halted", error: { message: "Upstream error" } });
    expect(s.runEnds).toEqual([{ kind: "halted", error: { message: "Upstream error" } }]);
    expect(log).not.toContain("sk-very-secret");

    // The refresh render shows the source and sends nothing more.
    expect(s.render(DOC, doc)).toBe(s.plainRender(doc));
    await s.settle();
    expect(s.requests).toHaveLength(3);

    // A retry asks for the brief again.
    failBrief = false;
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual([
      "brief",
      "brief",
      "brief",
      "brief",
      "translation",
      "translation",
    ]);
  });

  it("halts on an empty Document brief and translates after Retry", async () => {
    let emptyBrief = true;
    const s = scenario({
      briefReply: () =>
        emptyBrief ? { content: " \n\t " } : { content: "A brief of the document.\nKey terms: none." },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    const error = { message: "Document brief came back empty. Retry translation." };
    expect(s.requests.map((request) => request.kind)).toEqual(["brief"]);
    expect(s.twain.status).toEqual({ kind: "halted", error });
    expect(s.runEnds).toEqual([{ kind: "halted", error }]);
    expect(s.logLines.join("\n")).toContain("Document brief returned empty content (6 Blocks,");
    expect(s.logLines.join("\n")).not.toContain("request failed");
    expect(s.logLines.join("\n")).not.toContain("http.proxy");
    expect(s.render(DOC, doc)).toBe(s.plainRender(doc));
    await s.settle();
    expect(s.requests).toHaveLength(1);

    emptyBrief = false;
    s.retry();
    s.render(DOC, doc);
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual([
      "brief",
      "brief",
      "translation",
      "translation",
    ]);
    expect(s.render(DOC, doc)).toContain('<div class="twain-t">译 Paragraph 6.</div>');
  });

  it("isn't regenerated when the document is edited", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    const edited = doc.replace("Paragraph 1.", "An edited first paragraph.");
    s.render(DOC, edited);
    await s.settle();

    expect(s.requests.map((request) => request.kind)).toEqual([
      "brief",
      "translation",
      "translation",
      "translation",
    ]);
    expect(s.sent[2].blocks).toEqual(["An edited first paragraph."]);
    expect(s.sent[2].system).toBe(s.sent[0].system);
    expect(s.render(DOC, edited)).toContain('<div class="twain-t">译 An edited first paragraph.</div>');
  });

  it("is kept per translation context, so another Target language gets its own brief", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    s.settings.targetLanguage = "ja";
    s.render(DOC, doc);
    await s.settle();
    s.settings.targetLanguage = "zh-Hans";
    s.render(DOC, doc);
    await s.settle();

    const kinds = s.requests.map((request) => request.kind);
    expect(kinds).toEqual(["brief", "translation", "translation", "brief", "translation", "translation"]);
    expect(s.requests[3].system).toContain("Japanese");
  });

  it("makes identical text in two documents be requested twice", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render("file:///a.md", "# Document A\n\nSame text.\n");
    s.render("file:///b.md", "# Document B\n\nSame text.\n");
    await s.settle();

    expect(s.requests.filter((request) => request.kind === "brief")).toHaveLength(2);
    expect(s.sent.map((request) => request.blocks)).toEqual([
      ["Document A", "Same text."],
      ["Document B", "Same text."],
    ]);
  });
});

describe("scenario 12: two documents", () => {
  const docA = Array.from({ length: 20 }, (_, i) => `Document A, paragraph ${i + 1}.`).join("\n\n");
  const docB = Array.from({ length: 20 }, (_, i) => `Document B, paragraph ${i + 1}.`).join("\n\n");

  it("share one pending set and one refresh, with never more than 4 requests in flight", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render("file:///a.md", docA);
    s.render("untitled:Untitled-1", docB);
    await s.settle();

    expect(s.sent).toHaveLength(10);
    expect(s.maxInFlight).toBe(4);
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.render("file:///a.md", docA)).toContain("译 Document A, paragraph 20.");
    expect(s.render("untitled:Untitled-1", docB)).toContain("译 Document B, paragraph 20.");
  });
});

describe("markdownTwain.maxConcurrentRequests", () => {
  const docA = Array.from({ length: 40 }, (_, i) => `Document A, paragraph ${i + 1}.`).join("\n\n");
  const docB = Array.from({ length: 40 }, (_, i) => `Document B, paragraph ${i + 1}.`).join("\n\n");

  it("sets how many requests are in flight at once", async () => {
    const s = scenario({ settings: { maxConcurrentRequests: 16 } });
    await s.setDisplayMode("bilingual");
    s.render("file:///a.md", docA);
    s.render("untitled:Untitled-1", docB);
    await s.settle();

    expect(s.sent).toHaveLength(20);
    expect(s.maxInFlight).toBe(16);
    expect(s.render("file:///a.md", docA)).toContain("译 Document A, paragraph 40.");
    expect(s.render("untitled:Untitled-1", docB)).toContain("译 Document B, paragraph 40.");
  });

  it.each([0, -2, 2.5, "16", null])("means 4 when set to %j", async (value) => {
    const s = scenario({ settings: { maxConcurrentRequests: value as number } });
    await s.setDisplayMode("bilingual");
    s.render("file:///a.md", docA);
    s.render("untitled:Untitled-1", docB);
    await s.settle();

    expect(s.sent).toHaveLength(20);
    expect(s.maxInFlight).toBe(4);
  });

  it("applies a new value at once and keeps the Blocks that landed", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render("file:///a.md", docA);
    await s.settle();
    expect(s.maxInFlight).toBe(4);

    s.settings.maxConcurrentRequests = 16;
    s.twain.settingsChanged();
    s.render("file:///a.md", docA);
    s.render("untitled:Untitled-1", docB);
    await s.settle();

    expect(s.requests.filter((request) => request.kind === "brief")).toHaveLength(2);
    expect(s.sent).toHaveLength(20);
    // Document B's 10 batches go out together.
    expect(s.maxInFlight).toBe(10);
  });
});

describe("markdownTwain.persistentCache", () => {
  const doc = "# Title\n\nFirst paragraph.\n\nSecond paragraph.\n";
  const savedBlocks = (store: MemoryStore) => store.saved?.cache.map(([, content]) => content);

  /** A window that translates `text` and settles, with the setting on unless `persistentCache` says otherwise. */
  async function windowTranslating(store: MemoryStore, text = doc, persistentCache = true) {
    const s = scenario({ store, persistentCache });
    await s.setDisplayMode("bilingual");
    s.render(DOC, text);
    await s.settle();
    return s;
  }

  it("is off by default: nothing is saved, and a cache an earlier session saved is deleted", async () => {
    const store = memoryStore();
    await windowTranslating(store);
    expect(savedBlocks(store)).toEqual(["Title", "First paragraph.", "Second paragraph."]);

    const s = await windowTranslating(store, doc, false);
    expect(s.sent).toHaveLength(1);
    expect(store.saved).toBeUndefined();
  });

  it("shows a reloaded document's translations at once, with no request", async () => {
    const store = memoryStore();
    await windowTranslating(store);

    const s = scenario({ store, persistentCache: true });
    await s.setDisplayMode("bilingual");
    const html = s.render(DOC, doc);
    await s.settle();
    expect(html).toContain("译 First paragraph.");
    expect(html).toContain("译 Second paragraph.");
    expect(s.requests).toHaveLength(0);
  });

  it("sends only the edited Blocks of a mostly unchanged document, under its saved Document brief", async () => {
    const store = memoryStore();
    const before = await windowTranslating(store);

    const s = await windowTranslating(store, doc.replace("Second paragraph.", "Second paragraph, edited."));
    expect(s.requests.map((request) => request.kind)).toEqual(["translation"]);
    expect(s.sent[0].blocks).toEqual(["Second paragraph, edited."]);
    expect(s.sent[0].system).toBe(before.sent[0].system);
  });

  it("writes a new Document brief once a reloaded document has mostly changed, then keeps it", async () => {
    const store = memoryStore();
    await windowTranslating(store);

    const changed = "A new opening.\n\n# Title\n\nA new paragraph.\n";
    const s = await windowTranslating(store, changed);
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
    expect(s.sent[0].system).toContain('A brief of "A new opening."');
    expect(s.sent[0].blocks).toEqual(["A new opening.", "Title", "A new paragraph."]);
    expect(savedBlocks(store)).toEqual(["A new opening.", "Title", "A new paragraph."]);

    // Within a session the brief stays frozen, however much the document changes.
    s.render(DOC, "Another opening.\n\n# Title\n\nAnother paragraph.\n");
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation", "translation"]);
  });

  it("keeps the newest 50,000 Blocks that have a Document brief, and only the briefs with Blocks", async () => {
    const store = memoryStore();
    const oldDoc = "file:///old.md";
    const goneDoc = "file:///gone.md";

    // Seed two real briefs (oldDoc and goneDoc) and pad oldDoc to 50,000 cached Blocks.
    const seed = scenario({ store, persistentCache: true });
    await seed.setDisplayMode("bilingual");
    seed.render(oldDoc, "Old 0.\n");
    seed.render(goneDoc, "Gone.\n");
    await seed.settle();

    const seeded = store.saved;
    expect(seeded).toBeDefined();
    if (!seeded) return;
    const oldBriefIndex = seeded.briefs.findIndex(([briefKey]) => briefKey.startsWith(oldDoc));
    expect(oldBriefIndex).toBeGreaterThanOrEqual(0);
    // Keep only goneDoc's brief (with no Blocks) and 50,000 Blocks under oldDoc.
    seeded.cache = Array.from({ length: 50_000 }, (_, i) => [
      oldBriefIndex,
      `Old ${i}.`,
      { kind: "noTranslationNeeded" as const },
    ]);

    await windowTranslating(store);

    const blocks = savedBlocks(store) ?? [];
    expect(blocks).toHaveLength(50_000);
    expect(blocks[0]).toBe("Old 3.");
    expect(blocks.slice(-3)).toEqual(["Title", "First paragraph.", "Second paragraph."]);
    expect(store.saved?.briefs.map(([briefKey]) => briefKey)).toEqual([
      expect.stringMatching(/^file:\/\/\/old\.md\n/),
      expect.stringMatching(/^file:\/\/\/doc\.md\n/),
    ]);
  });

  it("evicts the oldest Blocks across reloads rather than scrambling order by document", async () => {
    const store = memoryStore();
    const docA = "file:///a.md";
    const docB = "file:///b.md";
    const docC = "file:///c.md";

    // A1 lands first, then 49,998 Blocks of B, then A2 (newest).
    const first = scenario({ store, persistentCache: true });
    await first.setDisplayMode("bilingual");
    first.render(docA, "A1.\n");
    first.render(docB, "Old 0.\n");
    await first.settle();

    // Pad B's saved cache to 49,998 entries using the real brief index produced for B.
    const saved = store.saved;
    expect(saved).toBeDefined();
    if (!saved) return;
    const bIndex = saved.briefs.findIndex(([briefKey]) => briefKey.startsWith(docB));
    expect(bIndex).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < 49_998; i++) saved.cache.push([bIndex, `Old ${i}.`, { kind: "noTranslationNeeded" }]);

    // Reload, then translate A2 so A2 is newer than every Block of B.
    const second = scenario({ store, persistentCache: true });
    await second.setDisplayMode("bilingual");
    second.render(docA, "A1.\n\nA2.\n");
    await second.settle();

    // Reload again, then add 2 new Blocks in C; A1 and Old 0 should be evicted, while A2 stays cached.
    const third = scenario({ store, persistentCache: true });
    await third.setDisplayMode("bilingual");
    third.render(docC, "C1.\n\nC2.\n");
    await third.settle();

    const fourth = scenario({ store, persistentCache: true });
    await fourth.setDisplayMode("bilingual");
    const html = fourth.render(docA, "A1.\n\nA2.\n");
    expect(html).toContain("译 A2.");
    expect(html).not.toContain("译 A1.");
  });

  it("saves every few seconds while a run goes on, so a reload keeps what has landed", async () => {
    const store = memoryStore();
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    const s = scenario({ store, persistentCache: true, latencyMs: 2_000 });
    await s.setDisplayMode("bilingual");
    s.render(DOC, long);
    // The brief lands after 2 seconds; the save 3 seconds later holds the first 4 batches, which landed in between.
    await s.advance(QUIET_MS + 2_000 + 3_000 + 1);
    expect(s.twain.status.kind).toBe("translating");
    expect(savedBlocks(store)).toHaveLength(16);

    // Reloading mid-run keeps the saved Document brief and the 16 landed Blocks, sending only the remaining 24.
    const reloaded = scenario({ store, persistentCache: true });
    await reloaded.setDisplayMode("bilingual");
    const html = reloaded.render(DOC, long);
    expect(html).toContain("译 Paragraph 1.");
    expect(html).toContain("译 Paragraph 16.");
    await reloaded.settle();
    expect(reloaded.requests.map((request) => request.kind)).not.toContain("brief");
    expect(reloaded.sent.flatMap((request) => request.blocks)).toEqual(
      Array.from({ length: 24 }, (_, i) => `Paragraph ${i + 17}.`),
    );

    await s.settle();
    expect(savedBlocks(store)).toHaveLength(40);
  });

  it("counts repeated Blocks by occurrence when checking whether a reloaded document has mostly changed", async () => {
    const store = memoryStore();
    await windowTranslating(store, "Repeated.\n\nRepeated.\n\nRepeated.\n\nFirst.\n\nSecond.\n");

    const s = await windowTranslating(store, "Changed.\n\nChanged.\n\nChanged.\n\nFirst.\n\nSecond.\n");
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
    expect(s.sent[0].blocks).toEqual(["Changed.", "First.", "Second."]);
  });

  it("keeps Target-language Blocks out of requests when a reloaded mixed document refreshes its Document brief", async () => {
    const store = memoryStore();
    await windowTranslating(store, "第一段中文。\n\nOne.\n\nTwo.\n\nThree.\n");

    const s = await windowTranslating(store, "第一段中文。\n\nNew one.\n\nNew two.\n\nNew three.\n");
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
    expect(s.sent[0].blocks).toEqual(["New one.", "New two.", "New three."]);
  });

  it("freezes the Document brief's Block fingerprints from the version sent for the brief", async () => {
    const store = memoryStore();
    const first = scenario({ store, persistentCache: true, latencyMs: 3_000 });
    await first.setDisplayMode("bilingual");
    first.render(DOC, "Draft one.\n\nDraft two.\n\nDraft three.\n");
    await first.advance(QUIET_MS + 100);
    // While the brief for the draft is in flight, rewrite the document completely.
    const rewritten = "Final one.\n\nFinal two.\n\nFinal three.\n";
    first.render(DOC, rewritten);
    await first.settle();

    // After reload, the persisted brief was for the draft, so the rewritten document refreshes its brief.
    const reloaded = await windowTranslating(store, rewritten);
    expect(reloaded.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
    expect(reloaded.sent[0].system).toContain('A brief of "Final one."');
  });

  it("refreshes a persisted Document brief when most of the document's Blocks were deleted", async () => {
    const store = memoryStore();
    await windowTranslating(store, "One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.\n");

    const reloaded = await windowTranslating(store, "Five.\n");
    expect(reloaded.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
    expect(reloaded.sent[0].blocks).toEqual(["Five."]);
  });

  it("discards a cache loaded while another window clears it", async () => {
    const baseStore = memoryStore();
    await windowTranslating(baseStore);

    // Simulate another window clearing right after `load()` reads the old cache during startup.
    const racingStore: MemoryStore = {
      get saved() {
        return baseStore.saved;
      },
      load() {
        const loaded = baseStore.load();
        baseStore.clear(10_000);
        return loaded;
      },
      save: (stored, expectedClearedAt) => baseStore.save(stored, expectedClearedAt),
      clear: (at) => baseStore.clear(at),
      clearedAt: () => baseStore.clearedAt(),
    };
    const b = scenario({ store: racingStore, persistentCache: true });
    await b.setDisplayMode("bilingual");
    expect(b.render(DOC, doc)).not.toContain("译");
    await b.settle();
    expect(b.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
  });

  it("saves what is in memory when turned on and deletes the file when turned off, without restarting translation", async () => {
    const store = memoryStore();
    const s = await windowTranslating(store, doc, false);
    const refreshes = s.refreshes;

    s.persistentCache = true;
    s.twain.settingsChanged();
    expect(savedBlocks(store)).toEqual(["Title", "First paragraph.", "Second paragraph."]);

    s.persistentCache = false;
    s.twain.settingsChanged();
    expect(store.saved).toBeUndefined();
    expect(s.refreshes).toBe(refreshes);
  });

  it("keeps a clear from one window when another window still holds the old Blocks", async () => {
    const store = memoryStore();
    const a = await windowTranslating(store);
    // Window B loads the same cache but never renders the first document.
    const b = scenario({ store, persistentCache: true });
    await b.setDisplayMode("bilingual");

    expect(a.twain.clearCache()).toBe(true);
    expect(store.saved).toBeUndefined();
    b.render("file:///other.md", "Another document.\n");
    await b.settle();
    expect(savedBlocks(store)).toEqual(["Another document."]);
    expect(store.saved?.briefs.map(([briefKey]) => briefKey)).toEqual([
      expect.stringMatching(/^file:\/\/\/other\.md\n/),
    ]);

    // B dropped its old copy too, so the first document is translated again there.
    b.render(DOC, doc);
    await b.settle();
    expect(b.sent.map((request) => request.blocks)).toEqual([
      ["Another document."],
      ["Title", "First paragraph.", "Second paragraph."],
    ]);
  });

  it("drops cleared translations in another window on its next render without waiting for a save", async () => {
    const store = memoryStore();
    const a = await windowTranslating(store);
    const b = scenario({ store, persistentCache: true });
    await b.setDisplayMode("bilingual");
    expect(b.render(DOC, doc)).toContain("译 First paragraph.");

    expect(a.twain.clearCache()).toBe(true);
    expect(b.render(DOC, doc)).not.toContain("译");
    await b.settle();
    expect(b.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);
  });

  it("keeps a clear made while persistentCache is off when another window turns it back on", async () => {
    const store = memoryStore();
    const a = await windowTranslating(store);
    const b = scenario({ store, persistentCache: true });

    a.persistentCache = false;
    a.twain.settingsChanged();
    b.persistentCache = false;
    b.twain.settingsChanged();

    await a.setDisplayMode("originalOnly");
    expect(a.twain.clearCache()).toBe(true);

    b.persistentCache = true;
    b.twain.settingsChanged();
    expect(savedBlocks(store) ?? []).toEqual([]);
  });

  it("reports a clear that left a copy on disk", async () => {
    const store = memoryStore(undefined, { failClear: true });
    const s = await windowTranslating(store);
    expect(s.twain.clearCache()).toBe(false);
  });

  it("forgets every translation, in memory and on disk, on Clear Translation Cache", async () => {
    const store = memoryStore();
    const s = await windowTranslating(store);
    const refreshes = s.refreshes;

    s.twain.clearCache();
    expect(store.saved).toBeUndefined();
    expect(s.refreshes - refreshes).toBe(1);
    expect(s.render(DOC, doc)).not.toContain("译");
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual([
      "brief",
      "translation",
      "brief",
      "translation",
    ]);
  });
});

describe("status", () => {
  const doc = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");

  it("is preparing while the Document brief is written, then counts Blocks landed, then goes idle", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    expect(s.twain.status).toEqual({ kind: "idle" });
    s.render(DOC, doc);
    await s.advance(QUIET_MS);
    expect(s.twain.status).toEqual({ kind: "preparing" });

    await s.settle();
    expect(s.statuses).toEqual([
      { kind: "preparing" },
      { kind: "translating", landed: 0, total: 6 },
      { kind: "translating", landed: 4, total: 6 },
      { kind: "idle" },
    ]);
    expect(s.runEnds).toEqual([]);
  });

  it("counts only the edited Block once the brief exists", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();
    s.statuses.length = 0;

    s.render(DOC, doc.replace("Paragraph 3.", "An edited paragraph."));
    await s.advance(QUIET_MS - 1);
    expect(s.statuses).toEqual([]);
    await s.settle();
    expect(s.statuses).toEqual([{ kind: "translating", landed: 0, total: 1 }, { kind: "idle" }]);
  });

  it("counts Blocks across documents, including misses that join the run and Blocks that fail", async () => {
    const s = scenario({
      latencyMs: 3 * QUIET_MS,
      reply: (request) => ({
        content: joinResponseParts(
          request.blocks.map((block) => (block === "B fails." ? "" : fakeTranslation(block))),
        ),
      }),
    });
    await s.setDisplayMode("bilingual");
    s.render("file:///a.md", "A one.\n\nA two.\n");
    await s.advance(QUIET_MS);
    s.render("file:///b.md", "B one.\n\nB fails.\n\nB three.\n");
    await s.settle();

    // Preparing until no brief is pending or a Block has landed; B's Blocks join A's run.
    expect(s.statuses).toEqual([
      { kind: "preparing" },
      { kind: "translating", landed: 0, total: 5 },
      { kind: "translating", landed: 2, total: 5 },
      { kind: "someFailed", count: 1, total: 5 },
    ]);
    expect(s.runEnds).toEqual([{ kind: "finishedWithFailures", count: 1, total: 5 }]);
  });

  it("goes idle when originalOnly is picked mid-run, with no run-end event", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.advance(QUIET_MS + LATENCY_MS * 1.5);
    expect(s.twain.status).toEqual({ kind: "translating", landed: 0, total: 6 });

    await s.setDisplayMode("originalOnly");
    expect(s.twain.status).toEqual({ kind: "idle" });
    await s.settle();
    expect(s.statuses.at(-1)).toEqual({ kind: "idle" });
    expect(s.runEnds).toEqual([]);
  });

  it("clears someFailed when a translated mode is picked or originalOnly is picked", async () => {
    const s = scenario({ reply: () => ({ content: "" }) });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.twain.status).toEqual({ kind: "someFailed", count: 1, total: 1 });

    await s.setDisplayMode("translationOnly");
    expect(s.twain.status).toEqual({ kind: "idle" });
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.twain.status).toEqual({ kind: "someFailed", count: 1, total: 1 });

    await s.setDisplayMode("originalOnly");
    expect(s.twain.status).toEqual({ kind: "idle" });
    expect(s.runEnds).toHaveLength(2);
  });

  it("makes Retry refresh only in a translated mode", async () => {
    const s = scenario();
    const refreshesBefore = s.refreshes;
    s.retry();
    expect(s.refreshes).toBe(refreshesBefore);

    await s.setDisplayMode("bilingual");
    const refreshesAfter = s.refreshes;
    s.retry();
    expect(s.refreshes - refreshesAfter).toBe(1);
  });
});

describe("requests", () => {
  it("follow a resolved auto Target language, cached under the resolved tag", async () => {
    const s = scenario({ settings: { targetLanguage: "auto", displayLanguage: "zh-tw" } });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.sent[0].input).toBe("Hello.");
    expect(s.sent[0].body.messages[1].content).toMatch(/^Translate to Traditional Chinese:/);

    // The same resolved language, set explicitly, hits the same cache entry.
    s.settings.targetLanguage = "zh-Hant";
    expect(s.render(DOC, "Hello.\n")).toContain('<div class="twain-t">译 Hello.</div>');
  });
});

describe("scenario 13: settings changes", () => {
  it("starts over in the new Target language while translation is in flight", async () => {
    const s = scenario({
      latencyMs: LATENCY_MS * 10,
      reply: (request) => ({
        content: request.system.includes("French") ? "FR Hello." : "ZH Hello.",
      }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS * 10 + 1);
    expect(s.sent).toHaveLength(1);

    s.settings.targetLanguage = "fr";
    const refreshesBefore = s.refreshes;
    s.twain.settingsChanged();
    expect(s.aborted).toBe(1);
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.twain.status).toEqual({ kind: "idle" });

    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual([
      "brief",
      "translation",
      "brief",
      "translation",
    ]);
    expect(s.requests[2].system).toContain("French");
    expect(s.sent[1].body.messages[1].content).toMatch(/^Translate to French:/);
    expect(s.sent[1].system).toContain('A brief of "Hello."');
    const html = s.render(DOC, "Hello.\n");
    expect(html).toContain('<div class="twain-t">FR Hello.</div>');
    expect(html).not.toContain("ZH Hello.");
  });

  it("reuses an equivalent cache and brief but reads the new Custom key source for new Blocks", async () => {
    const s = scenario({
      settings: {
        provider: "custom",
        customBaseUrl: "http://localhost:1234/v1",
        customApiKeyEnv: "OLD_KEY",
      },
      env: { OLD_KEY: "sk-old", NEW_KEY: "sk-new" },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();

    s.settings.customApiKeyEnv = "NEW_KEY";
    s.twain.settingsChanged();
    expect(s.render(DOC, "Hello.\n")).toContain('<div class="twain-t">译 Hello.</div>');
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation"]);

    s.render(DOC, "Hello.\n\nAnother block.\n");
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation", "translation"]);
    expect(s.sent[1].blocks).toEqual(["Another block."]);
    expect(s.sent[1].headers.Authorization).toBe("Bearer sk-new");
  });

  it("discards a late answer from the old settings", async () => {
    const s = scenario({ ignoreAbort: true, latencyMs: LATENCY_MS * 10 });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS * 10 + 1);
    expect(s.sent).toHaveLength(1);

    s.settings.targetLanguage = "ja";
    s.twain.settingsChanged();
    const refreshesAfterChange = s.refreshes;
    await s.advance(LATENCY_MS * 10);
    expect(s.refreshes).toBe(refreshesAfterChange);
    expect(s.twain.status).toEqual({ kind: "idle" });

    s.settings.targetLanguage = "zh-Hans";
    s.twain.settingsChanged();
    expect(s.render(DOC, "Hello.\n")).toBe(s.plainRender("Hello.\n"));
    await s.settle();
    expect(s.sent).toHaveLength(2);
  });

  it("aborts in-flight batches and leaves queued batches from the old settings unsent", async () => {
    const s = scenario({ latencyMs: LATENCY_MS * 10 });
    const doc = Array.from({ length: 20 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.advance(QUIET_MS + LATENCY_MS * 10 + 1);
    expect(s.sent).toHaveLength(4);

    s.settings.targetLanguage = "ja";
    s.twain.settingsChanged();
    expect(s.aborted).toBe(4);
    await s.advance(LATENCY_MS * 10);
    expect(s.sent).toHaveLength(4);

    s.render(DOC, doc);
    await s.settle();
    expect(s.sent.slice(4).flatMap((request) => request.blocks)).toHaveLength(20);
    expect(s.sent.slice(4).every((request) => request.system.includes("Japanese"))).toBe(true);
  });

  it("clears a halted run so the next render starts with the new connection", async () => {
    const s = scenario({
      reply: (request) =>
        request.body.model === "broken"
          ? { status: 401, body: { error: { message: "Bad credentials" } } }
          : { content: joinResponseParts(request.blocks.map(fakeTranslation)) },
      settings: { model: "broken" },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.twain.status.kind).toBe("halted");

    s.settings.model = "working";
    s.twain.settingsChanged();
    expect(s.twain.status).toEqual({ kind: "idle" });
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.twain.status).toEqual({ kind: "idle" });
    expect(s.requests.filter((request) => request.kind === "brief")).toHaveLength(2);
    expect(s.sent.map((request) => request.body.model)).toEqual(["broken", "working"]);
  });

  it("clears failed Blocks even when the changed setting leaves the cache context equivalent", async () => {
    let attempts = 0;
    const s = scenario({
      reply: () => ({ content: attempts++ === 0 ? "" : "译 Hello." }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.twain.status).toEqual({ kind: "someFailed", count: 1, total: 1 });

    s.settings.customApiKeyEnv = "IGNORED_FOR_PRESET";
    s.twain.settingsChanged();
    expect(s.twain.status).toEqual({ kind: "idle" });
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.requests.map((request) => request.kind)).toEqual(["brief", "translation", "translation"]);
    expect(s.render(DOC, "Hello.\n")).toContain('<div class="twain-t">译 Hello.</div>');
  });

  it("does not refresh or send requests in originalOnly, including after a quiet-period render", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.setDisplayMode("originalOnly");
    const refreshesBefore = s.refreshes;
    s.settings.targetLanguage = "ja";
    s.twain.settingsChanged();
    await s.settle();
    expect(s.refreshes).toBe(refreshesBefore);
    expect(s.requests).toHaveLength(0);
    expect(s.twain.status).toEqual({ kind: "idle" });
  });

  it("leaves a run alone when settings are unchanged", async () => {
    const s = scenario({ latencyMs: LATENCY_MS * 10 });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS * 10 + 1);
    expect(s.sent).toHaveLength(1);
    const refreshesBefore = s.refreshes;
    const abortedBefore = s.aborted;

    s.twain.settingsChanged();
    expect(s.aborted).toBe(abortedBefore);
    expect(s.refreshes).toBe(refreshesBefore);

    await s.settle();
    expect(s.sent).toHaveLength(1);
    expect(s.render(DOC, "Hello.\n")).toContain('<div class="twain-t">译 Hello.</div>');
  });
});

describe("request failure handling", () => {
  it("halts on a non-retryable request error, then retries when a translated mode is picked", async () => {
    let attempts = 0;
    const s = scenario({
      secrets: { "apiKey.openrouter": "sk-very-secret" },
      reply: () =>
        attempts++ === 0
          ? { status: 401, body: { error: { message: "No auth credentials found" } } }
          : { content: "译 Hello." },
    });
    await s.setDisplayMode("bilingual");
    const refreshesBefore = s.refreshes;
    s.render(DOC, "Hello.\n");
    await s.settle();

    expect(s.sent).toHaveLength(1);
    expect(s.refreshes - refreshesBefore).toBe(1);
    expect(s.logLines.join("\n")).toContain("401");
    expect(s.logLines.join("\n")).toContain("No auth credentials found");
    expect(s.logLines.join("\n")).not.toContain("sk-very-secret");
    expect(s.logLines.join("\n")).not.toContain("Authorization");

    expect(s.twain.status).toEqual({
      kind: "halted",
      error: { message: "No auth credentials found", fix: "setApiKey" },
    });
    expect(s.runEnds).toEqual([
      { kind: "halted", error: { message: "No auth credentials found", fix: "setApiKey" } },
    ]);

    // Renders while halted remember misses but don't dispatch them.
    expect(s.render(DOC, "Hello.\n")).toBe(s.plainRender("Hello.\n"));
    await s.settle();
    expect(s.sent).toHaveLength(1);

    // Picking a translated mode clears the halt and lets the next render retry.
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();
    expect(s.sent).toHaveLength(2);
    expect(s.twain.status).toEqual({ kind: "idle" });
  });

  it("treats an empty translation as a failure", async () => {
    const s = scenario({ reply: () => ({ content: "  <think>…</think>  " }) });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();

    expect(s.render(DOC, "Hello.\n")).toBe(s.plainRender("Hello.\n"));
    await s.settle();
    expect(s.sent).toHaveLength(1);
  });

  it("drops the run and discards late results when originalOnly is picked", async () => {
    const s = scenario();
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS * 1.5);
    expect(s.sent).toHaveLength(1);

    await s.setDisplayMode("originalOnly");
    const refreshesAfter = s.refreshes;
    await s.settle();
    expect(s.refreshes).toBe(refreshesAfter);

    await s.setDisplayMode("bilingual");
    expect(s.render(DOC, "Hello.\n")).toBe(s.plainRender("Hello.\n"));
  });

  it("aborts in-flight requests, leaves queued requests unsent, and retries all Blocks later", async () => {
    const s = scenario();
    const doc = Array.from({ length: 20 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.advance(QUIET_MS + LATENCY_MS * 1.5);
    expect(s.sent).toHaveLength(4);

    await s.setDisplayMode("originalOnly");
    const refreshesAfter = s.refreshes;
    expect(s.aborted).toBe(4);
    expect(s.render(DOC, doc)).toBe(s.plainRender(doc));
    await s.settle();
    expect(s.sent).toHaveLength(4);
    expect(s.refreshes).toBe(refreshesAfter);

    await s.setDisplayMode("translationOnly");
    s.render(DOC, doc);
    await s.settle();
    expect(s.sent.slice(4).flatMap((request) => request.blocks)).toHaveLength(20);
  });

  it("discards answers that arrive after cancellation", async () => {
    const s = scenario({ ignoreAbort: true });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS * 1.5);
    await s.setDisplayMode("originalOnly");
    const refreshesAfter = s.refreshes;
    await s.settle();
    expect(s.aborted).toBe(1);
    expect(s.refreshes).toBe(refreshesAfter);

    await s.setDisplayMode("translationOnly");
    expect(s.render(DOC, "Hello.\n")).toBe(s.plainRender("Hello.\n"));
    await s.settle();
    expect(s.sent).toHaveLength(2);
  });

  it("does not send a request when cancellation happens while reading the key", async () => {
    const s = scenario({ secretLatencyMs: LATENCY_MS * 10 });
    const pickingMode = s.setDisplayMode("bilingual");
    await s.advance(LATENCY_MS * 10);
    await pickingMode;
    s.render(DOC, "Hello.\n");
    await s.advance(QUIET_MS + LATENCY_MS);
    await s.setDisplayMode("originalOnly");
    await s.settle();

    expect(s.requests).toHaveLength(0);
    expect(s.render(DOC, "Hello.\n")).toBe(s.plainRender("Hello.\n"));
  });
});

describe("retry and halted runs", () => {
  it("halts once on a 401 and exposes the classified fix", async () => {
    const s = scenario({
      reply: () => ({ status: 401, body: { error: { message: "No auth credentials found" } } }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();

    expect(s.sent).toHaveLength(1);
    expect(s.twain.status).toEqual({
      kind: "halted",
      error: { message: "No auth credentials found", fix: "setApiKey" },
    });
    expect(s.runEnds).toEqual([
      { kind: "halted", error: { message: "No auth credentials found", fix: "setApiKey" } },
    ]);
  });

  it("aborts in-flight requests and leaves queued Blocks unsent after a 401", async () => {
    const doc = Array.from({ length: 20 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    const s = scenario({
      reply: () => ({ status: 401, body: { error: { message: "Bad credentials" } } }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    expect(s.sent).toHaveLength(4);
    expect(s.aborted).toBeGreaterThan(0);
    expect(s.runEnds).toHaveLength(1);
    expect(s.twain.status.kind).toBe("halted");
    s.render(DOC, doc);
    await s.settle();
    expect(s.sent).toHaveLength(4);
  });

  it("halts when the Document brief fails and sends no translations", async () => {
    const s = scenario({
      briefReply: () => ({ status: 401, body: { error: { message: "Bad credentials" } } }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "First.\n\nSecond.\n");
    await s.settle();

    expect(s.requests.map((request) => request.kind)).toEqual(["brief"]);
    expect(s.twain.status).toEqual({
      kind: "halted",
      error: { message: "Bad credentials", fix: "setApiKey" },
    });
    expect(s.runEnds).toEqual([{ kind: "halted", error: { message: "Bad credentials", fix: "setApiKey" } }]);
  });

  it("resumes a halted run after Retry and retries only unlanded Blocks", async () => {
    let attempts = 0;
    const doc = Array.from({ length: 5 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
    const s = scenario({
      reply: (request) => {
        attempts++;
        if (attempts === 1) return { content: joinResponseParts(request.blocks.map(fakeTranslation)) };
        if (attempts === 2) return { status: 401, body: { error: { message: "Bad credentials" } } };
        return { content: joinResponseParts(request.blocks.map(fakeTranslation)) };
      },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, doc);
    await s.settle();

    expect(s.twain.status.kind).toBe("halted");
    s.retry();
    expect(s.twain.status).toEqual({ kind: "idle" });
    s.render(DOC, doc);
    await s.settle();

    expect(s.sent.map((request) => request.blocks)).toEqual([
      ["Paragraph 1.", "Paragraph 2.", "Paragraph 3.", "Paragraph 4."],
      ["Paragraph 5."],
      ["Paragraph 5."],
    ]);
    expect(s.runEnds).toEqual([{ kind: "halted", error: { message: "Bad credentials", fix: "setApiKey" } }]);
    expect(s.twain.status).toEqual({ kind: "idle" });
  });

  it("logs a Document brief's network failure with its sanitized cause", async () => {
    const key = "mock-secret-key";
    const s = scenario({
      secrets: { "apiKey.openrouter": key },
      briefReply: () => {
        throw Object.assign(new Error(`fetch failed with ${key}`), {
          cause: { code: "ECONNRESET", message: `connection reset for ${key}` },
        });
      },
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();

    expect(s.runEnds).toEqual([
      {
        kind: "halted",
        error: {
          message: "ECONNRESET connection reset for [redacted]. Check VS Code's `http.proxy` setting.",
        },
      },
    ]);
    expect(s.logLines.join("\n")).toContain(
      "Document brief request failed: ECONNRESET connection reset for [redacted]",
    );
    expect(s.logLines.join("\n")).not.toContain(key);
  });

  it("never writes the API key or headers to the log", async () => {
    const secret = "sk-secret-value";
    const s = scenario({
      settings: {
        provider: "custom",
        customBaseUrl: "https://llm.example/v1",
        model: "private/model-id",
      },
      secrets: { "apiKey.custom": secret },
      reply: () => ({
        status: 401,
        body: { error: { message: `Rejected credential ${secret}` } },
      }),
    });
    await s.setDisplayMode("bilingual");
    s.render(DOC, "Hello.\n");
    await s.settle();

    const log = s.logLines.join("\n");
    expect(log).toContain("401");
    expect(log).toContain("https://llm.example/v1/chat/completions");
    expect(log).toContain("private/model-id");
    expect(log).not.toContain(secret);
    expect(log).not.toContain("Authorization");
    expect(log).not.toContain("Bearer");
    expect(JSON.stringify(s.twain.status)).not.toContain(secret);
    expect(JSON.stringify(s.runEnds)).not.toContain(secret);
  });
});
