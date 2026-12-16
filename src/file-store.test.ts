import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { StoredTranslations } from "./core/translation.ts";
import { fileStore } from "./file-store.ts";

let directory: string;
let file: string;
let errors: string[];
const log = { info: () => {}, error: (message: string) => errors.push(message) };
const stored: StoredTranslations = {
  briefs: [
    [
      "file:///doc.md",
      {
        context: {
          key: '{"context":1}',
          url: "https://example.com",
          model: "test/model",
          targetLanguage: "Simplified Chinese",
          targetTag: "zh-Hans",
          system: "system",
          userPrefix: "prefix",
        },
        blocks: ["abc"],
      },
    ],
  ],
  cache: [[0, "Hello.", { kind: "translation", text: "你好。" }]],
};
/** Makes `file` a directory with something in it, so renaming onto it or deleting it fails. */
const blockFile = () => fs.mkdirSync(path.join(file, "blocker"), { recursive: true });

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-twain-"));
  file = path.join(directory, "cache.json");
  errors = [];
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

it("loads what it saved, and nothing without logging when there is no file yet", () => {
  const store = fileStore(file, log);
  expect(store.load()).toBeUndefined();
  store.save(stored);
  expect(fileStore(file, log).load()).toEqual(stored);
  expect(errors).toEqual([]);
});

it("logs a file it can't read and loads nothing from it", () => {
  fs.writeFileSync(file, "{ not json");
  expect(fileStore(file, log).load()).toBeUndefined();
  expect(errors).toEqual([expect.stringContaining("Couldn't read the translation cache")]);
});

it.each([
  ["valid JSON with wrong top-level type", "null"],
  ["valid JSON array", "[]"],
  ["missing version", "{}"],
  ["older schema version", JSON.stringify({ version: 1, briefs: [], cache: [] })],
  ["missing clearedAt", JSON.stringify({ version: 2, briefs: [], cache: [] })],
  ["invalid clearedAt", JSON.stringify({ version: 2, clearedAt: "bad", briefs: [], cache: [] })],
  ["malformed cache field", JSON.stringify({ version: 2, clearedAt: 0, briefs: [], cache: {} })],
  [
    "malformed brief entry",
    JSON.stringify({ version: 2, clearedAt: 0, briefs: [["k", { context: "bad", blocks: [] }]], cache: [] }),
  ],
])("logs a file with %s and loads nothing from it", (_label, raw) => {
  fs.writeFileSync(file, raw);
  expect(fileStore(file, log).load()).toBeUndefined();
  expect(errors).toEqual([expect.stringContaining("Couldn't read the translation cache")]);
});

it("reports when the cache directory cannot be read during clear, while treating a missing directory as clean", () => {
  const missing = path.join(directory, "does-not-exist", "cache.json");
  expect(fileStore(missing, log).clear()).toBe(true);
  expect(errors).toEqual([]);

  const blocker = path.join(directory, "not-a-directory");
  fs.writeFileSync(blocker, "file");
  expect(fileStore(path.join(blocker, "cache.json"), log).clear()).toBe(false);
  expect(errors).toContainEqual(
    expect.stringContaining(`Couldn't inspect ${blocker} for temporary cache files`),
  );
});

it("removes its temporary file when a save fails", () => {
  blockFile();
  fileStore(file, log).save(stored);
  expect(fs.readdirSync(directory)).toEqual(["cache.json"]);
  expect(errors).toEqual([expect.stringContaining("Couldn't save the translation cache")]);
});

it("deletes the cache and what interrupted saves left behind", () => {
  const store = fileStore(file, log);
  store.save(stored);
  fs.writeFileSync(`${file}.4242.tmp`, "source text");
  expect(store.clear()).toBe(true);
  expect(fs.readdirSync(directory)).toEqual([]);
});

it("records when it was cleared, for every window", () => {
  const store = fileStore(file, log);
  expect(store.clearedAt()).toBe(0);
  expect(store.clear(1_000)).toBe(true);
  expect(fileStore(file, log).clearedAt()).toBe(1_000);
  // Turning the setting off clears without a time, and keeps the last one.
  expect(store.clear()).toBe(true);
  expect(store.clearedAt()).toBe(1_000);
  expect(fs.readdirSync(directory)).toEqual(["cache.json.cleared"]);
});

it("reports a copy it couldn't delete", () => {
  blockFile();
  expect(fileStore(file, log).clear(1_000)).toBe(false);
  expect(errors).toEqual([expect.stringContaining(`Couldn't delete ${file}`)]);
});

it("isolates cache files by clear generation so a stale save cannot resurrect old text or remove a newer generation", () => {
  const storeA = fileStore(file, log);
  const storeB = fileStore(file, log);
  expect(storeA.clear(1_000)).toBe(true);
  // B started preparing its save at generation 0; by the time it saves, A has cleared to generation 1_000.
  storeB.save(stored, 0);
  expect(storeA.load()).toBeUndefined();
  expect(fs.readdirSync(directory)).toEqual(["cache.json.cleared"]);

  // Even if a pre-clear generation-0 cache file appears on disk, load() ignores it and clear() sweeps it up.
  fs.writeFileSync(file, JSON.stringify({ version: 2, clearedAt: 0, ...stored }));
  expect(storeA.load()).toBeUndefined();

  // A post-clear save from A at generation 1_000 loads cleanly and survives a stale save from B.
  storeA.save(stored, 1_000);
  storeB.save(stored, 0);
  expect(storeA.load()).toEqual(stored);
  expect(storeA.clear(2_000)).toBe(true);
  expect(fs.readdirSync(directory)).toEqual(["cache.json.cleared"]);
});
