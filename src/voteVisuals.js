import zlib from "node:zlib";
import { AttachmentBuilder, EmbedBuilder } from "discord.js";
import { buildBloc, calculateVoteWeights, pollResults } from "./voting.js";

const COLORS = ["#2563eb", "#dc2626", "#16a34a", "#ca8a04", "#9333ea", "#0891b2", "#db2777", "#4f46e5"];

export const VOTE_CREATE_KNOWN_ID = "commonwealth:vote:create:known";
export const VOTE_CREATE_ANONYMOUS_ID = "commonwealth:vote:create:anonymous";
export const VOTE_CREATE_MODAL_PREFIX = "commonwealth:vote:create:modal";
export const VOTE_TITLE_FIELD_ID = "vote_title";
export const VOTE_CHOICES_FIELD_ID = "vote_choices";
export const VOTE_HOURS_FIELD_ID = "vote_hours";
export const VOTE_ROOT_FIELD_ID = "vote_root";

export async function commonwealthSharesPayload(store) {
  const alliances = buildBloc(await store.allAlliances());
  const weights = calculateVoteWeights(alliances, 99);
  const updated = Math.floor(Date.now() / 1000);
  const content = [
    "**Commonwealth Vote Shares**",
    "Weighted voting shares are calculated from live Nexus overall alliance rankings.",
    "",
    ...weights.map((row) => `[${row.tag}] ${row.name}: ${row.votes}/99 votes (${formatPercent(row.share)})`),
    "",
    `Last updated: <t:${updated}:R>`,
  ].join("\n").slice(0, 1900);

  return {
    content,
    files: [
      imageAttachment("commonwealth-vote-shares.png", renderShareBars(weights)),
    ],
    embeds: [
      new EmbedBuilder()
        .setTitle("Commonwealth Vote Shares")
        .setImage("attachment://commonwealth-vote-shares.png")
        .setColor(0x2563eb),
    ],
  };
}

export async function pollPanelPayload(store, poll) {
  const alliances = buildBloc(await store.allAlliances(), poll.root);
  const results = pollResults(poll, alliances);
  const totalVotes = poll.totalVotes || 99;
  const ballots = Object.keys(poll.ballots || {}).length;
  const closesAt = poll.closesAt ? `<t:${Math.floor(new Date(poll.closesAt).getTime() / 1000)}:R>` : "No scheduled close";
  const visibility = poll.anonymous ? "Anonymous" : "Known";
  const resultLines = results.map((row) => {
    const voters = poll.anonymous
      ? `${row.alliances.length} alliance${row.alliances.length === 1 ? "" : "s"}`
      : row.alliances.map((item) => `[${item.tag}]`).join(", ") || "none";
    return `${row.choice}: ${row.votes}/${totalVotes} votes (${voters})`;
  });

  return {
    content: [
      `**${poll.title}**`,
      `${poll.open ? "Open" : "Closed"} • ${visibility} • Close: ${closesAt}`,
      `Poll ID: \`${poll.id}\` • ${ballots} ballot${ballots === 1 ? "" : "s"} cast`,
      "",
      ...resultLines,
    ].join("\n").slice(0, 1900),
    files: [
      imageAttachment(`vote-${poll.id}-results.png`, renderPollResults(results)),
    ],
    embeds: [
      new EmbedBuilder()
        .setTitle(`${poll.title} Results`)
        .setImage(`attachment://vote-${poll.id}-results.png`)
        .setColor(0x2563eb),
    ],
    components: poll.open ? choiceRows(poll) : [],
  };
}

export function voteCreatePanelPayload() {
  return {
    content: [
      "**Commonwealth Votes**",
      "Alliance leaders can create weighted Commonwealth votes here.",
    ].join("\n"),
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            custom_id: VOTE_CREATE_KNOWN_ID,
            label: "Create Known Vote",
            style: 1,
          },
          {
            type: 2,
            custom_id: VOTE_CREATE_ANONYMOUS_ID,
            label: "Create Anonymous Vote",
            style: 2,
          },
        ],
      },
    ],
  };
}

export function voteCustomId(pollId, choiceIndex) {
  return `commonwealth:vote:cast:${pollId}:${choiceIndex}`;
}

function choiceRows(poll) {
  const rows = [];
  for (let index = 0; index < poll.choices.length && index < 20; index += 5) {
    rows.push({
      type: 1,
      components: poll.choices.slice(index, index + 5).map((choice, offset) => ({
        type: 2,
        custom_id: voteCustomId(poll.id, index + offset),
        label: choice.slice(0, 80),
        style: 1,
      })),
    });
  }
  return rows;
}

function renderShareBars(weights) {
  const width = 960;
  const rowHeight = 42;
  const top = 36;
  const height = Math.max(260, top + weights.length * rowHeight + 34);
  const canvas = createCanvas(width, height, "#f8fafc");
  const maxVotes = Math.max(1, ...weights.map((row) => row.votes));
  weights.forEach((row, index) => {
    const y = top + index * rowHeight;
    const barWidth = Math.round((row.votes / maxVotes) * 610);
    const color = COLORS[index % COLORS.length];
    fillRect(canvas, 250, y, 610, 26, "#e5e7eb");
    fillRect(canvas, 250, y, barWidth, 26, color);
    fillRect(canvas, 42, y, 36, 26, color);
    drawText(canvas, `[${row.tag}] ${row.name}`.slice(0, 26), 92, y + 7, "#111827", 2);
    drawText(canvas, `${row.votes}/99 ${formatPercent(row.share)}`, 878, y + 7, "#111827", 2);
  });
  return encodePng(canvas);
}

