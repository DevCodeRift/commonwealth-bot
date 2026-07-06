import assert from "node:assert/strict";
import { calculateVoteWeights, buildBloc } from "../src/voting.js";

const alliances = [
  { tag: "ALP", name: "Alpha League", power: 37277, allies: ["BET"], included: true },
  { tag: "BET", name: "Beta Coalition", power: 19146, allies: ["ALP"], included: true },
  { tag: "OBS", name: "Observer Group", power: 1880, allies: [], included: false },
];

assert.deepEqual(buildBloc(alliances, "ALP").map((item) => item.tag), ["ALP", "BET"]);
assert.deepEqual(buildBloc(alliances).map((item) => item.tag), ["ALP", "BET"]);

const weights = calculateVoteWeights(alliances.filter((item) => item.included), 99);
assert.equal(weights.reduce((sum, row) => sum + row.votes, 0), 99);
assert.equal(weights[0].tag, "ALP");

console.log("voting tests passed");
