import assert from "node:assert/strict";
import { NexusClient, normalizeAllianceRanking, normalizePlayer, withNexusRetryProgress } from "../src/nexusClient.js";

const deputyProfile = normalizePlayer({
  profile: {
    leaderType: "scientist",
    title: "title_platinum_founder",
  },
  player: {
    id: 4037,
    username: "Test",
  },
  alliance: {
    tag: "ALP",
    name: "Alpha League",
  },
  allianceMember: {
    role: "Deputy",
  },
});

assert.equal(deputyProfile.id, "4037");
assert.equal(deputyProfile.username, "Test");
assert.equal(deputyProfile.allianceTag, "ALP");
assert.equal(deputyProfile.allianceName, "Alpha League");
assert.equal(deputyProfile.status, "deputy");

const nestedProfile = normalizePlayer({
  data: {
    profile: {
      user: {
        playerId: 4014,
        name: "Coss",
      },
      currentAlliance: {
        shortName: "BET",
        name: "Beta Coalition",
      },
      membership: {
        allianceRole: "Officer",
      },
    },
  },
});

assert.equal(nestedProfile.id, "4014");
assert.equal(nestedProfile.username, "Coss");
assert.equal(nestedProfile.allianceTag, "BET");
assert.equal(nestedProfile.allianceName, "Beta Coalition");
assert.equal(nestedProfile.status, "officer");

const bracketName = normalizePlayer({
  username: "Fallback",
  allianceName: "[ZEN] Zenith",
});

assert.equal(bracketName.allianceTag, "ZEN");
assert.equal(bracketName.allianceName, "[ZEN] Zenith");

class MockNexusClient extends NexusClient {
  async request(pathName) {
    if (pathName === "/v1/nexus/players/find") {
      return {
        player: {
          id: 152,
          username: "Mumbo",
          allianceTag: "ALP",
          allianceName: "Alpha League",
        },
      };
    }
    throw new Error(`Unexpected request ${pathName}`);
  }
}

const foundPlayer = await new MockNexusClient().findPlayer("Mumbo");

assert.equal(foundPlayer.id, "152");
assert.equal(foundPlayer.username, "Mumbo");
assert.equal(foundPlayer.allianceTag, "ALP");
assert.equal(foundPlayer.allianceName, "Alpha League");

const originalFetch = globalThis.fetch;
try {
  const delays = [];
  const retries = [];
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), headers: options.headers });
    if (String(url).endsWith("/v1/session")) {
      assert.equal(options.headers["X-Instance-Id"], "unit-test");
      assert.ok(options.headers["X-Request-Signature"]);
      return new Response(JSON.stringify({
        sessionToken: "session-test",
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      }), { status: 200 });
    }
    if (calls.filter((call) => call.url.endsWith("/retry")).length === 1) {
      return new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: { "Retry-After": "45" },
      });
    }
    return new Response(JSON.stringify({ ok: true, calls: calls.length }), { status: 200 });
  };
  const retryingClient = new NexusClient({
    serviceUrl: "https://example.test",
    instanceId: "unit-test",
    instanceKey: "secret-test",
    sleep: async (ms) => delays.push(ms),
  });
  const retryResult = await withNexusRetryProgress((retry) => retries.push(retry), () => retryingClient.request("/retry"));
  assert.deepEqual(retryResult, { ok: true, calls: 3 });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].headers.Authorization, "Bearer session-test");
  assert.deepEqual(delays, [60000]);
  assert.equal(retries.length, 1);
  assert.equal(retries[0].status, 429);
  assert.equal(retries[0].pathName, "/retry");
  assert.equal(retries[0].delayMs, 60000);
} finally {
  globalThis.fetch = originalFetch;
}

const allianceRanking = normalizeAllianceRanking({
  rank: 3,
  allianceId: 2,
  name: "Alpha League",
  tag: "ALP",
  memberCount: 38,
  score: 92699993,
  totalMilitary: 76453940,
  totalEconomy: 9317906,
  totalResearch: 6928147,
  totalOverall: 92699993,
});

assert.equal(allianceRanking.tag, "ALP");
assert.equal(allianceRanking.name, "Alpha League");
assert.equal(allianceRanking.power, undefined);
assert.equal(allianceRanking.totalOverall, 92699993);
assert.equal(allianceRanking.memberCount, 38);

console.log("nexus client tests passed");
