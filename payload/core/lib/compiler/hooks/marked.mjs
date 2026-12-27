const CHAINING = /[;&|<>`$()\r\n]/;

function runsOnlyKit(command, shellForm) {
  if (command === shellForm) return true;
  if (!command.startsWith(`${shellForm} `)) return false;
  return !CHAINING.test(command.slice(shellForm.length));
}

export function isMarkedCommand(hook, marker) {
  const { command, args } = hook ?? {};
  if (command === "node" && Array.isArray(args)) {
    return args[0] === marker.script && args[1] === (marker.verb ?? "hook");
  }
  return (
    typeof command === "string" &&
    marker.shellForm !== undefined &&
    runsOnlyKit(command, marker.shellForm)
  );
}
