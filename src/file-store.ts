// The translation cache on disk, for the adapter. It holds no decisions: the core says when to
// load, save and clear, and reads back when a window last ran Clear Translation Cache.

import * as fs from "node:fs";
import * as path from "node:path";
import type { Log, TranslationStore } from "./core/translation.ts";

/**
 * `file` holds the cache, replaced whole on each save so a crash mid-write leaves the last good
 * copy. Next to it, `<file>.cleared` holds only the time of the last clear.
 */
export function fileStore(file: string, log: Log): TranslationStore {
  const directory = path.dirname(file);
  const marker = `${file}.cleared`;
  /** Every window writes its own temporary file, so a failed or interrupted save can leave several. */
  const temporaries = (): string[] => {
    try {
      const prefix = `${path.basename(file)}.`;
      return fs
        .readdirSync(directory)
        .filter((name) => name.startsWith(prefix) && name.endsWith(".tmp"))
        .map((name) => path.join(directory, name));
    } catch {
      return [];
    }
  };

  return {
    load() {
      try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (data?.version !== 1) return undefined;
        log.info(`Loaded the translation cache from ${file}`);
        return { briefs: data.briefs, cache: data.cache };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          log.error(`Couldn't read the translation cache: ${(error as Error).message}`);
        }
        return undefined;
      }
    },
    save(stored) {
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(temporary, JSON.stringify({ version: 1, ...stored }));
        fs.renameSync(temporary, file);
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
      for (const leftover of [file, ...temporaries()]) {
        try {
          fs.rmSync(leftover, { force: true });
        } catch (error) {
          log.error(`Couldn't delete ${leftover}: ${(error as Error).message}`);
          cleared = false;
        }
      }
      if (clearedAt === undefined) return cleared;
      try {
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(marker, String(clearedAt));
      } catch (error) {
        log.error(`Couldn't record that the translation cache was cleared: ${(error as Error).message}`);
        return false;
      }
      return cleared;
    },
    clearedAt() {
      try {
        const time = Number(fs.readFileSync(marker, "utf8"));
        return Number.isFinite(time) ? time : 0;
      } catch {
        return 0;
      }
    },
  };
}
