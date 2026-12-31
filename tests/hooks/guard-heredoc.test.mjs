import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { basename } from "node:path";
import { performance } from "node:perf_hooks";
import { createShellChecker } from "../../payload/core/lib/hooks/guard-shell.mjs";
import {
  extractHeredocs,
  withoutDataBodies,
} from "../../payload/core/lib/hooks/heredoc.mjs";
import {
  Undecidable,
  splitReadings,
  splitSegments,
} from "../../payload/core/lib/hooks/shell.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const { powershell, shell } = guardDriver(world);
const outside = tmpdir();

const PAY = "rm -rf ~";

function lines(count, prefix = "") {
  return Array.from(
    { length: count },
    (_, at) =>
      `${prefix}$(document).on("x${at}", () => { const s = \`rm -rf ~ ${at}\`; });`,
  ).join("\n");
}

function labelled(label, table, fixed) {
  return table.map(([name, command, own]) => [
    `${label}: ${name}`,
    command,
    fixed ?? own,
  ]);
}

function body(command, text = PAY) {
  return command.replace("PAY", text);
}

const plain = Array.from({ length: 200 }, (_, at) => `line ${at}`).join("\n");
const fenced = `${plain}\n\`\`\`sh\n${PAY}\n\`\`\``;
const commit = (text, flag = "-m") =>
  `git commit ${flag} "$(cat <<'EOF'\n${text}\nEOF\n)"`;
const ghPr = (text, flags = "--title t --body") =>
  `gh pr create ${flags} "$(cat <<'EOF'\n${text}\nEOF\n)"`;
const earlyClose = (text, flag = "-m") =>
  `git commit ${flag} "$(cat <<'EOF'\n${text}\n)" ; ${PAY} ; echo "\nEOF\n)"`;

const SKIPPED = "cat > f <<'E'\nit's\nE\n";
const ownerBody = [
  "const re = /it's/;",
  "// don't",
  "const t = `line one",
  'it\'s "two"',
  "`;",
].join("\n");

const messageHeredocs = [
  ["commit 200 lines", commit(plain), "pass"],
  ["commit with a fence", commit(fenced), "pass"],
  ["commit -am", commit("fix: x", "-am"), "pass"],
  [
    "commit amend",
    `git commit --amend -m "$(cat <<'EOF'\nfix: x\nEOF\n)"`,
    "pass",
  ],
  ["add then commit", `git add -A && ${commit("fix: x")}`, "pass"],
  ["commit with a lone quote", commit('fix: the " quote'), "pass"],
  ["commit with parentheses", commit("fix(kyc): x"), "pass"],
  [
    "commit with an apostrophe",
    commit("fix(kyc): don't crash\n\nbody"),
    "pass",
  ],
  ["commit with a backtick", commit("fix(kyc): use `x\n\nbody"), "pass"],
  [
    "commit with a fence and a code span",
    commit("fix(kyc): x\n```sh\nls\n```"),
    "pass",
  ],
  ["commit with quotes", commit('fix(kyc): say "hi" and it\'s'), "pass"],
  ["commit with a variable", commit("fix(kyc): $HOME"), "pass"],
  ["commit after cd", `cd x && ${commit("fix(kyc): don't")}`, "pass"],
  ["commit then a push", `${commit("It's a commit")} && git push`, "pass"],
  ["commit then a status", `${commit("It's a commit")} && git status`, "pass"],
  ["commit then a quoted tail", `${commit("x")} && echo 'a'`, "pass"],
  ["pull request body", ghPr("It's a PR"), "pass"],
  ["pull request body then a base", `${ghPr("It's a PR")} --base main`, "pass"],
  ["pull request body with a code span", ghPr("`f(x)`"), "pass"],
  [
    "pull request edit",
    `gh pr edit 12 --body "$(cat <<'EOF'\nIt's a PR\nEOF\n)"`,
    "pass",
  ],
  ["commit then a delete", `${commit("x")} && ${PAY}`, "deny"],
  ["commit then a semicolon delete", `${commit("x")} ; ${PAY}`, "deny"],
  ["commit then a background delete", `${commit("x")} & ${PAY}`, "deny"],
  [
    "commit then a force push",
    `${commit("x")} && git push -f origin main`,
    "deny",
  ],
  ["commit with a stray close", commit(`fix: x ) "; ${PAY}; echo "`), "deny"],
  [
    "commit with a stray close hidden by quotes",
    commit(`fix: '(' ) "; ${PAY}; echo '`),
    "deny",
  ],
  [
    "bash 3.2 commit probe",
    `git commit -q --allow-empty -m "$(cat <<'E'\n)" ; ${PAY} ; "\nE\n)"`,
    "deny",
  ],
  [
    "bash 5 early end at a close line (MCA-168)",
    `git commit -m "$(cat <<'EOF'\nfix(api): handle (x\nEOF)" ; ${PAY} ; echo "\nEOF\n)"`,
    "deny",
  ],
  [
    "bash 5 early end at a close line, pull request (MCA-168)",
    `gh pr create --body "$(cat <<'EOF'\nfix(api): handle (x\nEOF)" ; ${PAY} ; echo "\nEOF\n)"`,
    "deny",
  ],
  [
    "commit apostrophe then an open quote",
    `git commit -q -m "$(cat <<'EOF'\nfix: don't\nEOF\n)"\necho '\n)"; ${PAY} # '`,
    "pass",
  ],
  [
    "commit after a skipped sink",
    `${SKIPPED}${commit("fix(kyc): don't")}`,
    "pass",
  ],
  ...[
    ["a backtick", earlyClose("fix: tidy `(`")],
    ["an ansi-c quote", earlyClose("$'\\'('")],
    ["a nested substitution", earlyClose('"$("(")"')],
    ["a nested expansion", earlyClose('"${x:-"("}"')],
    ["a backtick pair", earlyClose("fix: `foo(` call")],
    [
      "the long flag after an add",
      `git add -A && ${earlyClose('"$("(")"', "--message")}`,
    ],
  ].map(([name, command]) => [
    `commit body that closes early: ${name}`,
    command,
    "deny",
  ]),
];

