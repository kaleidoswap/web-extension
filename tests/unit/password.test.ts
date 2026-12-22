import { describe, expect, it } from "vitest";
import { validatePassword } from "@/lib/wallet/password";

describe("validatePassword", () => {
  it.each(["Password1", "password1!", "Qwerty123", "Welcome1"])(
    "rejects the commonly guessed password %s",
    (password) => {
      const result = validatePassword(password);

      expect(result.isValid).toBe(false);
      expect(result.errors).toContain("Password must not be commonly used or easy to guess");
      expect(result.strength).toBe("weak");
    },
  );

  it("requires an uppercase character in the shared policy", () => {
    expect(validatePassword("uncommonword7!")).toMatchObject({
      isValid: false,
      errors: expect.arrayContaining(["Password must contain an uppercase letter"]),
    });
  });

  it("accepts a non-common password that meets the shared policy", () => {
    expect(validatePassword("Violet-River-74!")).toMatchObject({
      isValid: true,
      errors: [],
      strength: "strong",
    });
  });
});
