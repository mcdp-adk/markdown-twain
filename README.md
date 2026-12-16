# markdown-twain

markdown-twain translates VS Code's built-in Markdown preview with an LLM. It works in desktop VS Code 1.96 or later with a provider that supports the OpenAI-compatible Chat Completions API. You choose the provider, model, and Target language. Opening a preview in **Original Only** sends no document text to the provider; translation starts when you select a translated Display mode or [make one the default](#start-new-windows-in-a-translated-display-mode).

## Install

Search for **markdown-twain** in VS Code's Extensions view and select **Install**, or run:

```sh
code --install-extension mcdp-adk.markdown-twain
```

The extension is for desktop VS Code. To build a VSIX yourself, see [Build a VSIX from source](docs/releasing.md#build-a-vsix-from-source).

## Translate a document

1. Run **markdown-twain: Set Up LLM Connection** from the Command Palette. Choose a provider, a key source, and a model. Setup ends with a Test Connection result. [Connection options](#llm-connection) are below.
2. In VS Code **User** Settings, choose `markdownTwain.targetLanguage` if you want a language other than your VS Code display language. The default, `auto`, follows that display language. If it is unsupported, choose a language from the setting's list instead. Simplified and Traditional Chinese are separate choices. There is no source-language setting.
3. Open a Markdown file and run **Markdown: Open Preview** from the Command Palette. In the preview title bar, select the globe button and choose **Bilingual** or **Translation Only**. You can also run **markdown-twain: Pick Display Mode** from the Command Palette.

The status bar shows **Preparing…** and then a count of processed Blocks while translation runs. The preview keeps showing the source until the run finishes, then refreshes with the translations. Selecting **Original Only** restores the untranslated preview and stops translation work. The Display mode applies to previews in the current VS Code window and starts as Original Only in each new window, unless you [change the default](#start-new-windows-in-a-translated-display-mode).

| Display mode | What you see |
| --- | --- |
| **Original Only** | The built-in preview without translations. |
| **Bilingual** | Each translated Block below its source Block. |
| **Translation Only** | Translated Blocks in place of their source Blocks. |

### What gets translated

A **Block** is a heading, paragraph, or table cell; this includes prose in list items and blockquotes. The extension translates these Blocks and reuses a translation while the Block, LLM connection, and Target language stay the same. Blocks already in the Target language can remain in their source form without a duplicate translation.

Some Blocks skip translation requests locally: Blocks without letters (such as numbers), and—for Simplified Chinese, Traditional Chinese, Japanese, or Korean Target languages—Blocks whose visible prose is already in that Target language's script aside from short Latin names or terms. Mixed prose containing foreign phrases is still sent to the model. For any other Target language, and for Cantonese, the model decides. A document with no Blocks needing translation sends no requests at all, not even for a Document brief.

Code blocks, math blocks, front matter, raw HTML blocks, and paragraphs containing only an image are left unchanged in the preview. Paragraphs containing only inline code, inline math, or inline HTML are also skipped. In prose that contains Markdown formatting, the model is instructed to preserve links, URLs, and inline code.

**What is sent to the provider:** Before translating a document's Blocks, the extension sends up to the first 12,000 characters of the document's raw text to create a Document brief for consistent terminology. In a mixed document, this can include code, math, HTML, images, and locally skipped Blocks that are not sent for Block translation. It then sends the Blocks that need translation. A mixed prose paragraph is sent as inline Markdown. Preserving inline content is best effort: the model is instructed to keep Markdown syntax, URLs, and inline code unchanged, but its response is not structurally validated. Inline math, inline HTML, and image alt text may also change. The [v1 spec](https://github.com/mcdp-adk/markdown-twain/issues/19) describes this boundary.

## Customize

### Start new windows in a translated Display mode

Set `markdownTwain.defaultDisplayMode` in VS Code **User** Settings to `bilingual` or `translationOnly`. Each new window then starts in that Display mode and sends document text to the provider without a pick. If the LLM connection isn't ready, the window stays in Original Only and a notification offers the fix. A window reads the setting once, when markdown-twain starts in it.

### Keep translations across reloads

The **Translation cache** lives in memory by default, so after **Developer: Reload Window** or a restart, open documents are translated again. Turn on `markdownTwain.persistentCache` in VS Code **User** Settings to keep it on disk, in the extension's global storage. Turning the setting on saves the current session's cached translations to disk right away, and turning it off deletes the cache file. A reloaded document then shows its translations without new requests, and an edited one sends only its changed Blocks. The file holds the source text and translations of up to 50,000 Blocks and their Document briefs. Running **markdown-twain: Clear Translation Cache** forgets cached translations and Document briefs across every window, in memory and on disk (refreshing open previews to translate anew in **Bilingual** or **Translation Only**, and staying silent in **Original Only**). A clear leaves only a small timestamp file so other windows drop pre-clear entries on their next render or save.

A Document brief from an earlier session is reused while the document's content is mostly unchanged—including when an earlier run stopped halfway through. When more than half of the document's Blocks have changed since the brief was written, a fresh brief is generated and the Blocks needing translation are translated under it.

### Change the translation color

Run **markdown-twain: Set Translation Color** from the Command Palette and enter a hex color such as `#d97706`. Leave it empty to go back to the default colors. Open previews change color right away.

The command sets the `markdownTwain.translationForeground` theme color for every theme. To set it for one theme only, edit `workbench.colorCustomizations` in **Preferences: Open User Settings (JSON)**:

```jsonc
"workbench.colorCustomizations": {
  "[Dark Modern]": { "markdownTwain.translationForeground": "#fbbf24" }
}
```

## LLM connection

**Set Up LLM Connection** offers four Provider presets. Each preset supplies its base URL and has a corresponding API-key environment variable:

| Provider preset | Environment variable |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` |
| OpenRouter | `OPENROUTER_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| Ollama Cloud | `OLLAMA_API_KEY` |

Choose **Custom** for another OpenAI-compatible endpoint, such as a local Ollama or LM Studio server. Enter the API base URL, for example `http://localhost:11434/v1`. The extension appends `/chat/completions` and does not add `/v1` for you. A Custom provider may have no key; Provider presets require one.

The key step can save a key in VS Code's SecretStorage or use an environment variable. For a Custom provider, enter the variable's name or choose **No key**. Set an environment variable before launching VS Code so the extension host can read it; setting it only in VS Code's integrated terminal is insufficient. A saved key takes precedence over an environment variable. Selecting an environment-variable option during setup removes the saved key for that provider. For a preset, clearing a saved key falls back to its environment variable if set; for Custom, use **Set API Key** to configure an environment variable again. Keys are never stored in `settings.json`.

Choose a model from the provider's `/models` list or enter its ID manually. Manual entry remains available if a Custom server has no model-list endpoint. The `default` Reasoning effort sends no effort field. On a fresh install, setup does not ask for an effort; run **markdown-twain: Set Reasoning Effort** after setup to choose another value. **Select Model**, **Set API Key**, **Clear API Key**, and **Test Connection** are also available from the Command Palette. Connection settings live in User Settings, not workspace settings.

`markdownTwain.maxConcurrentRequests` sets how many translation requests a window sends at once. The default is 4. Raising the limit may speed up translation of long documents if your provider can handle more requests at once. Changing it restarts translation.

## Troubleshooting

Run **markdown-twain: Test Connection** first. It reports the provider, model, and connection timing on success; on failure, read the error notification and use a suggested fix command if one is offered. Setup tests the connection automatically. For a failed translation run, **markdown-twain: Show Log** records the provider's message. If setup succeeds but no translation appears, confirm that the preview is in Bilingual or Translation Only and that the Target language is the one you intended.

| Symptom | Check |
| --- | --- |
| No key for a Provider preset | Run **Set API Key**, or make its environment variable available when VS Code starts. A saved key takes precedence over the variable. |
| Unknown model or HTTP 404 | Run **Select Model**. For a Custom provider, also check the base URL; some servers need `/v1` in it. |
| HTTP 400 with a non-default Reasoning effort | Run **Set Reasoning Effort** and try `default`. |
| HTTP 429 | Lower `markdownTwain.maxConcurrentRequests`, or wait for the provider's rate limit to reset. |
| Custom provider lists no models | Enter a model ID manually; model listing is not required for manual entry. |
| Custom provider fails Test Connection | The test requires streaming Chat Completions. Translation requests are non-streaming, so a server without streaming may fail the test even if it can translate. |
| Network error or HTTP 407 | Check VS Code's `http.proxy` setting and the proxy limitations below. |

The extension relies on VS Code's proxy handling. These proxy setups cannot be used directly:

- NTLM or Digest proxies;
- SOCKS4;
- SOCKS5 with authentication;
- `http.fetchAdditionalSupport: false`;
- `http.proxySupport: off`.

For an NTLM or Digest proxy, use a local HTTP relay such as Cntlm or Px. For an unsupported SOCKS proxy, use a compatible HTTP relay or proxy. Set VS Code's `http.proxy` to the local HTTP URL where that relay listens, and remove either disabling setting listed above before retrying. The extension has no separate proxy setting.

## Credits

[Read Frog](https://github.com/mengxi-ream/read-frog) inspired markdown-twain and supplied prompt text adapted for Markdown translation.

## License

Copyright (C) 2026 mcdp-adk. Licensed under GPL-3.0-only; includes prompt text adapted from Read Frog. See [LICENSE](LICENSE).