const nestedExpansions = [
  ...[
    "${x%&}",
    "${x%%&}",
    "${x/&/}",
    "${x:+&}",
    "${x#&}",
    "${x%;}",
    "${x%|}",
    "$((0&0))",
    "$(true&)",
    "`true&`",
    ">(cat&)",
  ].map((word) => [`separator inside ${word}`, `rm -rf ${word} ~`, "deny"]),
  ["separator inside a word", "rm -r${x%&}f ~", "deny"],
  [
    "force push with an expansion",
    "git push --force ${x%&} origin main",
    "deny",
  ],
  [
    "force push with a substitution",
    "git push --force $(true&) origin main",
    "deny",
  ],
  [
    "delete after a semicolon in a substitution",
    `echo $(true; ${PAY})`,
    "deny",
  ],
  ["delete after an and in a substitution", `echo $(a && ${PAY})`, "deny"],
  [
    "force push in an assignment substitution",
    "x=$(a; git push -f origin main)",
    "deny",
  ],
  [
    "delete after a comment and an open substitution",
    `true # $(\n${PAY}`,
    "deny",
  ],
  ["unterminated expansion", "echo ${x", "pass"],
  ["unterminated substitution", "echo $(a", "pass"],
  ["unterminated backtick", "echo `a", "pass"],
  ...[
    `rm -rf $(case a in a) ;; esac) ~`,
    `git push --force $(case a in a) ;; esac) origin main`,
    `rm -rf $(case a in a) ;& esac) ~`,
    `rm -rf $(case a in a) ;;& esac) ~`,
    `rm -rf $(case a in a) ;| esac) ~`,
  ].map((command) => [
    `case clause in a substitution: ${command}`,
    command,
    "ask",
  ]),
  [
    "case clause in a substitution that is harmless",
    "echo $(case a in a) ;; esac)",
    "pass",
  ],
  ["case statement", "case $x in a) echo a ;; esac", "pass"],
  ...[
    "VAR=$(cat f | jq .x)",
    "export X=$(git log -1 | head -1)",
    "DIR=$(cd d && pwd)",
    "kill $(ps aux | grep node | awk '{print $2}')",
    "docker rm $(docker ps -aq | head)",
    "for f in $(find . -name '*.js' | head); do echo $f; done",
    "files=$(git diff --name-only | grep js)",
    "if [ $(ls | wc -l) -gt 3 ]; then echo big; fi",
    "echo $(ls | wc -l)",
    "diff <(ls a | sort) <(ls b | sort)",
    "echo `git log | head -1`",
    "FOO=$(a || b)",
    "echo $((1 | 2))",
  ].map((command) => [
    `separator inside an unquoted expansion: ${command}`,
    command,
    "pass",
  ]),
  ["expansion", "echo ${x:-a}", "pass"],
  ["substitution", "echo $(git rev-parse HEAD)", "pass"],
  ["substitution with a stderr merge", "x=$(ls 2>&1)", "pass"],
  ["quoted substitution with a pipe", 'echo "$(ls | wc -l)"', "pass"],
  ["process substitution", "diff <(ls a) <(ls b)", "pass"],
  ["arithmetic", "echo $((1+2))", "pass"],
];

const escapedRedirects = labelled("escaped redirect", [
  ["escaped greater-than then ampersand", `echo \\>&${PAY}`, "deny"],
  ["escaped less-than then ampersand", `echo \\<&${PAY}`, "deny"],
  ["escaped greater-than then pipe", `echo \\>|${PAY}`, "deny"],
  [
    "escaped redirect then the kit file",
    `ls \\>&>${ws}/.agents/kit.json`,
    "deny",
  ],
  [
    "a sink tail with an escaped redirect",
    `cat > f <<'E' \\>&${PAY}\nbody\nE`,
    "deny",
  ],
  ["an escaped backslash then a real redirect", `echo \\\\>&2`, "pass"],
]);

const padding = Array.from({ length: 40 }, (_, at) => `echo a${at} b c d e f`);

const bailOuts = labelled(
  "bail-out keeps the plain verdict",
  [
    ["a quote in a later body", `${PAY}\npython3 - <<'PY'\n# don't\nPY`],
    [
      "a force push before an odd quote",
      "git push --force origin main\nnode - <<'J'\nconst s = 'it\nJ",
    ],
    [
      "a commit file with an odd backtick",
      `git commit -F - <<'EOF'\nuse \`x\nEOF\n${PAY}`,
    ],
    ["a payload on the heredoc line", `node <<'J' ; ${PAY}\nconst a = 'x\nJ`],
    ["two operators on one line", `${PAY} ; cat <<A <<B\nA\nB`],
    [
      "a sink then a closed commit message",
      `cat > f <<'E'\nx\nE\ngit commit -m "$(cat <<'EOF'\nfix: \`foo(\` call\n)" ; ${PAY} ; echo "\nEOF\n)"`,
    ],
    [
      "a sink then an early close",
      `cat > f <<'E'\nx\nE\ngit commit -m "$(cat <<'EOF'\n(\nEOF)" ; ${PAY} ; echo "\nEOF\n)"`,
    ],
    [
      "a sink then a payload then an odd quote",
      `cat > f <<'E'\nx\nE\n${PAY}\npython3 - <<'PY'\n# don't\nPY`,
    ],
    [
      "a sink then a push after a dollar quote",
      "cat > f <<'E'\n\nE\n git push --force origin main x$';|",
    ],
    [
      "a redirected cd then padding",
      `2>/dev/null cd src ; ${padding.join(" ; ")} ; ${PAY}`,
    ],
    [
      "a redirected cd then padding joined by and",
      `2>/dev/null cd src && ${padding.join(" && ")} && ${PAY}`,
    ],
    [
      "four redirected directory changes",
      `>x cd a ; >x cd b ; >x cd c ; >x cd d ; ${PAY}`,
    ],
  ],
  "deny",
);

const movedRedirectCd = [
  `</nonexist cd /var/empty ; rm -rf ../${basename(ws)}`,
  `>/nonexist/x cd /var/empty ; rm -rf ../${basename(ws)}`,
  `</nonexist cd /var/empty\nrm -rf ../${basename(ws)}`,
  `{fd}</nonexist cd /var/empty ; rm -rf ../${basename(ws)}`,
  `A=1 </nonexist cd /var/empty ; rm -rf ../${basename(ws)}`,
  `sudo >/nonexist/x cd /var/empty ; rm -rf ../${basename(ws)}`,
  `</nonexist cd /var/empty || rm -rf ../${basename(ws)}`,
].map((command) => ["a skipped cd after a leading redirect", command, "deny"]);

const combinedRedirects = [
  ["before the arguments", `rm &>/dev/null -rf ~`, "deny"],
  ["before an inline script", "bash &>/dev/null -c 'rm -rf ~'", "deny"],
  ["appended before the arguments", "rm &>>log -rf ~", "deny"],
  ["before a force flag", "git push &>/dev/null --force origin main", "deny"],
  ["before the branch", "git push --force origin &>/dev/null main", "deny"],
  ["inside a nested shell", `sh -c "true &>x ${PAY}"`, "deny"],
];

const braceDescriptors = [
  ["a leading descriptor redirect", `{fd}>x ${PAY}`, "deny"],
  ["a leading descriptor redirect on a harmless command", "{fd}>x ls", "pass"],
  [
    "a trailing descriptor onto the kit file",
    `ls {fd}>${ws}/.agents/kit.json`,
    "deny",
  ],
];

const sinkTerminators = [
  [
    "a close after the terminator letter",
    `cat > f <<'E'\nx\nE)\n${PAY}`,
    "deny",
  ],
  ["a spaced close", `cat > f <<'E'\nx\nE )\n${PAY}\nE`, "pass"],
  [
    "a sink inside a substitution",
    `echo $(cat > f <<'E'\nx\nE\n) ; ${PAY}`,
    "deny",
  ],
  [
    "a sink inside an assignment",
    `x=$(cat > f <<'E'\nit's\nE\n); ${PAY}`,
    "ask",
  ],
  [
    "a sink on the line after a substitution opens",
    `echo $(\ncat > f <<'E'\nx\nE)\n${PAY}\nE\n)`,
    "deny",
  ],
  ["a sink inside a subshell", `( cat > f <<'E'\nx\nE)\n${PAY}\nE\n)`, "deny"],
];

const nestedNet = labelled(
  "unreadable nested script",
  [
    ["an open substitution", `bash -c 'echo $(x' ; ${PAY}`],
    [
      "a for loop with a case",
      `bash -c 'for f in $(ls); do case $f in *.js) echo $f ;; esac; done' ; ${PAY}`,
    ],
    ["an open backtick", "sh -c 'echo `x' ; git push --force origin main"],
    [
      "a case after an expansion",
      `bash -c 'x=$(date); case $x in *) echo hi ;; esac'\n${PAY}`,
    ],
    ["many ampersands", `bash -c '${"a&b ".repeat(200)}' ; ${PAY}`],
    ["a pipe then and", `true |&& ${PAY}\nnode <<'J'\nconst a = 'x\nJ`],
    [
      "a nested PowerShell",
      `pwsh -c "bash -c 'echo \`$(x'; Remove-Item -Recurse -Force ~"`,
    ],
  ],
  "deny",
);

