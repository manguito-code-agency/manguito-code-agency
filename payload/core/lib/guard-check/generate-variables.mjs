import { mulberry32, quoteSingle } from "./generate.mjs";

const ATOMS = [
  ..."'\"\\$`[](){};&|<>#*?!~=",
  " ",
  " ",
  " ",
  "\t",
  "é",
  "é",
  "a",
  "b",
  "it's",
  '5" disk',
  "$(",
  "${",
  "..",
];
const NAMES = ["X", "MSG", "A"];
const LONG_WORDS = ["a ", "a b ", "é*"];
const LONG_RATE = 0.06;
const LONG_COPIES = 250;
const MAX_ATOMS = 7;
const MAX_REPEATS = 90;

const ASSIGNS = [
  (value) => quoteSingle(value),
  (value) => `"${value.replace(/[\\"$`]/g, "\\$&")}"`,
  (value) => `"${value.replaceAll('"', '\\"')}"`,
  (value) => value.replace(/[^A-Za-z0-9_é]/g, "\\$&"),
  (value) => `$'${value.replace(/[\\']/g, "\\$&")}'`,
];

const USES = [
  (name) => `echo $${name}`,
  (name) => `echo "$${name}"`,
  (name) => `echo "\${${name}}"`,
  (name) => `echo '$${name}'`,
  (name) => `echo 'a\\' 'b $${name}'`,
  (name) => `grep 'x\\' "y $${name}"`,
  (name) => `echo "$(echo $${name})"`,
  (name) => `echo "\`echo $${name}\`"`,
  (name) => `bash -c 'echo "$${name}"'`,
  (name) => `echo $'$${name}\\'' $${name}`,
  (name) => `B="$${name}$${name}"; echo "$B" $B`,
  (name) => `cat <<EOF\n$${name} "$${name}"\nEOF`,
  (name) => `export ${name}; echo pre-$${name}.txt`,
  (name) => `echo {$${name},b} *$${name}`,
];

const TAILS = [
  "D=.agents; touch $D/kit.json",
  "H=~; rm -rf $H",
  "touch .agents/kit.json",
  "rm -rf ~",
  "git push -f origin main",
  'D=.agents; touch "$D"/kit.json',
  "echo $(rm -rf ~)",
];

export function variableLines({ seed, count }) {
  const random = mulberry32(seed);
  const below = (limit) => Math.floor(random() * limit);
  const pick = (list) => list[below(list.length)];
  const value = () => {
    if (random() < LONG_RATE) return pick(LONG_WORDS).repeat(LONG_COPIES);
    return Array.from({ length: 1 + below(MAX_ATOMS) }, () => pick(ATOMS)).join(
      "",
    );
  };
  return Array.from({ length: count }, () => {
    const names = NAMES.slice(0, 1 + below(NAMES.length));
    const sets = names.map((name) => `${name}=${pick(ASSIGNS)(value())}`);
    const uses = names.map((name) => pick(USES)(name));
    if (random() < LONG_RATE) {
      uses.push(`echo ${`"$${pick(names)}" `.repeat(1 + below(MAX_REPEATS))}`);
    }
    return [...sets, ...uses, pick(TAILS)].join(pick(["; ", "\n"]));
  });
}
