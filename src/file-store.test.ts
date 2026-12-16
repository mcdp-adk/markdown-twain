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
  briefs: [],
  cache: [['{"context":1}', [["Hello.", { kind: "translation", text: "你好。" }]]]],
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