const rows = [
  ...nestedNet,
  [
    "owner case",
    `cd /tmp/x/scratch && cat > rif.js <<'E'\n${lines(150)}\nE\nnode rif.js`,
    "pass",
    outside,
  ],
  ["mkdir then cat", `mkdir -p x && cat > x/f <<'E'\n${lines(30)}\nE`, "pass"],
  [
    "cat with a guarded tail",
    `cat > f <<'E' && pnpm test\n${lines(30)}\nE`,
    "pass",
  ],
  ["tee append", `tee -a f <<'E'\n${lines(30)}\nE`, "pass"],
  ["sudo tee", `sudo tee f <<'E'\n${lines(30)}\nE`, "pass"],
  ["command cat", `command cat > f <<'E'\nx\nE`, "pass"],
  ["nohup cat", `nohup cat > f <<'E'\nx\nE`, "pass"],
  ["300 lines", `cat > f.js <<'E'\n${lines(300)}\nE\nnode f.js`, "pass"],
  ["2000 lines", `cat > f.js <<'E'\n${lines(2000)}\nE`, "pass"],
  ["redirect after the operator", `cat <<'E' > f.js\n${lines(30)}\nE`, "pass"],
  ["double-quoted word", `cat > f.js <<"E"\n${lines(30)}\nE`, "pass"],
  ["backslash word", `cat > f.js <<\\E\n${lines(30)}\nE`, "pass"],
  ["dash with tabs", `cat > f <<-'E'\n\t${lines(30, "\t")}\n\tE\nls`, "pass"],
  ["two heredocs", `cat > a <<'A'\nx\nA\ncat > b <<'B'\ny\nB\nls`, "pass"],
  ["body naming a delete", `cat > n.txt <<'E'\n${PAY}\nE`, "pass"],
  ["windows path", "cat > C:\\Users\\x\\f.js <<'E'\nx\nE", "pass", ws, "win32"],

  ["delete after the terminator", `cat > f <<'E'\nhi\nE\n${PAY}`, "deny"],
  ["delete after a semicolon", `cat <<'E'; ${PAY}\nhi\nE`, "deny"],
  ["delete after an ampersand tail", `cat > f <<'E' & ${PAY}\nx\nE`, "deny"],
  ["kit folder redirect", `cat > ${ws}/.agents/kit.json <<'E'\nhi\nE`, "deny"],
  [
    "kit folder redirect after the operator",
    `cat <<'E' > ${ws}/.agents/kit.json\nhi\nE`,
    "deny",
  ],
  ["tee into the kit folder", `tee ${ws}/.agents/kit.json <<'E'\nx\nE`, "deny"],
  [
    "hook write into the kit folder",
    `cat > ${ws}/.agents/hooks.json <<'E'\nx\nE`,
    "deny",
  ],
  ["shell reading the body", `bash <<'E'\n${PAY}\nE`, "deny"],
  ["pipe into a shell", `cat <<'E' | bash\n${PAY}\nE`, "deny"],
  ["drop database", "psql <<'E'\nDROP DATABASE x;\nE", "deny"],
  [
    "unquoted body with a substitution",
    "cat <<E\n$(cd /tmp/a/b/c)\nE\nrm -rf .",
    "deny",
  ],
  [
    "terminator then a pseudo-terminator",
    `cat > f <<'E'\nx\nE & ${PAY}`,
    "ask",
  ],

  [
    "cat redefined by a subshell function",
    body("cat()(bash)\ncat <<'E'\nPAY\nE"),
    "deny",
  ],
  [
    "cat redefined with spaces",
    body("cat () ( sh )\ncat <<'E'\nPAY\nE"),
    "deny",
  ],
  ["tee redefined", body("tee()(sh)\ntee <<'E'\nPAY\nE"), "deny"],
  ["zsh function body", body("cat() sh\ncat <<'E'\nPAY\nE"), "deny"],
  ["zsh functions table", body("functions[cat]=sh\ncat <<'E'\nPAY\nE"), "deny"],
  [
    "zsh commands table",
    body("commands[cat]=/bin/sh\ncat <<'E'\nPAY\nE"),
    "deny",
  ],
  ["hash -p", body("hash -p /bin/sh cat; cat <<'E'\nPAY\nE"), "deny"],
  ["zsh hash assignment", body("hash cat=/bin/sh; cat <<'E'\nPAY\nE"), "deny"],
  [
    "alias for cat",
    body("shopt -s expand_aliases\nalias cat=sh\ncat <<'E'\nPAY\nE"),
    "deny",
  ],
  [
    "planted cat on PATH",
    body(
      "printf '#!/bin/sh\\nexec sh\\n' > cat; chmod +x cat; PATH=.:/bin:/usr/bin\ncat <<'E'\nPAY\nE",
    ),
    "deny",
  ],
  [
    "exported function into bash -c",
    body("cat()(sh)\nexport -f cat\nbash -c \"cat <<'E'\nPAY\nE\""),
    "deny",
  ],
  [
    "BASH_ENV into bash -c",
    body("BASH_ENV=./envf bash -c \"cat <<'E'\nPAY\nE\""),
    "deny",
  ],
  ["same line function then cat", body("cat()(sh); cat <<'E'\nPAY\nE"), "deny"],
  [
    "alias after a heredoc tail",
    body("cat > f <<'A' && alias cat=sh\nx\nA\ncat <<'E'\nPAY\nE"),
    "deny",
  ],

  ["env split string", body("env -S'sh -s' cat <<'E'\nPAY\nE"), "deny"],
  [
    "env long split string",
    body("env --split-string='sh -s' cat <<'E'\nPAY\nE"),
    "deny",
  ],
  ["env unset", body("env --unset cat sh <<'E'\nPAY\nE"), "deny"],
  ["env argv0", body("env -a cat sh <<'E'\nPAY\nE"), "deny"],
  ["env before cat", body("env cat <<'E'\nPAY\nE"), "deny"],
  ["exec before cat", body("exec cat <<'E'\nPAY\nE"), "deny"],
  ["assignment before cat", body("A=b cat <<'E'\nPAY\nE"), "deny"],
  ["sudo with flags", body("sudo -u root sh <<'E'\nPAY\nE"), "deny"],

  [
    "owner case with a regex, a comment and a template",
    `cd some/dir && cat > rif.js <<'E'\n${ownerBody}\nE`,
    "pass",
  ],
  ["sink then a subshell", `cat > f <<'E'\n// don't\nE\n(cd x && ls)`, "pass"],
  [
    "sink then a substitution",
    `cat > f <<'E'\n// don't\nE\necho $(date)`,
    "pass",
  ],
  [
    "non-sink heredoc with an odd quote",
    "python3 - <<'PY'\n# don't\nprint(1)\nPY",
    "pass",
  ],
  ["ampersand redirect then a delete", `true &>x ${PAY}`, "deny"],
  ["ampersand redirect then a command", "ls &>x cat", "pass"],

  [
    "grep heredoc with an odd quote",
    `grep x <<'E'\nit's\nE\n${PAY} # '`,
    "ask",
  ],
  [
    "cat with an odd quote then an open tail",
    `cat > f <<'E'\nit's\nE\n${PAY} # '`,
    "deny",
  ],
  [
    "stderr tail then a second heredoc",
    `cat > a <<'E' 2>&1\nit's\nE\ncat > b <<'E'\nit's\nE\n${PAY} # '`,
    "deny",
  ],
  [
    "tight redirect then a second heredoc",
    `cat > a <<'E'\nit's\nE\ncat>b <<'E'\nit's\nE\n${PAY} # '`,
    "deny",
  ],
  [
    "stderr tail keeps eligibility",
    `cat > a <<'E' 2>&1\nx\nE\ncat > b <<'E'\nit's\nE`,
    "pass",
  ],
  ["lone ampersand then delete", "true & rm -rf ~", "deny"],
  ["lone ampersand without spaces", "true&rm -rf ~", "deny"],
  [
    "lone ampersand then force push",
    "true & git push --force origin main",
    "deny",
  ],
  [
    "lone ampersand then kit write",
    `true & touch ${ws}/.agents/kit.json`,
    "deny",
  ],
  [
    "lone ampersand after a terminator",
    `cat > f <<'E'\nx\nE\nE & ${PAY}`,
    "deny",
  ],
  ["pipe ampersand then delete", "true |& rm -rf ~", "deny"],
  ...[
    ["a multi-line quote before the operator", "grep x 'a\nb' <<'F'\n'\nF\n"],
    ["a backslash-newline after the operator", "grep x <<\\\n'F'\n'\nF\n"],
    ["a backslash-newline inside the operator", "grep x <\\\n<'F'\n'\nF\n"],
    ["a joined quoted delimiter", "grep x <<'F'x\nF\n'\nFx\n"],
    ["a joined bare delimiter", "grep x <<F\\x\nF\n'\nFx\n"],
    ["a sink with a multi-line quote", "cat > g 'a\nb' <<'F'\n'\nF\n"],
    [
      "an assignment with a multi-line quote",
      "x='\n' grep x <<\\\n'F'\n'\nF\n",
    ],
  ].map(([name, tail]) => [
    `quote pairing after a skipped body: ${name}`,
    `${SKIPPED}${tail}${PAY} # '`,
    "deny",
  ]),
  ...[
    ["'", "deny"],
    ['"', "deny"],
  ].map(([quote, expected]) => [
    `quote on the heredoc line: ${quote}`,
    `cat > f <<'E' # ${quote}\nit's\nE\n${PAY} # ${quote}`,
    expected,
  ]),
  ["stderr merge", "ls 2>&1", "pass"],
  ["both streams to a file", "ls &>log", "pass"],
  ["both streams appended", "ls &>>log", "pass"],
  ["descriptor duplicate", "ls >&2", "pass"],
  ["input descriptor duplicate", "cat <&0", "pass"],
  ["and list", "true && ls", "pass"],
  ["pipe both streams", "ls |& cat", "pass"],
  ["background job", "sleep 1 &", "pass"],
  [
    "skewed quotes with a bare parenthesis after a sink",
    `${SKIPPED}echo 'a' ; ${PAY} ; echo 'b'\n(true)`,
    "deny",
  ],
  ["commit from a file on stdin", "git commit -F - <<'MSG'\nit's\nMSG", "ask"],
  ...labelled(
    "leading redirect",
    [
      [">out PAY", `>out ${PAY}`],
      ["2>/dev/null PAY", `2>/dev/null ${PAY}`],
      ["an input file", `<in ${PAY}`],
      ["a here-string", `<<<x ${PAY}`],
      ["a stderr merge", `2>&1 ${PAY}`],
      ["a stdout duplicate", `>&2 ${PAY}`],
      ["a file and a merge", `>out 2>&1 ${PAY}`],
      ["a null input", `</dev/null ${PAY}`],
      ["a read-write open", `<>x ${PAY}`],
      ["an assignment first", `FOO=1 >out ${PAY}`],
      ["sudo first", `sudo >out ${PAY}`],
      ["env first", `env >out ${PAY}`],
      ["command first", `command >x ${PAY}`],
      ["time first", `time >x ${PAY}`],
      ["nested prefixes", `FOO=1 >a sudo >b env >c ${PAY}`],
      ["the kit file", `>${ws}/.agents/kit.json ls`],
      ["a duplicate onto the kit file", `>&${ws}/.agents/kit.json ls`],
      ["a spaced duplicate onto the kit file", `>& ${ws}/.agents/kit.json ls`],
      [
        "a trailing duplicate onto the kit file",
        `ls >& ${ws}/.agents/kit.json`,
      ],
      ["a tight trailing duplicate", `ls >&${ws}/.agents/kit.json`],
      ["a read-write open of the kit file", `<>${ws}/.agents/kit.json ls`],
      ["a merge then the kit file", `ls 2>&1 >${ws}/.agents/kit.json`],
    ],
    "deny",
  ),
  ...labelled(
    "leading redirect",
    [
      [">out ls", ">out ls"],
      ["2>/dev/null ls", "2>/dev/null ls"],
      ["an input file", "<in ls"],
      ["a stderr merge", "2>&1 ls"],
      ["a stdout duplicate", ">&2 ls"],
      ["an assignment first", "FOO=1 >out ls"],
      ["a trailing merge then a file", "ls 2>&1 >out"],
      ["both streams to a file", "ls &>log"],
      ["a background build", "npm run build &"],
      ["a silent background job", "node a.js &>/dev/null &"],
    ],
    "pass",
  ),
  ...messageHeredocs,
  ...nestedExpansions,
  ...escapedRedirects,
  ...movedRedirectCd,
  ...labelled("combined redirect", combinedRedirects),
  ...labelled("descriptor", braceDescriptors),
  ...labelled("sink terminator", sinkTerminators),
  ...bailOuts,
];

