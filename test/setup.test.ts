import { describe, expect, it } from "vitest";
import { MODEL_KEY_ENV } from "../src/config/model.js";

describe("test setup", () => {
  it("leaves no key for the paid model at the start", () => {
    expect(process.env[MODEL_KEY_ENV]).toBeUndefined();
  });
});
