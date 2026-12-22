export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseJsonObject(text) {
  if (text.trim() === "") return { ok: true, value: {} };
  try {
    const value = JSON.parse(text);
    if (!isObject(value)) return { ok: false, reason: "not a JSON object" };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}
