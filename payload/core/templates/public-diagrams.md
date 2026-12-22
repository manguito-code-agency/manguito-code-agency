# Diagrams in public docs

Public markdown is any `.md` that ships in a child repo: README, `docs/**`, CONTRIBUTING and the rest. Briefs under `.agents/state/**` are not public and keep mermaid.

## Rule

Every diagram you add or change in public markdown is drawn with the `diagram-design` skill as SVG, in a light and a dark file. Add no new mermaid or ASCII diagram there. A diagram you do not change stays as it is.

## Draw

1. Read `.agents/skills/diagram-design/SKILL.md` and only the type reference the diagram needs. If the skill is not there, write the text version only and say `diagram-design is not installed; run mca update`.
2. Use the style profile `<workspace>/.diagram-design` names, else the default skin, with system fonts.
3. Save the pair as `docs/diagrams/<name>-light.svg` and `docs/diagrams/<name>-dark.svg`, or in the repo's own asset folder when it has one. Same layout and labels in both; only the colours differ.
4. Each file is a standalone `<svg>` with `xmlns`, `viewBox`, `width`, `height`, `role="img"`, a `<title>` and a `<desc>`. Prefix every `id` with `<name>-`.

## Safety

No script, event handler, `<foreignObject>`, animation, `@import` or external link or resource (`href` is `#id` or a `data:image` URI). At most 5 MiB per file.

## Embed

Paths are relative to the markdown file. The text version says everything the picture says.

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/<name>-dark.svg">
  <img src="docs/diagrams/<name>-light.svg" alt="<what the diagram shows, in one sentence>" width="<svg width>">
</picture>

<details>
<summary>Text version</summary>

<the same content as a list or a table>

</details>
```