function renderPollResults(results) {
  const width = 720;
  const height = 420;
  const canvas = createCanvas(width, height, "#f8fafc");
  const total = Math.max(1, results.reduce((sum, row) => sum + row.votes, 0));
  let start = -Math.PI / 2;
  for (const [index, row] of results.entries()) {
    const arc = (row.votes / total) * Math.PI * 2;
    const color = COLORS[index % COLORS.length];
    fillPieSlice(canvas, 205, 210, 150, start, start + arc, color);
    start += arc;
  }
  fillCircle(canvas, 205, 210, 82, "#f8fafc");
  drawText(canvas, `${total}`, 185, 195, "#0f172a", 4);
  drawText(canvas, "votes", 170, 238, "#64748b", 2);
  results.forEach((row, index) => {
    const y = 86 + index * 42;
    const color = COLORS[index % COLORS.length];
    fillRect(canvas, 450, y, 170, 24, "#e5e7eb");
    fillRect(canvas, 450, y, Math.max(4, Math.round((row.votes / total) * 170)), 24, color);
    fillRect(canvas, 406, y, 28, 24, color);
    drawText(canvas, String(row.choice).slice(0, 20), 450, y - 18, "#111827", 2);
    drawText(canvas, `${row.votes} votes`, 632, y + 5, "#111827", 2);
  });
  return encodePng(canvas);
}

function imageAttachment(name, buffer) {
  return new AttachmentBuilder(buffer, { name });
}

function formatPercent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function createCanvas(width, height, background) {
  const data = Buffer.alloc(width * height * 4);
  const canvas = { width, height, data };
  fillRect(canvas, 0, 0, width, height, background);
  return canvas;
}

function fillRect(canvas, x, y, width, height, color) {
  const [r, g, b, a] = parseColor(color);
  const left = Math.max(0, Math.floor(x));
  const top = Math.max(0, Math.floor(y));
  const right = Math.min(canvas.width, Math.ceil(x + width));
  const bottom = Math.min(canvas.height, Math.ceil(y + height));
  for (let py = top; py < bottom; py += 1) {
    for (let px = left; px < right; px += 1) {
      setPixel(canvas, px, py, r, g, b, a);
    }
  }
}

function fillCircle(canvas, cx, cy, radius, color) {
  const [r, g, b, a] = parseColor(color);
  const radiusSq = radius * radius;
  for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
    for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radiusSq) setPixel(canvas, x, y, r, g, b, a);
    }
  }
}

function fillPieSlice(canvas, cx, cy, radius, start, end, color) {
  const [r, g, b, a] = parseColor(color);
  const radiusSq = radius * radius;
  for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
    for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy > radiusSq) continue;
      let angle = Math.atan2(dy, dx);
      if (angle < start) angle += Math.PI * 2;
      const normalizedEnd = end < start ? end + Math.PI * 2 : end;
      if (angle >= start && angle <= normalizedEnd) setPixel(canvas, x, y, r, g, b, a);
    }
  }
}

function setPixel(canvas, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const offset = (y * canvas.width + x) * 4;
  canvas.data[offset] = r;
  canvas.data[offset + 1] = g;
  canvas.data[offset + 2] = b;
  canvas.data[offset + 3] = a;
}

function drawText(canvas, text, x, y, color, scale = 2) {
  let cursor = x;
  for (const char of String(text).toUpperCase()) {
    if (char === " ") {
      cursor += 4 * scale;
      continue;
    }
    const glyph = FONT[char] || FONT["?"];
    if (glyph) drawGlyph(canvas, glyph, cursor, y, color, scale);
    cursor += 6 * scale;
  }
}

function drawGlyph(canvas, glyph, x, y, color, scale) {
  const [r, g, b, a] = parseColor(color);
  for (let row = 0; row < glyph.length; row += 1) {
    for (let col = 0; col < glyph[row].length; col += 1) {
      if (glyph[row][col] !== "1") continue;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          setPixel(canvas, x + col * scale + sx, y + row * scale + sy, r, g, b, a);
        }
      }
    }
  }
}

function parseColor(color) {
  const hex = color.replace("#", "");
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
    255,
  ];
}

function encodePng(canvas) {
  const stride = canvas.width * 4;
  const raw = Buffer.alloc((stride + 1) * canvas.height);
  for (let y = 0; y < canvas.height; y += 1) {
    raw[y * (stride + 1)] = 0;
    canvas.data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr(canvas.width, canvas.height)),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function ihdr(width, height) {
  const buffer = Buffer.alloc(13);
  buffer.writeUInt32BE(width, 0);
  buffer.writeUInt32BE(height, 4);
  buffer[8] = 8;
  buffer[9] = 6;
  buffer[10] = 0;
  buffer[11] = 0;
  buffer[12] = 0;
  return buffer;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const FONT = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10011", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  6: ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  9: ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  "[": ["11100", "10000", "10000", "10000", "10000", "10000", "11100"],
  "]": ["00111", "00001", "00001", "00001", "00001", "00001", "00111"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
};
