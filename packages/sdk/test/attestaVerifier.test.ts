import { describe, expect, it } from "vitest";
import { ATTESTA_REGISTRY, SKUS, attestaGpu, attestaJobKey, createAttestaVerifier, isAttestaVerifierEnabled, newOrderRef, orderRef } from "../src/index.js";

const empty = { chain_id: 4663, registry: ATTESTA_REGISTRY, count: 0, verdicts: [] };

describe("attesta verifier", () => {
  it("is enabled only by exactly true", () => {
    expect(isAttestaVerifierEnabled({})).toBe(false);
    expect(isAttestaVerifierEnabled({ ATTESTA_VERIFIER_ENABLED: "True" })).toBe(false);
    expect(isAttestaVerifierEnabled({ ATTESTA_VERIFIER_ENABLED: "true" })).toBe(true);
  });

  it("caches answers for 60s and failures for 15s", async () => {
    let t = 0;
    let calls = 0;
    let up = true;
    const v = createAttestaVerifier({ now: () => t, fetchImpl: async () => (calls++, up ? Response.json(empty) : new Response("", { status: 500 })) });
    await Promise.all([v.listAttestaVerdicts(), v.listAttestaVerdicts()]);
    t = 59_999;
    await v.listAttestaVerdicts();
    expect(calls).toBe(1);
    up = false;
    t = 60_000;
    await expect(v.listAttestaVerdicts()).rejects.toThrow("attesta unavailable");
    t = 74_999;
    await expect(v.listAttestaVerdicts()).rejects.toThrow("attesta unavailable");
    expect(calls).toBe(2);
    up = true;
    t = 75_000;
    await expect(v.listAttestaVerdicts()).resolves.toEqual([]);
  });

  it("derives job ids and keys as Attesta does", () => {
    // Attesta's test values; the key also matches jobKeyOf on the deployed registry.
    expect(orderRef("ORDER-123")).toBe("0xed73a53253298148fb5dfce50501936cd4c5bf422a248d87a5fb9e0a4561fb28");
    expect(attestaJobKey(1, orderRef("ORDER-123"))).toBe("0x86287968201ee48997d0cdc735906161e35c48ebb2c20b0d0bc5f9a2262e6a02");
    expect(newOrderRef("texel:h100")).not.toBe(newOrderRef("texel:h100"));
    expect(SKUS.map((s) => attestaGpu(s.symbol))).toEqual(["H100", "H200", null, null]);
    // AttestaRegistry.jobKeyOf(1, 0x11..11, 0), read from the deployed contract.
    expect(attestaJobKey(1, `0x${"11".repeat(32)}`)).toBe("0xcef7d9bad18f3857764dcefce407f2bc330ad99531a4485ccb53570958ff8ec7");
  });
});