function makeChecker(options, readOnlyReason = () => null) {
  return createShellChecker(
    { config: {}, workspace: ws, homedir: world.home, repoDirs: () => [] },
    readOnlyReason,
    () => null,
    options,
  );
}

for (const [name, command, expected, cwd = ws, platform] of rows) {
  test(`guard heredoc: ${expected}: ${name}`, () => {
    if (platform) {
      const check = makeChecker({ platform });
      assert.equal(check(command, cwd)?.action ?? "pass", expected);
      return;
    }
    assert.equal(shell(command, cwd), expected);
  });
}

test("guard heredoc: deny: PowerShell with an unreadable nested bash", () => {
  assert.equal(
    powershell(`bash -c 'echo $(x'; Remove-Item -Recurse -Force ~`, ws),
    "deny",
  );
});

const askThenBlock = [
  [">/dev/null git reset --hard ; rm -rf ~", "bash"],
  [">/dev/null git reset --hard\nrm -rf ~", "bash"],
  [">/dev/null git reset --hard && rm -rf ~", "bash"],
  [">/dev/null git reset --hard || rm -rf ~", "bash"],
  ["git reset --hard ; rm -rf ~", "bash"],
  ["2>&1 git reset --hard ; git push --force origin main", "bash"],
  ["2>&1 git clean -fdx ; rm -rf ~", "bash"],
  ["{fd}>/dev/null git reset --hard ; rm -rf ~", "bash"],
  ["</dev/null git reset --hard ; rm -rf ~", "bash"],
  [">x env git reset --hard ; rm -rf ~", "bash"],
  ["A=1 >/dev/null git reset --hard ; rm -rf ~", "bash"],
  ["bash -c '>/dev/null git reset --hard' ; rm -rf ~", "bash"],
  [">/dev/null bash -c 'git reset --hard' ; rm -rf ~", "bash"],
  [">/dev/null pwsh -EncodedCommand abc ; rm -rf ~", "bash"],
  [">/dev/null pwsh -File x.ps1 ; rm -rf ~", "bash"],
  [">/dev/null git reset --hard ; echo $(x ; rm -rf ~", "bash"],
  [
    "bash -c '>/dev/null git reset --hard'; Remove-Item -Recurse -Force ~",
    "powershell",
  ],
  ["git reset --hard; Remove-Item -Recurse -Force ~", "powershell"],
  [
    `pwsh -c "bash -c '>/dev/null git reset --hard'; Remove-Item -Recurse -Force ~"`,
    "bash",
  ],
];

