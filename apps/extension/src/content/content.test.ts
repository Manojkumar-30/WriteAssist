// @vitest-environment happy-dom
import type { Suggestion } from "@writeassist/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { domainMatches, originPattern } from "../background/sites";
import { summarise } from "../popup/model";
import { shiftCaret } from "./adapters";
import { describeField, editableFrom, judge } from "./describe";
import { dismissKey, groupOf, planAcceptAll, usable } from "./logic";
import { mapText, toDom, toOffset } from "./textmap";

function page(html: string) {
  document.body.innerHTML = html;
  return document.body.querySelector<HTMLElement>("[data-t]")!;
}

const suggestion = (
  start: number,
  original: string,
  replacement: string,
  rule = "R",
): Suggestion => ({
  id: `${start}-${original}`,
  category: "grammar",
  range: { start, end: start + original.length },
  original,
  replacement,
  alternatives: [replacement],
  explanation: "why",

  engine: { provider: "languagetool", ruleId: rule },
});

describe("field privacy", () => {
  beforeEach(() => (document.body.innerHTML = ""));

  it.each([
    ['<input data-t type="password">', "password"],
    ['<input data-t type="text" autocomplete="one-time-code">', "sensitiveHint"],
    ['<input data-t type="text" autocomplete="cc-number">', "sensitiveHint"],
    ['<input data-t type="text" name="cvv">', "sensitiveHint"],
    ['<label for="x">Card number</label><input data-t id="x">', "sensitiveHint"],
    ['<input data-t type="email">', "unsupportedField"],
    ["<textarea data-t readonly></textarea>", "readOnly"],
    ["<textarea data-t disabled></textarea>", "readOnly"],
    ['<div class="cm-editor"><div data-t contenteditable="true">x</div></div>', "codeEditor"],
    ['<form><textarea data-t></textarea><input type="password"></form>', "sensitiveForm"],
  ])("excludes %s", (html, reason) => {
    expect(judge(page(html))).toEqual({ allow: false, reason });
  });

  it("allows ordinary writing fields", () => {
    for (const html of [
      "<textarea data-t></textarea>",
      '<input data-t type="text" aria-label="Subject">',
      '<div data-t contenteditable="true" role="textbox" aria-label="Message"></div>',
    ]) {
      expect(judge(page(html))).toEqual({ allow: true });
    }
  });

  it("keeps treating a revealed password as a password", () => {
    const input = page('<input data-t type="password">') as HTMLInputElement;
    editableFrom(input);
    input.type = "text";
    expect(judge(input)).toEqual({ allow: false, reason: "password" });
  });

  it("never puts the field value into the description", () => {
    const area = page("<label data-l>Note<textarea data-t>top secret words</textarea></label>");
    expect(JSON.stringify(describeField(area))).not.toContain("secret");
  });

  it("ignores things that are not text fields", () => {
    expect(editableFrom(page('<input data-t type="checkbox">'))).toBeUndefined();
    expect(editableFrom(page("<p data-t>text</p>"))).toBeUndefined();
    expect(editableFrom(page('<div data-t role="textbox">no editing host</div>'))).toBeUndefined();
  });
});

describe("text map", () => {
  it("separates blocks and keeps offsets in UTF-16", () => {
    const root = page('<div data-t contenteditable="true"><p>Hi 👋 there</p><p>Next</p></div>');
    const map = mapText(root);
    expect(map.text).toBe("Hi 👋 there\n\nNext");
    const found = toDom(map, { start: 6, end: 11 })!;
    expect(found.startNode.data.slice(found.startOffset, found.endOffset)).toBe("there");
    expect(found.editable).toBe(true);
    expect(toOffset(map, found.startNode, found.startOffset)).toBe(6);
  });

  it("refuses to edit across formatting or inside locked islands", () => {
    const root = page(
      '<div data-t contenteditable="true">one <b>two</b> <span contenteditable="false">@sam</span></div>',
    );
    const map = mapText(root);
    expect(map.text).toBe("one two @sam");
    expect(toDom(map, { start: 2, end: 6 })!.editable).toBe(false);
    expect(toDom(map, { start: 8, end: 12 })!.editable).toBe(false);
    expect(toDom(map, { start: 4, end: 7 })!.editable).toBe(true);
  });

  it("treats line breaks as newlines and reads without changing the DOM", () => {
    const root = page('<div data-t contenteditable="true">a<br>b&nbsp;c<br></div>');
    const before = root.innerHTML;
    expect(mapText(root).text).toBe("a\nb c");
    expect(root.innerHTML).toBe(before);
  });
});

describe("suggestions", () => {
  const text = "He go too the shop";

  it("drops stale, overlapping and dismissed suggestions", () => {
    const good = suggestion(3, "go", "goes");
    const stale = suggestion(3, "ran", "runs");
    const overlap = suggestion(4, "o t", "x");
    const dismissed = suggestion(7, "too", "to", "TOO");
    expect(
      usable(text, [overlap, good, stale, dismissed], new Set([dismissKey(dismissed)])),
    ).toEqual([good]);
  });

  it("applies all fixes only when each is valid and none overlap", () => {
    const fixes = [suggestion(3, "go", "goes"), suggestion(6, "too", "to")];
    expect(planAcceptAll(text, fixes)?.result).toBe("He goes to the shop");
    expect(planAcceptAll(text, [...fixes, suggestion(3, "go t", "x")])).toBeUndefined();
    expect(planAcceptAll("changed", fixes)).toBeUndefined();
  });

  it("keeps the caret in place around a replacement", () => {
    const range = { start: 3, end: 5 };
    expect(shiftCaret(1, range, 4)).toBe(1);
    expect(shiftCaret(10, range, 4)).toBe(12);
    expect(shiftCaret(4, range, 4)).toBe(7);
  });

  it("groups only categories that exist", () => {
    expect(groupOf("spelling")).toBe("correctness");
    expect(groupOf("conciseness")).toBe("clarity");
  });
});

describe("sites and popup", () => {
  it("matches blocked domains including subdomains only", () => {
    expect(domainMatches("mail.example.com", "example.com")).toBe(true);
    expect(domainMatches("badexample.com", "example.com")).toBe(false);
    expect(originPattern("chrome://settings")).toBeUndefined();
    expect(originPattern("https://example.com:8443/a?b")).toBe("https://example.com/*");
  });

  it("explains how to recover from each failure", () => {
    const missing = summarise({ ok: false, code: "hostMissing", message: "x" });
    expect(missing.help).toContain("registration script");
    expect(missing.canLaunch).toBe(false);
    expect(summarise({ ok: false, code: "desktopUnavailable", message: "x" }).canLaunch).toBe(true);
  });
});
