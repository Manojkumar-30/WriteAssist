/**
 * Finds the editable field behind an event and describes it **without reading its
 * value**, then applies browser-only exclusions on top of the shared privacy rules.
 */
import { evaluateField } from "@writeassist/contracts";
import type { DenyReason, FieldDescriptor } from "@writeassist/contracts";

export type Editable = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

export type Exclusion = DenyReason | "sensitiveForm" | "codeEditor" | "unsupportedEditor";

const CODE_EDITORS =
  ".monaco-editor, .cm-editor, .CodeMirror, .ace_editor, .code-editor, [data-language][role=textbox]";

const SENSITIVE_IN_FORM = [
  "input[type=password]",
  "input[autocomplete~=current-password]",
  "input[autocomplete~=new-password]",
  "input[autocomplete~=one-time-code]",
  "input[autocomplete*=cc-]",
].join(",");

/** Editors that draw their own text, where reading the DOM would be wrong. */
const UNSUPPORTED_HOSTS = ["docs.google.com"];

/** Fields seen as passwords stay passwords, so a "show password" toggle is no leak. */
const seenAsPassword = new WeakSet<Element>();

const isTextControl = (e: Element): e is HTMLInputElement | HTMLTextAreaElement =>
  e.localName === "input" || e.localName === "textarea";

function contentEditableRoot(element: HTMLElement): HTMLElement | undefined {
  if (!element.isContentEditable && !/^(|true|plaintext-only)$/.test(attr(element))) {
    return undefined;
  }
  let root = element;
  while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
  return root;
}

const attr = (e: Element) => e.getAttribute("contenteditable") ?? "false";

/** The field an event concerns, or undefined for anything that is not editable. */
export function editableFrom(target: EventTarget | null | undefined): Editable | undefined {
  if (!(target instanceof Element)) return undefined;
  if (isTextControl(target)) {
    if (target.localName === "textarea") return target as HTMLTextAreaElement;
    const type = (target.getAttribute("type") ?? "text").toLowerCase();
    const nonText = [
      "button",
      "checkbox",
      "color",
      "file",
      "hidden",
      "image",
      "radio",
      "range",
      "reset",
      "submit",
    ];
    if (type === "password") seenAsPassword.add(target);
    return nonText.includes(type) ? undefined : (target as HTMLInputElement);
  }
  return target instanceof HTMLElement ? contentEditableRoot(target) : undefined;
}

function labelOf(element: Element): string | undefined {
  const parts: (string | null | undefined)[] = [
    element.getAttribute("aria-label"),
    element.getAttribute("title"),
  ];
  const root = element.getRootNode() as Document | ShadowRoot;
  for (const id of (element.getAttribute("aria-labelledby") ?? "").split(/\s+/)) {
    // A label that contains the field would include its value.
    const label = id ? root.getElementById(id) : null;
    if (label && !label.contains(element)) parts.push(label.textContent);
  }
  if (isTextControl(element)) {
    for (const label of element.labels ?? []) {
      for (const node of label.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) parts.push(node.textContent);
        else if (node instanceof Element && !node.contains(element)) parts.push(node.textContent);
      }
    }
  }
  const text = parts.filter(Boolean).join(" ").trim().slice(0, 200);
  return text || undefined;
}

export function describeField(element: Editable): FieldDescriptor {
  const optional = (name: string) => element.getAttribute(name) ?? undefined;
  const base: FieldDescriptor = {
    kind: "contenteditable",
    name: optional("name"),
    id: element.id || undefined,
    label: labelOf(element),
    placeholder: optional("placeholder") ?? optional("data-placeholder"),
    autocomplete: optional("autocomplete"),
    inputMode: optional("inputmode"),
    isPassword: false,
    isPrivateContext: globalThis.chrome?.extension?.inIncognitoContext ?? false,
    readOnly:
      element.getAttribute("aria-readonly") === "true" ||
      element.getAttribute("aria-disabled") === "true",
  };
  if (!isTextControl(element)) return base;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  const masked = !["", "none", undefined].includes(
    style?.getPropertyValue("-webkit-text-security"),
  );
  if (element.type === "password" || masked) seenAsPassword.add(element);
  return {
    ...base,
    kind: element.localName,
    inputType: element.localName === "input" ? (element.getAttribute("type") ?? "text") : undefined,
    maxLength: element.maxLength > 0 ? element.maxLength : undefined,
    readOnly: base.readOnly || element.readOnly || element.disabled,
    isPassword: seenAsPassword.has(element),
  };
}

export type Verdict = { allow: true } | { allow: false; reason: Exclusion };

export function judge(element: Editable, descriptor = describeField(element)): Verdict {
  const host = element.ownerDocument.location?.hostname ?? "";
  if (UNSUPPORTED_HOSTS.includes(host)) return { allow: false, reason: "unsupportedEditor" };
  if (element.closest(CODE_EDITORS)) return { allow: false, reason: "codeEditor" };
  const decision = evaluateField(descriptor);
  if (!decision.allow) return decision;
  if (element.closest("form")?.querySelector(SENSITIVE_IN_FORM)) {
    return { allow: false, reason: "sensitiveForm" };
  }
  return { allow: true };
}

export const EXCLUSION_TEXT: Record<Exclusion, string> = {
  password: "Password fields are never checked.",
  unknownSafety: "This field could not be confirmed as safe.",
  unsupportedField: "This kind of field is not checked.",
  readOnly: "This field cannot be edited.",
  sensitiveHint: "This looks like a sensitive field, so it is not checked.",
  privateContext: "Private windows are not checked.",
  sensitiveForm: "This form asks for sensitive details, so none of it is checked.",
  codeEditor: "Code editors are not checked.",
  unsupportedEditor: "This editor is not supported yet.",
};
