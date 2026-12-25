import { describe, test } from "node:test";
import assert from "node:assert";
import {
  DEFAULT_MAX_PACKED_SIZE_BYTES,
  DEFAULT_MAX_UNPACKED_SIZE_BYTES,
  evaluatePackageSize,
  parsePositiveInt,
} from "./check-package-size.js";

describe("check-package-size", () => {
  test("passes when packed and unpacked sizes are within budget", () => {
    const result = evaluatePackageSize({
      size: DEFAULT_MAX_PACKED_SIZE_BYTES,
      unpackedSize: DEFAULT_MAX_UNPACKED_SIZE_BYTES,
      entryCount: 147,
    });
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.violations, []);
  });

  test("fails when packed size exceeds budget", () => {
    const result = evaluatePackageSize(
      { size: 500_001, unpackedSize: 1_000_000, entryCount: 100 },
      { maxPackedSizeBytes: 500_000, maxUnpackedSizeBytes: 2_000_000 }
    );
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.violations.length, 1);
    assert.match(result.violations[0], /packed size 500001 B exceeds budget 500000 B/);
  });

  test("fails when unpacked size exceeds budget", () => {
    const result = evaluatePackageSize(
      { size: 400_000, unpackedSize: 2_000_001, entryCount: 100 },
      { maxPackedSizeBytes: 500_000, maxUnpackedSizeBytes: 2_000_000 }
    );
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.violations.length, 1);
    assert.match(result.violations[0], /unpacked size 2000001 B exceeds budget 2000000 B/);
  });

  test("reports both violations when both budgets are exceeded", () => {
    const result = evaluatePackageSize(
      { size: 600_000, unpackedSize: 2_500_000 },
      { maxPackedSizeBytes: 500_000, maxUnpackedSizeBytes: 2_000_000 }
    );
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.violations.length, 2);
  });

  test("throws on malformed npm pack json output", () => {
    assert.throws(() => evaluatePackageSize(null), /missing size or unpackedSize/);
    assert.throws(() => evaluatePackageSize({ size: "123" }), /missing size or unpackedSize/);
  });

  test("parsePositiveInt handles defaults, valid numbers, and invalid values", () => {
    assert.strictEqual(parsePositiveInt(undefined, 100), 100);
    assert.strictEqual(parsePositiveInt("", 100), 100);
    assert.strictEqual(parsePositiveInt("250", 100), 250);
    assert.throws(() => parsePositiveInt("0", 100), /positive integer/);
    assert.throws(() => parsePositiveInt("-5", 100), /positive integer/);
    assert.throws(() => parsePositiveInt("abc", 100), /positive integer/);
    assert.throws(() => parsePositiveInt("5.35e5", 100), /positive integer/);
    assert.throws(() => parsePositiveInt("535000junk", 100), /positive integer/);
    assert.throws(() => parsePositiveInt("10.5", 100), /positive integer/);
    assert.throws(() => parsePositiveInt("9007199254740992", 100), /positive integer/);
  });
});
