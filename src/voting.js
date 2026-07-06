import { normalizeTag } from "./store.js";

export function buildBloc(alliances, rootTag = null) {
  const byTag = new Map(alliances.map((alliance) => [normalizeTag(alliance.tag), alliance]));
  const selected = new Set();
  if (rootTag) {
    collectBloc(normalizeTag(rootTag), byTag, selected);
  } else {
    for (const alliance of alliances) {
      if (alliance.included !== false) selected.add(normalizeTag(alliance.tag));
    }
  }
  return [...selected]
    .map((tag) => byTag.get(tag))
    .filter(Boolean)
    .sort((left, right) => right.power - left.power || left.tag.localeCompare(right.tag));
}

export function calculateVoteWeights(alliances, totalVotes = 99) {
  const totalPower = alliances.reduce((sum, alliance) => sum + Number(alliance.power || 0), 0);
  if (totalPower <= 0) return [];
  const raw = alliances.map((alliance) => {
    const share = Number(alliance.power || 0) / totalPower;
    const exactVotes = share * totalVotes;
    return {
      tag: alliance.tag,
      name: alliance.name,
      power: Number(alliance.power || 0),
      share,
      votes: Math.floor(exactVotes),
      remainder: exactVotes - Math.floor(exactVotes),
    };
  });
  let remaining = totalVotes - raw.reduce((sum, row) => sum + row.votes, 0);
  for (const row of [...raw].sort((left, right) => right.remainder - left.remainder || right.power - left.power)) {
    if (remaining <= 0) break;
    row.votes += 1;
    remaining -= 1;
  }
  return raw.sort((left, right) => right.power - left.power || left.tag.localeCompare(right.tag));
}

export function pollResults(poll, alliances) {
  const weights = new Map(calculateVoteWeights(alliances, poll.totalVotes || 99).map((row) => [row.tag, row]));
  const choices = Object.fromEntries(poll.choices.map((choice) => [choice, { choice, votes: 0, alliances: [] }]));
  for (const [tag, ballot] of Object.entries(poll.ballots || {})) {
    const weight = weights.get(normalizeTag(tag));
    if (!weight || !choices[ballot.choice]) continue;
    choices[ballot.choice].votes += weight.votes;
    choices[ballot.choice].alliances.push({ tag: weight.tag, votes: weight.votes, by: ballot.byName });
  }
  return Object.values(choices).sort((left, right) => right.votes - left.votes || left.choice.localeCompare(right.choice));
}

function collectBloc(tag, byTag, selected) {
  if (selected.has(tag)) return;
  const alliance = byTag.get(tag);
  if (!alliance) return;
  selected.add(tag);
  for (const ally of alliance.allies || []) {
    collectBloc(normalizeTag(ally), byTag, selected);
  }
}
