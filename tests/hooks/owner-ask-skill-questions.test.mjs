import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  answerEntries,
  readAnswer,
} from "../../payload/core/lib/state/ask-answer.mjs";
import { root } from "../helpers/genericity-patterns.mjs";

const ASKING = /ask "([^"]+\?)"[^:]*:?[^"]*(?:\(options "([^"]+)")?/g;

function asked(folder) {
  const path = join(root, "payload", "skills", folder, "SKILL.md");
  return [...readFileSync(path, "utf8").matchAll(ASKING)];
}

const skills = [
  [
    "mca-ship",
    [
      ["Ship web now?", "Yes, ship", "ship"],
      ["Push web now?", "Yes, push", "push"],
      ["web is on main. Work there, or on a new branch?", "On main"],
      ["Which branch should the pull request for web go into?", "develop"],
    ],
  ],
  [
    "mca-checkpoint",
    [
      ["Commit web now?", "Yes, commit", "checkpoint"],
      ["web is on main. Work there, or on a new branch?", "On main"],
    ],
  ],
  [
    "mca-draft",
    [
      ["Open a draft pull request for web now?", "Yes, make a draft", "draft"],
      [
        "web is on main. A draft pull request needs its own branch; make <type>/<topic>?",
        "Yes",
        "draft",
      ],
      ["Which branch should the pull request for web go into?", "develop"],
    ],
  ],
  [
    "mca-issues",
    [
      ["Send the tracker update now?", "Yes, send it to the tracker", "send"],
      [
        "Send this update to the tracker?",
        "Yes, send it to the tracker",
        "send",
      ],
    ],
  ],
  ["mca-issue", [["Create this issue?", "Yes", "send"]]],
];

for (const [folder, questions] of skills) {
  test(`every question ${folder} tells the assistant to ask records only a yes`, () => {
    const found = asked(folder).map((match) =>
      match[1].replace("<repo>", "web").replace("<branch>", "main"),
    );
    assert.deepEqual(
      found,
      questions.map(([question]) => question),
    );
    for (const [question, answer, intent] of questions) {
      const response = {
        questions: [{ question }],
        answers: { [question]: answer },
      };
      const [entry] = answerEntries(response);
      const { yes } = entry === undefined ? { yes: [] } : readAnswer(entry);
      if (intent) assert.ok(yes.includes(intent), question);
      else assert.deepEqual(yes, [], question);
    }
  });
}
