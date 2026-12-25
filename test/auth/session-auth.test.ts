import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import pino from "pino";
import { SESSION_TIMEOUT_SECONDS } from "../../config.js";
import { readSessionAuthContext, type AuthData } from "../../auth/request-context.js";
import { createSessionAuthRegistry } from "../../auth/session-auth.js";

function credential(token: string, allowedProjectIds?: string[]): AuthData {
  return {
    header: "Private-Token",
    token,
    lastUsed: 0,
    apiUrl: "https://gitlab.example.com/api/v4",
    allowedProjectIds,
  };
}

describe("When a session keeps its credential", () => {
  const SID = "session-auth-test";
  let expired = 0;
  let closed = 0;

  function registry(ownerOfToken: Record<string, string>) {
    return createSessionAuthRegistry({
      logger: pino({ level: "silent" }),
      resolveAuthOwnerUpstream: async authData => ownerOfToken[authData.token] ?? null,
      getTransport: () => ({
        close: async () => {
          closed++;
        },
      }),
      onExpired: () => {
        expired++;
      },
    });
  }

  beforeEach(() => {
    expired = 0;
    closed = 0;
    mock.timers.enable({ apis: ["setTimeout"] });
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it("should refuse the credential of another user and keep the stored one", async () => {
    const sessions = registry({ a: "alice", b: "bob" });

    assert.equal(await sessions.storeValidated(SID, credential("a")), "stored");
    assert.equal(await sessions.storeValidated(SID, credential("b")), "foreign");
    assert.equal(await sessions.storeValidated(SID, credential("rejected")), "invalid");
    assert.equal(sessions.get(SID)?.token, "a");
    assert.equal(sessions.ownerOf(SID), "alice");

    sessions.cleanup(SID);
    assert.equal(sessions.get(SID), undefined);
    assert.equal(sessions.ownerOf(SID), undefined);
  });

  it("should keep the project scope when a new credential names none", () => {
    const sessions = registry({});
    sessions.open(SID, credential("a", ["1"]), "alice");

    assert.equal(sessions.replace(SID, credential("a2", ["2"])), false);
    assert.equal(sessions.get(SID)?.token, "a");
    assert.equal(sessions.replace(SID, credential("a2")), true);
    assert.deepEqual(readSessionAuthContext(SID)?.allowedProjectIds, ["1"]);
    assert.equal(readSessionAuthContext(SID)?.token, "a2");

    sessions.cleanup(SID);
  });

  it("should drop the credential and close the transport after the inactivity limit", () => {
    const sessions = registry({});
    const limitMs = SESSION_TIMEOUT_SECONDS * 1000;
    sessions.open(SID, credential("a"), "alice");

    mock.timers.tick(limitMs - 1);
    sessions.refresh(SID);
    mock.timers.tick(limitMs - 1);
    assert.equal(expired, 0);

    mock.timers.tick(1);
    assert.equal(sessions.get(SID), undefined);
    assert.deepEqual([expired, closed], [1, 1]);
    sessions.cleanup(SID);
  });
});
