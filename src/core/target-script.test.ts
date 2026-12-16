import { afterEach, expect, it, vi } from "vitest";
import { needsRequest } from "./target-script.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  // No letters, in any Target language.
  ["42", "zh-Hans", false],
  ["2026-12-16 · 1.5×", "fr", false],
  ["https://example.com/docs", "en", false],
  // Chinese with names and terms in Latin, but no Latin phrase.
  ["请检查文件设置。", "zh-Hans", false],
  ["使用 VS Code 打开设置。", "zh-Hans", false],
  ["运行 npm run build 构建项目", "zh-Hans", false],
  ["操作提示：Do not delete this file.", "zh-Hans", true],
  ["Permission denied", "zh-Hans", true],
  ["Vue (发音为 /vjuː/，类似 view) 是一款用于构建用户界面的 JavaScript 框架。", "zh-Hans", false],
  ["选择你的学习路径 {#pick-your-learning-path}", "zh-Hans", false],
  ["提示：Don't delete this file", "zh-Hans", true],
  ["提示：Please don't delete it.", "zh-Hans", true],
  ["提示：Yes, please delete it.", "zh-Hans", true],
  ["1 < please translate this sentence > 0", "zh-Hans", true],
  // Simplified and Traditional Chinese.
  ["儲存設定", "zh-Hans", true],
  ["儲存設定", "zh-Hant", false],
  ["请检查文件设置。", "zh-Hant", true],
  ["文件", "zh-Hant", false],
  ["請檢查文件設定", "yue", true],
  // Japanese, Korean, and other scripts.
  ["設定を保存します", "ja", false],
  ["設定を保存します", "zh-Hans", true],
  ["设置", "ja", true],
  ["설정을 저장합니다", "ko", false],
  ["설정을 저장합니다", "zh-Hans", true],
  ["Привет, 世界", "zh-Hans", true],
  ["Bonjour", "fr", true],
])("%j into %s needs a request: %s", (block, target, expected) => {
  expect(needsRequest(block, target)).toBe(expected);
});

it("sends Chinese Blocks when the runtime can't decode GB2312 or Big5", async () => {
  vi.stubGlobal(
    "TextDecoder",
    class {
      constructor() {
        throw new RangeError("The encoding is not supported.");
      }
    },
  );
  const fresh = await import("./target-script.ts");
  expect(fresh.needsRequest("请检查文件设置。", "zh-Hans")).toBe(true);
  expect(fresh.needsRequest("設定を保存します", "ja")).toBe(false);
  expect(fresh.needsRequest("42", "zh-Hans")).toBe(false);
});