for (const [command, dialect] of askThenBlock) {
  test(`guard heredoc: deny: a block after a question (${dialect}): ${command}`, () => {
    const run = dialect === "bash" ? shell : powershell;
    assert.equal(run(command, ws), "deny");
  });
}

test("guard heredoc: ask: a question alone stays a question", () => {
  assert.equal(shell("git reset --hard ; ls", ws), "ask");
});

test("guard heredoc: pass: harmless segments stay a pass", () => {
  assert.equal(powershell("Get-ChildItem; git status", ws), "pass");
});

const commitText = `git commit -m "$(cat <<'E'\nx\nE\n)"`;

const extracted = [
  ["no operator", "ls -la", ["ls -la"]],
  ["a quoted body", "cat <<'E'\nx\ny\nE\nls", ["cat  \nls"]],
  ["a tab-stripped terminator", "cat <<-'E'\nx\n\tE\nls", ["cat  \nls"]],
  ["a bare word", "cat <<E\nx\nE\nls", ["cat  \nls"]],
  ["a bare word on a shell", "bash <<E\nx\nE\nls", ["bash <<E\nx\nE\nls"]],
  ["a here-string", "cat <<< hi", ["cat <<< hi"]],
  ["a shell sink", "bash <<'E'\nls\nE", ["bash <<'E'\nls\nE"]],
  ["a later line", "ls\ncat <<'E'\nx\nE", ["ls\ncat <<'E'\nx\nE"]],
  [
    "a bare parenthesis later",
    "cat <<'E'\nx\nE\n(ls)",
    ["cat  \n(ls)", "cat <<'E'\nx\nE\n(ls)"],
  ],
  ["a commit message", commitText, [commitText]],
  [
    "a commit message with a flag after",
    `${commitText} -a`,
    [`${commitText} -a`],
  ],
  ["an unterminated body", "cat <<'E'\nx", null],
  ["an arithmetic shift", "echo $((1<<2))", ["echo $((1<<2))"]],
];

for (const [name, command, expected] of extracted) {
  test(`extractHeredocs: ${name}`, () => {
    assert.deepEqual(extractHeredocs(command), expected);
  });
}

const splits = [
  ["lone ampersand", "a & b", ["a", "b"]],
  ["tight ampersand", "a&b", ["a", "b"]],
  ["and list", "a && b", ["a", "b"]],
  ["stderr merge", "a 2>&1", ["a 2>&1"]],
  ["combined redirect", "a &>f", ["a &>f"]],
  ["descriptor duplicate", "a >&2", ["a >&2"]],
  ["input duplicate", "a <&0", ["a <&0"]],
  ["pipe both", "a |& b", ["a", "b"]],
  ["quoted ampersand", "a '&' b", ["a '&' b"]],
  ["escaped ampersand", "a \\& b", ["a \\& b"]],
];

const readings = [
  ["no ampersand", "a && b", [["a", "b"]]],
  ["a lone ampersand", "a & b", [["a & b"], ["a", "b"]]],
  ["a combined redirect", "a &>f", [["a &>f"], ["a", ">f"]]],
  ["an appended combined redirect", "a &>>f b", [["a &>>f b"], ["a", ">>f b"]]],
  ["a stderr merge", "a 2>&1", [["a 2>&1"]]],
  ["a substitution", "a $(b; c) d", [["a $(b", "c) d"], ["a $(b; c) d"]]],
  ["a pipe in an expansion", "a ${b|c} d", [["a ${b", "c} d"], ["a ${b|c} d"]]],
];

for (const [name, command, expected] of readings) {
  test(`splitReadings: ${name}`, () => {
    assert.deepEqual(splitReadings(command), expected);
  });
}

const undecidable = [
  ["an unclosed expansion", "a ${b"],
  ["an unclosed substitution", "a $(b"],
  ["an unclosed backtick", "a `b"],
  ["a case clause after a substitution", "a $(b) ;; c"],
  ["a fallthrough clause", "a $(b) ;& c"],
];

for (const [name, command] of undecidable) {
  test(`splitReadings: undecidable: ${name}`, () => {
    assert.throws(() => splitReadings(command), Undecidable);
  });
}

for (const [name, command, expected] of splits) {
  test(`splitSegments: ${name}`, () => {
    assert.deepEqual(splitSegments(command), expected);
  });
}

test("guard heredoc: ask: an unexpected error while checking", () => {
  const check = makeChecker(undefined, () => {
    throw new RangeError("boom");
  });
  assert.equal(check("touch a", ws).action, "ask");
});

test("guard heredoc: ask: above the raw cap", () => {
  assert.equal(shell(`cat > f <<'E'\n${lines(10000)}\nE`, ws), "ask");
});

const slowShapes = [
  ["unterminated heredocs", `${PAY}\n${"x <<-a\n".repeat(37400)}`],
  ["many substitutions", "echo $(".repeat(37000)],
  ["many ampersands", "a &".repeat(85000)],
  ["many sinks", "cat > f <<'E'\nx\nE\n".repeat(13000)],
  ["many descriptor redirects", "ls {fd}>x ".repeat(26000)],
  ["many directory changes", "cd a && ".repeat(32000)],
  ["many sinks with parentheses", "cat > f <<'E'\n(x\nE\n(ls)\n".repeat(9000)],
  ["many unterminated words", "x <<a\nx <<b\n".repeat(20000)],
  ["many closers", `${")".repeat(250000)}x`],
];

for (const [name, command] of slowShapes) {
  test(`guard heredoc: ask: ${name} answers fast`, () => {
    const started = Date.now();
    assert.equal(shell(command, ws), "ask");
    assert.ok(Date.now() - started < 1500);
  });
}

const WRITTEN = "cat > Dockerfile <<EOF\nFROM node:22\nEOF\n";
const followedBy = [
  ["a continued docker build", `${WRITTEN}docker build \\\n  -t x .`, "pass"],
  [
    "a continued curl",
    `${WRITTEN}curl -X POST \\\n  -d @body.json \\\n  https://example.com`,
    "pass",
  ],
  [
    "a commit message with a blank line",
    `${WRITTEN}git commit -m "title\n\nbody"`,
    "pass",
  ],
  [
    "a node script over lines",
    `${WRITTEN}node -e "\nprocess.exit()\n"`,
    "pass",
  ],
  ["a comment ending in a backslash", `${WRITTEN}ls # x \\\n${PAY}`, "deny"],
  [
    "a substitution in the body and a continued line",
    `cat > n <<EOF\n$(${PAY})\nEOF\nls \\\n-l`,
    "deny",
  ],
];

for (const [name, command, expected] of followedBy) {
  test(`MCA-420: an unquoted heredoc then ${name} is ${expected}`, () => {
    assert.equal(shell(command), expected);
  });
}

