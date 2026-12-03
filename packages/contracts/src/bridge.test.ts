import { describe, expect, it } from "vitest";
import cases from "../../../fixtures/bridge-messages.json";
import { requestSchema, responseSchema } from "./bridge";

describe("bridge protocol shared with Rust", () => {
  it.each(cases)("$name", (c) => {
    const schema = c.direction === "request" ? requestSchema : responseSchema;
    expect(schema.safeParse(c.message).success).toBe(c.valid);
  });
});
