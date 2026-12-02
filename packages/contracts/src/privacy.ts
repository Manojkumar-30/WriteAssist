/**
 * Browser mirror of `crates/wa-privacy`: content scripts must decide before reading
 * a value. Both implementations run `fixtures/privacy-fields.json`.
 */
export interface FieldDescriptor {
  kind: string;
  inputType?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  label?: string;
  placeholder?: string;
  inputMode?: string;
  maxLength?: number;
  readOnly?: boolean;
  /** Leave undefined when it cannot be determined; the field is then skipped. */
  isPassword?: boolean;
  isPrivateContext?: boolean;
}

export type DenyReason =
  | "password"
  | "unknownSafety"
  | "unsupportedField"
  | "readOnly"
  | "sensitiveHint"
  | "privateContext";

export type Decision = { allow: true } | { allow: false; reason: DenyReason };

const SENSITIVE_AUTOCOMPLETE = new Set(["current-password", "new-password", "one-time-code"]);

const SENSITIVE_TOKENS = new Set(
  (
    "password passwd pwd passcode passphrase otp totp mfa pin cvv cvc ssn iban secret token " +
    "credential credentials aadhaar passport"
  ).split(" "),
);

const SENSITIVE_PHRASES = [
  "one time",
  "verification code",
  "security code",
  "auth code",
  "card number",
  "credit card",
  "debit card",
  "account number",
  "routing number",
  "api key",
  "apikey",
  "private key",
  "social security",
  "recovery phrase",
  "seed phrase",
];

function looksSensitive(hint: string): boolean {
  const words = hint
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const joined = ` ${words.join(" ")} `;
  return (
    words.some((w) => SENSITIVE_TOKENS.has(w)) ||
    SENSITIVE_PHRASES.some((p) => joined.includes(` ${p} `))
  );
}

const deny = (reason: DenyReason): Decision => ({ allow: false, reason });

export function evaluateField(
  field: FieldDescriptor,
  options: { allowPrivateContext?: boolean } = {},
): Decision {
  const inputType = (field.inputType ?? "").toLowerCase();
  if (field.isPassword === true || inputType === "password") return deny("password");
  if (field.isPassword === undefined) return deny("unknownSafety");
  if (field.isPrivateContext && !options.allowPrivateContext) return deny("privateContext");
  const supported =
    ["textarea", "contenteditable", "document"].includes(field.kind) ||
    (field.kind === "input" && ["", "text", "search"].includes(inputType));
  if (!supported) return deny("unsupportedField");
  if (field.readOnly) return deny("readOnly");
  const autocomplete = (field.autocomplete ?? "").toLowerCase().split(/\s+/);
  if (autocomplete.some((t) => t.startsWith("cc-") || SENSITIVE_AUTOCOMPLETE.has(t))) {
    return deny("sensitiveHint");
  }
  if (field.kind === "input") {
    const numeric = ["numeric", "decimal", "tel"].includes(field.inputMode ?? "");
    const short = field.maxLength !== undefined && field.maxLength > 0 && field.maxLength <= 8;
    if (numeric || short) return deny("sensitiveHint");
  }
  const hints = [field.name, field.id, field.label, field.placeholder];
  if (hints.some((h) => h && looksSensitive(h))) return deny("sensitiveHint");
  return { allow: true };
}