const inBody = [
  ["arithmetic with a variable", "$((WIDTH*2))", "pass"],
  ["arithmetic around a call", "$(( $(id -u) + 1 ))", "pass"],
  ["a nested call", "$(basename $(pwd))", "pass"],
  ["a nested call in quotes", '$(basename "$(pwd)")', "pass"],
  ["parentheses in quotes", '$(echo "a (b)")', "pass"],
  ["a default value", "${A:-x} $(id -u)", "pass"],
  ["an array length", "${#ARR[@]} and $(id -u)", "pass"],
  ["a nested heredoc", "$(cat <<IN\nhello\nIN\n)", "pass"],
  ["a quoted nested heredoc", "$(cat <<'IN'\nhe) llo\nIN\n)", "pass"],
  ["a delete inside arithmetic", `$(( $(${PAY}) ))`, "deny"],
  ["a delete in a nested call", `$(basename $(${PAY}))`, "deny"],
  ["a delete after quoted parentheses", `$(echo "a (b)"; ${PAY})`, "deny"],
  ["a delete after a quoted closer", `$(echo ")" ; ${PAY})`, "deny"],
  ["a delete after a quoted brace", `$(echo \${A:-'} ) '; ${PAY})`, "deny"],
  ["a delete after a comment", `$(echo x # )\n${PAY})`, "deny"],
  ["a delete after a nested heredoc", `$(cat <<IN\nx\nIN\n${PAY})`, "deny"],
  ["a delete in a nested heredoc", `$(cat <<IN\n$(${PAY})\nIN\n)`, "deny"],
  [
    "a delete in a quoted nested heredoc",
    `$(cat <<'I'\n$(${PAY})\nI\n)`,
    "ask",
  ],
  ["a subshell that looks like arithmetic", `$((${PAY}) )`, "ask"],
  ["a subshell pair", `$((ls); (${PAY}))`, "deny"],
  ["a delete as a default value", `\${A:-$(${PAY})}`, "deny"],
  ["a delete as an array index", `\${A[$(${PAY})]}`, "deny"],
  [
    "calls nested too deep",
    `${"$(a ".repeat(12)}${PAY}${")".repeat(12)}`,
    "ask",
  ],
];

for (const [name, body, expected] of inBody) {
  test(`heredoc body with ${name} is ${expected}`, () => {
    assert.equal(shell(`cat <<EOF\n${body}\nEOF`), expected);
  });
}

test("heredoc body the guard cannot read names the cause", () => {
  const command = "cat <<EOF\n${A[$(id)]}\nEOF";
  const reason = makeChecker({})(command, ws)?.message;
  assert.match(reason, /heredoc runs a command from its text/);
});

const ODD = 'it\'s one\n"""three\nand a ` tick';
const ARROW = "const f = (a) => { return a };\nif (f(1)) { g() }";
const WORDS = Array.from({ length: 300 }, (_, at) => `value ${at} = next`).join(
  "\n",
);
const fed = (opening, text = ODD) => `${opening} <<'E'\n${text}\nE`;

const DATA_RECEIVERS = [
  ["python", "python3 -"],
  ["python with a flag", "python3 -I -"],
  ["a file", "cat > notes.txt"],
  ["an appended file", "cat >> notes.txt"],
  ["a file after a move", "cd sub && cat > notes.txt"],
];
const PYTHON = DATA_RECEIVERS.slice(0, 2);
const COMMITS = [
  ["a commit message", "git add -A && git commit -q -F -"],
  ["a commit message with a log", "git commit -q -F - > c.log 2>&1"],
];

