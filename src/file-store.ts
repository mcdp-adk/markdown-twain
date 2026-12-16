// The translation cache on disk, for the adapter. It holds no decisions: the core says when to
// load, save and clear, and reads back when a window last ran Clear Translation Cache.

import * as fs from "node:fs";
import * as path from "node:path";
import type { TranslationContext } from "./core/request.ts";
import type {
  CacheEntry,
  Log,
  StoredBrief,
  StoredTranslations,
  TranslationStore,
} from "./core/translation.ts";

const CACHE_VERSION = 2;

/**
 * `file` holds the cache, replaced whole on each save so a crash mid-write leaves the last good
 * copy. Next to it, `<file>.cleared` holds only the time of the last clear.
 */
export function fileStore(file: string, log: Log): TranslationStore {
  const directory = path.dirname(file);
  const baseName = path.basename(file);
  const marker = `${file}.cleared`;
  /** Each clear generation uses its own path, so a stale save can never delete a newer generation's file. */
  const generationFile = (generation: number): string => (generation === 0 ? file : `${file}.${generation}`);
  /** Every window writes its own temporary file, and each clear generation has its own cache file. */
  const leftovers = (): { files: string[]; ok: boolean } => {
    try {
      const prefix = `${baseName}.`;
      const files = fs
        .readdirSync(directory)
        .filter(
          (name) =>
            name.startsWith(prefix) && (name.endsWith(".tmp") || /^\d+$/.test(name.slice(prefix.length))),
        )
        .map((name) => path.join(directory, name));
      return { files, ok: true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { files: [], ok: true };
      log.error(`Couldn't inspect ${directory} for temporary cache files: ${(error as Error).message}`);
      return { files: [], ok: false };
    }
  };

  const readClearedAt = (): number => {
    try {
      const time = Number(fs.readFileSync(marker, "utf8"));
      return Number.isFinite(time) ? time : 0;
    } catch {
      return 0;
    }
  };
  const isStale = (expectedClearedAt?: number) =>
    expectedClearedAt !== undefined && readClearedAt() > expectedClearedAt;

  return {
    load() {
      const currentClearedAt = readClearedAt();
      const target = generationFile(currentClearedAt);
      try {
        const data: unknown = JSON.parse(fs.readFileSync(target, "utf8"));
        if (!isRecord(data) || data.version !== CACHE_VERSION) {
          log.error("Couldn't read the translation cache: unsupported cache version or format");
          return undefined;
        }
        if (typeof data.clearedAt !== "number" || !Number.isFinite(data.clearedAt) || data.clearedAt < 0) {
          log.error("Couldn't read the translation cache: invalid cache format");
          return undefined;
        }
        if (data.clearedAt < currentClearedAt) return undefined;
        const parsed = parseStoredTranslations(data);
        if (!parsed) {
          log.error("Couldn't read the translation cache: invalid cache format");
          return undefined;
        }
        log.info(`Loaded the translation cache from ${target}`);
        return parsed;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          log.error(`Couldn't read the translation cache: ${(error as Error).message}`);
        }
        return undefined;
      }
    },
    save(stored, expectedClearedAt) {
      if (isStale(expectedClearedAt)) return;
      const generation = expectedClearedAt ?? readClearedAt();
      const target = generationFile(generation);
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        const payload = JSON.stringify({
          version: CACHE_VERSION,
          clearedAt: generation,
          ...stored,
        });
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(temporary, payload);
        if (isStale(expectedClearedAt)) {
          fs.rmSync(temporary, { force: true });
          return;
        }
        fs.renameSync(temporary, target);
        // `target` is scoped to `generation`, so cleaning up a stale write cannot touch a newer generation's file.
        if (isStale(expectedClearedAt)) fs.rmSync(target, { force: true });
      } catch (error) {
        log.error(`Couldn't save the translation cache: ${(error as Error).message}`);
        try {
          fs.rmSync(temporary, { force: true });
        } catch {
          // It holds source text. The next clear tries again, and reports it if it still can't.
        }
      }
    },
    clear(clearedAt) {
      let cleared = true;
      // Record the clear time first so any concurrent save sees it before or right after renaming.
      if (clearedAt !== undefined) {
        try {
          fs.mkdirSync(directory, { recursive: true });
          fs.writeFileSync(marker, String(clearedAt));
        } catch (error) {
          log.error(`Couldn't record that the translation cache was cleared: ${(error as Error).message}`);
          cleared = false;
        }
      }
      const listed = leftovers();
      if (!listed.ok) cleared = false;
      for (const leftover of [file, ...listed.files]) {
        try {
          fs.rmSync(leftover, { force: true });
        } catch (error) {
          log.error(`Couldn't delete ${leftover}: ${(error as Error).message}`);
          cleared = false;
        }
      }
      return cleared;
    },
    clearedAt: readClearedAt,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTranslationContext(value: unknown): value is TranslationContext {
  return (
    isRecord(value) &&
    typeof value.key === "string" &&
    typeof value.url === "string" &&
    typeof value.model === "string" &&
    typeof value.targetLanguage === "string" &&
    typeof value.targetTag === "string" &&
    typeof value.system === "string" &&
    typeof value.userPrefix === "string"
  );
}

function isStoredBrief(value: unknown): value is StoredBrief {
  return (
    isRecord(value) &&
    isTranslationContext(value.context) &&
    Array.isArray(value.blocks) &&
    value.blocks.every((block) => typeof block === "string")
  );
}

function isCacheEntry(value: unknown): value is CacheEntry {
  if (!isRecord(value)) return false;
  if (value.kind === "noTranslationNeeded") return true;
  return value.kind === "translation" && typeof value.text === "string";
}

function parseStoredTranslations(data: Record<string, unknown>): StoredTranslations | undefined {
  if (!Array.isArray(data.briefs) || !Array.isArray(data.cache)) return undefined;
  const briefs: [string, StoredBrief][] = [];
  for (const item of data.briefs) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== "string" || !isStoredBrief(item[1])) {
      return undefined;
    }
    briefs.push([item[0], item[1]]);
  }
  const cache: [number, string, CacheEntry][] = [];
  for (const item of data.cache) {
    if (
      !Array.isArray(item) ||
      item.length !== 3 ||
      typeof item[0] !== "number" ||
      !Number.isInteger(item[0]) ||
      item[0] < 0 ||
      item[0] >= briefs.length ||
      typeof item[1] !== "string" ||
      !isCacheEntry(item[2])
    ) {
      return undefined;
    }
    cache.push([item[0], item[1], item[2]]);
  }
  return { briefs, cache };
}
