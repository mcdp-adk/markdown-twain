# Changelog

## 0.4.0

- `markdownTwain.persistentCache` keeps the Translation cache on disk across reloads (off by default; turning it on saves the current session's cache and turning it off deletes the file). **markdown-twain: Clear Translation Cache** clears cached translations and Document briefs across windows.
- Blocks without letters—and, for Chinese, Japanese, or Korean Target languages, Blocks already written in that script—now skip translation requests locally. A document with no Blocks needing translation sends no requests at all, not even for a Document brief.

Thanks to [@he-sirui](https://github.com/he-sirui) for contributing both features in this release!

## 0.3.0

- Set `markdownTwain.maxConcurrentRequests` to control how many translation requests a window sends at once. The default is still 4.
- Translation now retries HTTP 429 and 503 responses up to five times. The default waits add up to 30 seconds unless the provider specifies a different delay with `Retry-After`.
- Previews restored after **Reload Window** can now translate files that aren't open in an editor.

Thanks to [@he-sirui](https://github.com/he-sirui) for contributing all three improvements in this release!

## 0.2.1

- **markdown-twain: Set Translation Color** sets the translation color without editing JSON. An empty value restores the default colors.

## 0.2.0

- `markdownTwain.defaultDisplayMode` sets the Display mode new windows start in. It defaults to Original Only.
- The translation color can be changed through the `markdownTwain.translationForeground` theme color. The default colors are unchanged.
- Light high-contrast themes now get the same translation style as dark high-contrast themes.

## 0.1.2

- Corrected the license to GPL-3.0-only, the license of the Read Frog prompt text markdown-twain adapts.

## 0.1.1

- Refactored LLM connection setup and translation execution without intentional changes to user-facing behavior.

## 0.1.0

The first Marketplace release.

- Translates VS Code's built-in Markdown preview with an LLM, one Block at a time: headings, paragraphs (including those in list items and blockquotes), and table cells.
- Three Display modes, picked from the globe button in the preview title bar or from the Command Palette: **Original Only**, **Bilingual**, and **Translation Only**.
- Target language follows VS Code's display language by default, or can be set to any language from the offered list.
- A Document brief keeps key terms consistent across a document's Blocks.
- Translations are cached per Block, LLM connection, and Target language.
- **Set Up LLM Connection** walks through a provider, a key source, and a model, then tests the connection. Provider presets cover OpenAI, OpenRouter, DeepSeek, and Ollama Cloud; a Custom provider covers any OpenAI-compatible endpoint, such as a local Ollama or LM Studio server.
- API keys are saved in VS Code's SecretStorage or read from an environment variable, and are never stored in `settings.json`.
- Reasoning effort can be left to the model or set from `none` to `max`.
- **Test Connection** and **Show Log** help diagnose connection and translation failures.