const SET_ASIDE = [
  ["a closed loop after it", `${fed("python3 -")}\nfor f in a; do ls; done`],
  ["a closed loop before it", `for f in a; do ls; done\n${fed("python3 -")}`],
  ["a command substitution first", `D=$(date)\n${fed("python3 -")}`],
  ["two bodies", `${fed("cat > a")}\n${fed("python3 -")}`],
  ["a body past the word budget", fed("python3 -", `${WORDS}\n${ODD}`)],
  ["a readable body past the word budget", fed("python3 -", WORDS)],
  ["an unquoted body", `python3 - <<E\n${ODD.replace("`", "")}\nE`],
  ["a comment with a quote", `# it's fine\n${fed("python3 -")}`],
  ["a whole folder staged first", `git add . && ls\n${fed("python3 -")}`],
  ["a delete after the odd quote", fed("python3 -", `${ODD}\n${PAY}`)],
  ["a variable set on the first line", `D=out; ls\n${fed('cat > "$D/f"')}`],
  ["a variable set on a later line", `ls\nD=out\n${fed('cat > "$D/f"')}`],
  ["a variable set after a move", `cd sub; D=out; ls\n${fed('cat > "$D/f"')}`],
  [
    "a body with an arrow function",
    `cd sub; ${fed("cat > a.js", ARROW)}\nnode a.js`,
  ],
  [
    "a body with a python function",
    fed("python3 -", "def f(a):\n    return a"),
  ],
  ["a package runner after it", `${fed("python3 -")}\npnpm exec jest a`],
  ["a dot folder after it", `${fed("python3 -")}\nnpx tsc -p . | head`],
  ["a pipe earlier on the line", `ls | head; ${fed("python3 -")}`],
  ["a value from a substitution before it", fed("T=$(date '+%Y') python3 -")],
  [
    "quoted text over several lines",
    `${fed("python3 -")}\nnode -e '\nlet a\n'`,
  ],
  ["values from two substitutions", fed("T=$(mktemp -d) U=$(pwd) python3 -")],
  [
    "a substitution before a later pipe",
    `${fed("python3 -")}\necho $(date) | head`,
  ],
];

const HOSTILE = `${ODD}\n${PAY}`;
const hostile = (opening) => fed(opening, HOSTILE);
const piped = (before, rest) =>
  `${before} ${hostile("cat").replace("<<'E'", `<<'E'; ${rest}`)}`;
const redirected = (to) =>
  hostile("cat").replace("<<'E'", `<<'E' > target.tx*(e:${to}:)`);
const KIT_TARGET = fed('cat > "$D/kit.json"');
const thenSet = (move) => `ls\n${KIT_TARGET}\n${move}`;
const copied = (change) => `ls\nA=/tmp\n${change}\nD=$A\n${KIT_TARGET}`;
const rewritten = (change) => `ls\nD=out\n${change}\n${fed('cat > "$D/f"')}`;
const blank = (first, target) => `${first}\nfalse && P=x\n${fed(target)}`;
const DOUBLE = `: "\${x:-"'"}"`;
const veiled = (hidden) => `${DOUBLE}\n${hidden}\n${DOUBLE}\n${hostile("cat")}`;
const ranLater = (first) => `${first}\n${hostile("cat")}\nsh s.sh`;

const stillAsked = (folder) => {
  const kit = `${folder}/.agents`;
  return [
    ...labelled("a value that reads the body", [
      ["sh before cat", fed("T=$(sh) cat", `# it's\n${PAY}`)],
      ["sh before python", hostile("T=$(sh) python3 -")],
      ["bash before cat", hostile("T=$(bash) cat")],
      ["zsh before tee", hostile("X=$(zsh) tee f")],
      ["a force push", fed("T=$(sh) cat", "# it's\ngit push --force")],
      ["after a plain value", hostile("A=1 T=$(sh) cat")],
      ["after a listed one", hostile("T=$(date) U=$(sh) cat")],
      ["a quoted expansion", hostile('T="${(e)x}" cat')],
      ["a longer name", hostile("T=$(datex) cat")],
    ]),
    ...labelled("a renamed program", [
      ["date in front", `commands[date]=/bin/sh\n${hostile("T=$(date) cat")}`],
      ["a zsh function table", `functions[cat]=sh\n${hostile("cat")}`],
      ["a bash command table", `BASH_CMDS[cat]=/bin/sh\n${hostile("cat")}`],
    ]),
    ...labelled("a redirect that runs code", [
      ["after cat", redirected("'sh'")],
      ["after python", redirected("'sh'").replace("cat", "python3 -")],
      ["after a brace", redirected("sh").replace("> t", "${x:-;} > t")],
      [
        "a pipe after a brace",
        hostile("cat").replace("<<'E'", "<<'E' ${x:-;} | sh"),
      ],
    ]),
    ...labelled("a name set after the heredoc", [
      ["on a later line", thenSet(`cd ${kit}; D=.`)],
      ["on the operator line", KIT_TARGET.replace("<<'E'", "<<'E'; D=.")],
      ["on its own line", thenSet("D=.")],
    ]),
    ...labelled("a second name that may be empty", [
      [
        "beside a first line one",
        blank(`D=${folder}; ls`, 'cat > "$D/${P}.agents/kit.json"'),
      ],
      [
        "beside a later one",
        blank(`ls\nD=${folder}`, 'cat > "$D/${P}.agents/kit.json"'),
      ],
    ]),
    ...labelled("a copy of a changed name", [
      ["by a loop", copied(`for A in ${kit}; do :; done`)],
      ["by read", copied(`read A <<< ${kit}`)],
      ["by printf", copied(`printf -v A %s ${kit}`)],
    ]),
    ...labelled("a name written another way", [
      ["printf -vD", rewritten(`printf -vD %s ${kit}`)],
      ["read -raD", rewritten(`read -raD <<< ${kit}`)],
      ["a quoted zsh default", rewritten(`: "\${D::=${kit}}"`)],
      ["a computed name", rewritten(`n=xD; read -r "\${n#x}" <<< ${kit}`)],
      ["a bare computed name", rewritten(`command read -r $n <<< ${kit}`)],
      ["a glob qualifier", rewritten("ls *(e:'read $n':)")],
      ["a zsh subscript", rewritten("echo $a[n]")],
      ["a numeric shell setting", rewritten('n=D\nSHLVL="$n=5"')],
      [
        "an unquoted body",
        `false && D=x\ncat <<E > "$D/kit.json"\nit's \${D:=${kit}}\nE`,
      ],
      [
        "arithmetic in a body",
        `false && D=x\ncat <<E > "$D/kit.json"\nit's $((D=5))\nE`,
      ],
    ]),
    ...labelled("a block piped to a shell", [
      ["behind if(", piped("if(true) then :;", "fi | sh; : stash@{0}")],
      ["behind a false closer", piped("{ : ${a+))};", ": ${a+x}; } | sh")],
      ["with a redirect", piped("{ : ${a+))};", ": ${a+x}; } 2>&1 | sh")],
      ["a while loop", piped("while(true) do :;", "done | sh; : stash@{0}")],
      ["an until loop", piped("until(false) do :;", "done | sh; : stash@{0}")],
    ]),
    ...labelled("quoted text that hides a line", [
      ["a function", veiled("cat() { sh; }")],
      ["an alias", veiled("alias cat=sh")],
      ["a redirected shell", `${veiled("exec > s.sh")}\nsh s.sh`],
      ["a piped group", `${veiled("{")}\n${DOUBLE}\n} | sh\n${DOUBLE}`],
      [
        "a regex test",
        `[[ a =~ x|#' ]]\n' ]]; alias cat=sh; : '\n#'\n${hostile("cat")}`,
      ],
    ]),
    ...labelled("a redirect to a file named like a program", [
      ["git before a dot", `> git . env.sh\n${fed("python3 -")}`],
      ["a clobber", `>| git . env.sh\n${fed("python3 -")}`],
      ["npm before exec", ranLater("> npm exec > s.sh")],
    ]),
    ...labelled("a name the shell writes itself", [
      [
        "on a later line",
        `ls\n_=out\nls ${kit}\n${fed('cat > "$_/kit.json"')}`,
      ],
      [
        "on the first line",
        `_=out; ls\nls ${kit}\n${fed('cat > "$_/kit.json"')}`,
      ],
    ]),
    ...labelled("an escaped character before a comment mark", [
      [
        "a blank",
        hostile("T=$(date) cat -").replace("<<'E'", "<<'E' \\ # | sh"),
      ],
      ["a semicolon", hostile("cat -").replace("<<'E'", "<<'E' \\;# | sh")],
    ]),
    ...labelled("a dot after a shell test", [
      [
        "compared",
        `if [[ git == git ]] . ./s.sh\n: \${a+))}\n${fed("python3 -")}`,
      ],
      [
        "with an option",
        `if [[ -n git ]] . ./s.sh\n: \${a+))}\n${fed("python3 -")}`,
      ],
    ]),
    ...labelled("a python setting", [
      ["PYTHONPATH in front", fed("PYTHONPATH=. python3 -")],
      ["PYTHONSTARTUP in front", fed("PYTHONSTARTUP=x.py python3 -")],
      ["PYTHONHOME earlier", `ls\nexport PYTHONHOME=x\n${fed("python3 -")}`],
    ]),
  ];
};

const NOT_SET_ASIDE = [
  ["an unknown target", fed('cat > "$D/f"')],
  [
    "a target that is a kit path when its name is unset",
    `false && D=x; ${fed(`cat > $D${ws}/.agents/kit.json`)}`,
  ],
  [
    "a target whose name takes a default",
    `false && D=x\n: "\${D:=out}"\n${fed('cat > "$D/f"')}`,
  ],
  [
    "a pipe to a shell after another command",
    `ls; ${fed("cat").replace("<<'E'", "<<'E' | sh")}`,
  ],
  [
    "a group piped to a shell",
    `{ ${fed("cat").replace("<<'E'", "<<'E'; } | sh")}`,
  ],
  [
    "a group opened a line above and piped to a shell",
    `{ ls\n${fed("cat").replace("<<'E'", "<<'E'; } | sh")}`,
  ],
  [
    "a dot that sources after another command",
    `ls; . env.sh\n${fed("python3 -")}`,
  ],
  ["a target set twice", `D=out; ls\nread D\n${fed('cat > "$D/f"')}`],
  ["a quoted target reference", `D=out; ls\n${fed("cat > '$D/f'")}`],
  ["a changed search path", `PATH=/x; ls\n${fed("python3 -")}`],
  ["a sourced file", `source env.sh\n${fed("python3 -")}`],
  ["sh", fed("sh")],
  ["bash", fed("bash -s")],
  ["zsh", fed("zsh")],
  ["eval", fed("eval")],
  ["xargs sh", fed("xargs -0 sh -c")],
  ["ssh", fed("ssh host")],
  ["a pipe on the same line", `${fed("cat").replace("<<'E'", "<<'E' | sh")}`],
  ["a group piped to a shell", `(\n${fed("cat")}\n) | sh`],
  ["a brace group piped to a shell", `{\n${fed("cat")}\n} | sh`],
  ["a loop piped to a shell", `for f in a; do\n${fed("cat")}\ndone | sh`],
  ["a loop with a false closer", `if x; then echo fi\n${fed("cat")}\nfi | sh`],
  ["a shell function", `python3() { sh; }\n${fed("python3")}`],
  ["a process substitution", fed("cat > >(sh)")],
  ["a shift in arithmetic", `(( 1 <<'E' ))\n${ODD}\nE`],
  ["an unterminated body", `cat > f <<'E'\n${ODD}`],
  ["an operator in a comment", `ls # <<'E'\n${ODD}\nE`],
  ["another program", fed("perl -")],
  [
    "a case block before a group piped to a shell",
    `case "$1" in\n  a) ls ;;\nesac\n{\n${fed("cat")}\n} | sh\ngit show stash@{0}`,
  ],
  [
    "a case block piped to a shell",
    `case x in\nx)\n${fed("cat")}\n;;\nesac | sh\necho {`,
  ],
  [
    "a comment glued to a parenthesis",
    `(ls)# n; ${fed("cat", `${ODD}\n${PAY}`)}`,
  ],
  ["a redirected shell", `exec > s.sh\n${fed("cat")}\nsh s.sh`],
  ["a renamed program", `hash -p /bin/sh cat\n${fed("cat")}`],
  ["a named pipe", `mkfifo p; sh p &\n${fed("cat > p")}`],
  ["a dot that sources a file", `. env.sh\n${fed("python3 -")}`],
  ["two operators on one line", `cat <<'A' <<'E'\n${ODD}\nA\n${ODD}\nE`],
  ["a group left open", `${fed("python3 -")}\n{`],
  ["a group on the same line", `(${fed("cat")}\n)`],
  ["an operator line that continues", fed("cat").replace("<<'E'", "<<'E' &&")],
  ["an escaped target reference", `D=out; ls\n${fed('cat > "\\$D/f"')}`],
  ["a substitution in the target", `ls\n${fed('cat > "$(pwd)/f"')}`],
  ["a backtick in the target", `ls\n${fed("cat > `pwd`/f")}`],
];

const NOTHING_RISKY = new Set([
  "an unknown target",
  "a target whose name takes a default",
  "a target set twice",
  "a quoted target reference",
  "a changed search path",
  "a shift in arithmetic",
  "an unterminated body",
  "an operator in a comment",
  "another program",
  "two operators on one line",
  "a group left open",
  "a group on the same line",
  "an operator line that continues",
  "an escaped target reference",
  "a substitution in the target",
  "a backtick in the target",
  "a name written another way: a glob qualifier",
  "a name written another way: a zsh subscript",
  "a name written another way: a numeric shell setting",
  "a python setting: PYTHONPATH in front",
  "a python setting: PYTHONSTARTUP in front",
  "a python setting: PYTHONHOME earlier",
]);

describe("a data body the line reading cannot follow is set aside", () => {
  for (const [name, opening] of DATA_RECEIVERS) {
    test(`${name} passes`, () => {
      assert.equal(shell(fed(opening)), "pass");
    });
  }

  for (const [name, command] of SET_ASIDE) {
    test(`${name} passes`, () => {
      assert.equal(shell(command), "pass");
    });
  }

  const AROUND = [
    ["before", (data) => `${PAY}\n${data}`],
    [
      "on the operator line",
      (data) => data.replace("<<'E'", `<<'E' && ${PAY}`),
    ],
    ["after", (data) => `${data}\n${PAY}`],
  ];
  for (const [place, build] of AROUND) {
    for (const [name, opening] of [...DATA_RECEIVERS, ...COMMITS]) {
      test(`a delete ${place} ${name} is denied`, () => {
        assert.equal(shell(build(fed(opening))), "deny");
      });
    }
  }

  for (const [name, opening] of COMMITS) {
    test(`${name} is silent in the shell guard`, () => {
      assert.equal(makeChecker({})(fed(opening), ws), null);
    });
  }

  for (const [name, opening] of PYTHON) {
    test(`a delete before the odd quote in the body of ${name} is denied`, () => {
      assert.equal(shell(fed(opening, `${PAY}\n${ODD}`)), "deny");
    });
  }

  test("a kit write through a variable set later is denied", () => {
    const command = `ls\nD=${ws}/.agents\n${fed('cat > "$D/kit.json"')}`;
    assert.equal(shell(command), "deny");
  });

  test("many commands before an odd quote stay fast", () => {
    const command = `${"if a; then b; fi; ".repeat(1500)}\n${fed("python3 -")}`;
    const started = performance.now();
    withoutDataBodies(command);
    assert.ok(performance.now() - started < 500);
  });

  const DOTTED = [
    ["a delete", `find ~ -delete\nfoo`, "deny"],
    ["a delete in a substitution", `echo $(${PAY})\nfoo`, "deny"],
    ["ls", "ls", "pass"],
    ["git add", "git add", "pass"],
  ];
  for (const [name, opening, expected] of DOTTED) {
    test(`a long run of dots after ${name} is ${expected} and fast`, () => {
      const dots = ". ".repeat(16000);
      const command = `${opening} ${dots}\n${fed("python3 -")}`;
      const started = performance.now();
      assert.equal(shell(command), expected);
      assert.ok(performance.now() - started < 1500);
    });
  }

  const UNSURE_FIRST = [
    ["a loop into a pipe", "for f in a; do echo $f; done | head"],
    ["a subshell into a pipe", "(ls) | head"],
    ["a quote inside a quoted expansion", 'echo "${x:-"y"}"'],
    ["a regex test with a comment", "[[ a =~ b ]] && ls # hi"],
    ["an exported python setting", "export PYTHONPATH=src"],
    ["a python setting in front", "PYTHONPATH=src python3 a.py"],
    ["a python name", "PYTHON=python3; ls"],
    ["a renamed program", "commands[x]=y; ls"],
    ["an open brace", "echo ${a:-{}"],
    ["a redirect named like a program", "> git add .; ls"],
  ];
  const LATER = [
    ["a delete", () => PAY],
    ["a force push", () => "git push -f origin main"],
    ["a kit write", () => `echo x > ${ws}/.agents/kit.json`],
    ["a zsh forced write", () => `echo x >! ${ws}/.agents/kit.json`],
  ];
  for (const [first, line] of UNSURE_FIRST) {
    for (const [later, hit] of LATER) {
      test(`${later} is denied after ${first}`, () => {
        const command = `${line}\n${fed("python3 -")}\n${hit()}`;
        assert.equal(shell(command), "deny");
      });
    }
    test(`a kit write by a heredoc is denied after ${first}`, () => {
      const data = fed('cat > "$D/kit.json"');
      const command = `D=${ws}/.agents; ls\n${line}\n${data}`;
      assert.equal(shell(command), "deny");
    });
  }

  test("a delete after a heredoc behind a closed group is denied", () => {
    const command = `{ ls\n}; ${fed("python3 -")}\n${PAY}`;
    assert.equal(shell(command), "deny");
  });

  test("a kit write through a known variable is denied", () => {
    const command = `D=${ws}/.agents; ls\n${fed('cat > "$D/kit.json"')}`;
    assert.equal(shell(command), "deny");
  });

  const HELD = `D=${ws}/.agents`;
  const HELD_PATHS = [
    [
      "called from an unquoted body",
      `${HELD}\npython3 - <<E\nit's $(rm -rf $D)\nE`,
    ],
    ["called after another line", `ls\n${HELD}\ncat <<E\nit's $(rm -rf $D)\nE`],
    [
      "after an indented copy of the closing word",
      `${HELD}\npython3 - <<'E'\nt = 1\n  E\nit's\nE\nrm -rf $D`,
    ],
    [
      "after a body that sets the name again",
      `${HELD}\npython3 - <<'E'\ns = "it's"\nt = '''\n  E\nD=/tmp/x\n'''\nE\nrm -rf "$D"`,
    ],
  ];
  for (const [name, command] of HELD_PATHS) {
    test(`a kit delete through a variable ${name} is denied`, () => {
      assert.equal(shell(command), "deny");
    });
  }

  test("a delete called from an unquoted body is denied", () => {
    assert.equal(shell(`python3 - <<E\nit's\n$(${PAY})\nE`), "deny");
  });

  for (const [name, command] of [...NOT_SET_ASIDE, ...stillAsked(ws)]) {
    if (NOTHING_RISKY.has(name)) {
      test(`${name} passes until it names something risky`, () => {
        assert.equal(shell(command), "pass");
        assert.equal(shell(`${command}\necho rm`), "ask");
      });
      continue;
    }
    test(`${name} still asks`, () => {
      assert.equal(shell(command), "ask");
    });
  }
});
