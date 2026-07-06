export function logInfo(event, fields = {}) {
  writeLog("info", event, fields);
}

export function logWarn(event, fields = {}) {
  writeLog("warn", event, fields);
}

export function logError(event, error, fields = {}) {
  writeLog("error", event, {
    ...fields,
    error: errorSummary(error),
  });
}

export function summarizePlayer(player) {
  if (!player) return null;
  return {
    id: player.id || null,
    username: player.username || null,
    allianceTag: player.allianceTag || null,
    allianceName: player.allianceName || null,
    status: player.status || null,
    rawKeys: player.raw && typeof player.raw === "object" ? Object.keys(player.raw).slice(0, 20) : [],
  };
}

export function errorSummary(error) {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "Error", message: String(error) };
}

function writeLog(level, event, fields) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}
