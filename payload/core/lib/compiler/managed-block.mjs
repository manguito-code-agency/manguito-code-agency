export const beginMarker = "<!-- mca:begin -->";
export const endMarker = "<!-- mca:end -->";
const legacyBeginMarker = "<!-- agency:begin -->";
const legacyEndMarker = "<!-- agency:end -->";
const UNBALANCED = "unbalanced or duplicated mca:begin / mca:end markers";
const MIXED = "both mca: and agency: markers are present";
export const blockFiles = ["AGENTS.md", "CLAUDE.md"];

export function renderBlock(content) {
  return `${beginMarker}\n${content}\n${endMarker}`;
}

export function lineEnding(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function markerLines(lines, marker) {
  const found = [];
  lines.forEach((line, index) => {
    if (line.trimEnd() === marker) found.push(index);
  });
  return found;
}

function markerSet(lines) {
  const current = {
    begins: markerLines(lines, beginMarker),
    ends: markerLines(lines, endMarker),
  };
  const legacy = {
    begins: markerLines(lines, legacyBeginMarker),
    ends: markerLines(lines, legacyEndMarker),
  };
  const present = (set) => set.begins.length + set.ends.length > 0;
  if (present(current) && present(legacy)) {
    throw Object.assign(new Error(MIXED), { code: "MD_UNBALANCED" });
  }
  return present(legacy) ? legacy : current;
}

export function withCurrentMarkers(text) {
  const lines = text.split("\n");
  let found;
  try {
    found = markerSet(lines);
  } catch {
    return text;
  }
  const { begins, ends } = found;
  const paired =
    begins.length === 1 &&
    ends.length === 1 &&
    begins[0] < ends[0] &&
    lines[begins[0]].trimEnd() === legacyBeginMarker;
  if (!paired) return text;
  lines[begins[0]] = lines[begins[0]].replace(legacyBeginMarker, beginMarker);
  lines[ends[0]] = lines[ends[0]].replace(legacyEndMarker, endMarker);
  return lines.join("\n");
}

export function applyBlock(existing, block) {
  if (existing === null || existing === "") return `${block}\n`;
  const eol = lineEnding(existing);
  const carriage = eol === "\r\n" ? "\r" : "";
  const blockLines = block.replaceAll("\r\n", "\n").split("\n");
  const lines = existing.split("\n");
  const { begins, ends } = markerSet(lines);
  if (begins.length === 0 && ends.length === 0) {
    const head = existing.endsWith("\n") ? existing : `${existing}${eol}`;
    return `${head}${eol}${blockLines.join(eol)}${eol}`;
  }
  if (begins.length !== 1 || ends.length !== 1 || begins[0] > ends[0]) {
    throw Object.assign(new Error(UNBALANCED), { code: "MD_UNBALANCED" });
  }
  const tail = lines[ends[0]].endsWith("\r") ? carriage : "";
  const inserted = blockLines.map((line, index) =>
    index < blockLines.length - 1 ? `${line}${carriage}` : `${line}${tail}`,
  );
  lines.splice(begins[0], ends[0] - begins[0] + 1, ...inserted);
  return lines.join("\n");
}

export function locateBlock(text) {
  const lines = text.split("\n");
  const { begins, ends } = markerSet(lines);
  if (begins.length === 0 && ends.length === 0) return null;
  if (begins.length !== 1 || ends.length !== 1 || begins[0] > ends[0]) {
    throw Object.assign(new Error(UNBALANCED), { code: "MD_UNBALANCED" });
  }
  let offset = 0;
  const starts = lines.map((line) => {
    const at = offset;
    offset += line.length + 1;
    return at;
  });
  return {
    start: starts[begins[0]],
    end: starts[ends[0]] + lines[ends[0]].replace(/\r$/, "").length,
  };
}

export function extractBlock(text) {
  const found = locateBlock(text);
  return found === null ? null : text.slice(found.start, found.end);
}

export function hasLine(text, line) {
  return text.split("\n").some((candidate) => candidate.trim() === line);
}
