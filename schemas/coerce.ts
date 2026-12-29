import { z } from "zod";

// Helper: coerce a JSON-stringified array to an actual array.
// LLMs sometimes send '["a", "b"]' (string) instead of ["a", "b"] (array).
export const coerceStringArray = z.preprocess(val => {
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* not JSON, fall through */
    }
  }
  return val;
}, z.array(z.string()));

// Helper: boolean tool argument that also accepts "true"/"false" and 1/0 (string or number).
// Use this instead of z.coerce.boolean() for tool inputs: Boolean("false") === true.
const parseBooleanString = (val: unknown) => {
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  if (val === 1) return true;
  if (val === 0) return false;
  return val;
};

export const coerceBooleanString = z.preprocess(parseBooleanString, z.boolean());

// Same as coerceBooleanString with a default; the default stays visible in the tool's JSON schema.
export const coerceBooleanStringDefault = (value: boolean) =>
  z.preprocess(parseBooleanString, z.boolean().default(value));

export const flexibleBooleanOptional = z.preprocess(val => {
  if (typeof val !== "string") return val;
  const normalized = val.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return val;
}, z.boolean().optional());
