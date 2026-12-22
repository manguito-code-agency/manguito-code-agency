import { decodeEntities } from "./entities.mjs";
import { ReportPathError } from "./paths.mjs";
import { tokenize } from "./tokenize.mjs";

const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
const DOCTYPE = /^<!doctype html>/i;
const KEPT_LINK = /^(?:#|https?:\/\/)/i;
const BROWSER_STRIPPED = /[\t\n\r]/g;

const isHref = ({ name }) => name === "href" || name.endsWith(":href");

function keepsLink({ value }) {
  return KEPT_LINK.test(
    decodeEntities(value).replace(BROWSER_STRIPPED, "").trim(),
  );
}

function startTag(name, attrs, end) {
  const written = attrs.map(
    (attr) => ` ${attr.name}="${attr.value.replaceAll('"', "&quot;")}"`,
  );
  return `<${name}${written.join("")}${end}`;
}

function unlink(text, tag) {
  if (tag.closing || tag.name !== "a") return null;
  if (tag.attrs.filter(isHref).every(keepsLink)) return null;
  const attrs = tag.attrs.filter((attr) => !isHref(attr));
  const end = text.slice(tag.offset, tag.end).endsWith("/>") ? "/>" : ">";
  return {
    from: tag.offset,
    to: tag.end,
    text: startTag(tag.name, attrs, end),
  };
}

const isCharset = (tag) =>
  tag.name === "meta" && tag.attrs.some((attr) => attr.name === "charset");

function insert(at, text) {
  return { from: at, to: at, text };
}

function headAdditions(tags, margin, rel) {
  const charset = tags.find(isCharset);
  if (charset === undefined) {
    throw new Error("the page has no charset to put the print policy after");
  }
  const policy = insert(
    charset.end,
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`,
  );
  if (!(margin > 0)) return [policy];
  const headEnd = tags.find((tag) => tag.name === "head" && tag.closing);
  if (headEnd === undefined) {
    throw new ReportPathError("no-head-end", rel);
  }
  const style = `<style>@media print{@page{margin:${margin}mm}}</style>`;
  return [policy, insert(headEnd.offset, style)];
}

export function printCopy(text, { margin = 0, rel } = {}) {
  const { tags } = tokenize(text, DOCTYPE.exec(text)?.[0].length ?? 0);
  const edits = [
    ...headAdditions(tags, margin, rel),
    ...tags.map((tag) => unlink(text, tag)).filter((edit) => edit !== null),
  ].sort((a, b) => a.from - b.from);
  let done = 0;
  let copy = "";
  for (const edit of edits) {
    copy += text.slice(done, edit.from) + edit.text;
    done = edit.to;
  }
  return copy + text.slice(done);
}
