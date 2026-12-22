/**
 * Password validation utilities.
 *
 * Pure input-validation only — no cryptography.
 * For hashing and verification use wallet-crypto.ts (Argon2id + AES-GCM).
 */

const COMMON_PASSWORD_ROOTS = [
  "password",
  "qwerty",
  "welcome",
  "letmein",
  "admin",
  "iloveyou",
  "abcdefg",
] as const;

function isCommonPassword(password: string): boolean {
  const normalized = password.toLowerCase().replace(/[^a-z0-9]/g, "");
  return COMMON_PASSWORD_ROOTS.some((root) => {
    if (!normalized.startsWith(root)) return false;
    const suffix = normalized.slice(root.length);
    return suffix === "" || /^\d{1,4}$/.test(suffix);
  });
}

export function validatePassword(password: string): {
  isValid: boolean;
  errors: string[];
  strength: "weak" | "medium" | "strong";
} {
  const errors: string[] = [];

  if (password.length < 8) {
    errors.push("Password must be at least 8 characters");
  }

  if (!/[a-zA-Z]/.test(password)) {
    errors.push("Password must contain letters");
  }

  if (!/[0-9]/.test(password)) {
    errors.push("Password must contain numbers");
  }

  if (!/[A-Z]/.test(password)) {
    errors.push("Password must contain an uppercase letter");
  }

  if (isCommonPassword(password)) {
    errors.push("Password must not be commonly used or easy to guess");
  }

  const isValid = errors.length === 0;

  let strength: "weak" | "medium" | "strong" = "weak";
  if (isValid) {
    const hasSpecialChar = /[!@#$%^&*(),.?":{}|<>]/.test(password);
    const hasUpperAndLower = /[a-z]/.test(password) && /[A-Z]/.test(password);

    if (password.length >= 12 && hasSpecialChar && hasUpperAndLower) {
      strength = "strong";
    } else if (password.length >= 10 || hasSpecialChar) {
      strength = "medium";
    }
  }

  return { isValid, errors, strength };
}
