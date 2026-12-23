import { forEachLine } from "../hooks/regular-file.mjs";
import { applyPatch, nulList } from "./git.mjs";
import { LaneError } from "./paths.mjs";

const LINK_MODE = "120000";
const GITLINK_MODE = "160000";
const MODE_LINE =
  /^(?:(new file|deleted file|old|new) mode|index [0-9a-f]+\.\.[0-9a-f]+) (\d{6})$/;
const NEW_SIDE = new Set(["+", " "]);

function readHeader(section, line) {
  const [, kind, mode] = MODE_LINE.exec(line) ?? [];
  if (mode === undefined) return;
  if (mode === GITLINK_MODE) section.nested = true;
  if (kind === "old" || kind === "deleted file") return;
  if (mode === LINK_MODE) section.link = [];
}

function readHunk(section, line) {
  if (NEW_SIDE.has(line[0])) {
    section.link.push(line.slice(1));
    section.open = true;
    return;
  }
  if (line.startsWith("\\") && section.open) section.ended = false;
  section.open = false;
}

function sectionsOf(file) {
  const sections = [];
  const read = forEachLine(
    file,
    (line) => {
      if (line.startsWith("diff --git ")) {
        sections.push({ link: null, ended: true });
        return;
      }
      const section = sections.at(-1);
      if (line.startsWith("@@")) section.hunk = true;
      else if (!section.hunk) readHeader(section, line);
      else if (section.link !== null) readHunk(section, line);
      else if (line.endsWith("\r")) section.changesEndings = true;
    },
    { maxFileBytes: Number.POSITIVE_INFINITY },
  );
  if (!read.ok || read.partial !== null) {
    throw new LaneError(`cannot read the patch ${file}`);
  }
  return sections;
}

export function readPatch(main, file) {
  const paths = nulList(applyPatch(main, file, "--numstat", "-z")).map(
    (entry) => entry.split("\t").slice(2).join("\t"),
  );
  const sections = sectionsOf(file);
  if (sections.length !== paths.length) {
    throw new LaneError("cannot match the patch to the paths git would write");
  }
  const links = new Map(
    sections.flatMap(({ link, ended }, index) =>
      link === null
        ? []
        : [[paths[index], `${link.join("\n")}${ended ? "\n" : ""}`]],
    ),
  );
  return {
    ownEndings: new Set(
      paths.filter((_, index) => sections[index].changesEndings === true),
    ),
    changed: [...new Set(paths)],
    links,
    nested: sections.some((section) => section.nested === true),
  };
}
