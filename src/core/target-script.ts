// Whether a Block needs a request at all, decided from the scripts it is written in.
//
// A Block with no letters, such as a number, never needs translating. A Block already written
// in the Target language doesn't either, but scripts only give the language away for Chinese,
// Japanese and Korean, so for every other Target language the model still decides. Simplified
// and Traditional Chinese share most characters: a Block counts as Simplified when it has no
// character found only in Big5, and as Traditional when it has none found only in GB2312.

/** Four Latin words apart only by spaces read as a phrase to translate, not a name or a term. */
const LATIN_PHRASE = /\p{Script=Latin}+(?:\s+\p{Script=Latin}+){3}/u;

const isHan = (char: string) => /\p{Script=Han}/u.test(char);
const isKana = (char: string) => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(char);
const isHangul = (char: string) => /\p{Script=Hangul}/u.test(char);
const isLatin = (char: string) => /\p{Script=Latin}/u.test(char);
/** Letters no one script owns, such as the length mark in /vjuː/ or the Japanese ー. */
const isShared = (char: string) => /[\p{Script=Common}\p{Script=Inherited}]/u.test(char);

/** A Block's text without inline code, link targets, HTML and URLs, which are never translated. */
function plainText(markdown: string): string {
  return markdown
    .replace(/`[^`]*`/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/<[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
}

/** The Han characters `encoding` decodes the two-byte codes with these lead and trail bytes to. */
function hanIn(encoding: string, leads: [number, number], trails: [number, number][]): Set<string> {
  const bytes: number[] = [];
  for (let lead = leads[0]; lead <= leads[1]; lead++) {
    for (const [first, last] of trails) {
      for (let trail = first; trail <= last; trail++) bytes.push(lead, trail);
    }
  }
  return new Set(new TextDecoder(encoding).decode(new Uint8Array(bytes)).match(/\p{Script=Han}/gu));
}

let chineseForms: { simplifiedOnly: Set<string>; traditionalOnly: Set<string> } | "unavailable" | undefined;

/** Built on first use, in a few milliseconds; undefined where the runtime can't decode GB2312 or Big5. */
function loadChineseForms() {
  if (chineseForms === undefined) {
    try {
      const gb2312 = hanIn("gbk", [0xa1, 0xf7], [[0xa1, 0xfe]]);
      const big5 = hanIn(
        "big5",
        [0xa1, 0xf9],
        [
          [0x40, 0x7e],
          [0xa1, 0xfe],
        ],
      );
      chineseForms = {
        simplifiedOnly: new Set([...gb2312].filter((char) => !big5.has(char))),
        traditionalOnly: new Set([...big5].filter((char) => !gb2312.has(char))),
      };
    } catch {
      chineseForms = "unavailable";
    }
  }
  return chineseForms === "unavailable" ? undefined : chineseForms;
}

/** Whether non-Latin `letters` are all in the Target language's script. */
function inTargetScript(letters: string[], targetTag: string): boolean {
  switch (targetTag) {
    case "zh-Hans":
    case "zh-Hant": {
      const forms = loadChineseForms();
      const otherForm = targetTag === "zh-Hans" ? forms?.traditionalOnly : forms?.simplifiedOnly;
      return otherForm !== undefined && letters.every((char) => isHan(char) && !otherForm.has(char));
    }
    case "ja":
      return letters.some(isKana) && letters.every((char) => isKana(char) || isHan(char));
    case "ko":
      return letters.some(isHangul) && letters.every((char) => isHangul(char) || isHan(char));
    default:
      return false;
  }
}

/**
 * Whether a Block has to be sent to be translated into `targetTag`. It doesn't when it has no
 * letters, or when its letters are in the Target language's script apart from Latin names and
 * terms, with no Latin phrase among them.
 */
export function needsRequest(rawBlockMarkdown: string, targetTag: string): boolean {
  const text = plainText(rawBlockMarkdown);
  const letters = (text.match(/\p{L}/gu) ?? []).filter((char) => !isShared(char));
  if (letters.length === 0) return false;
  if (LATIN_PHRASE.test(text)) return true;
  const nonLatin = letters.filter((char) => !isLatin(char));
  return nonLatin.length === 0 || !inTargetScript(nonLatin, targetTag);
}
