const DRIVE = /^\/(?:cygdrive\/)?([A-Za-z])(?=\/|$)/;

const BACKSLASHED_DRIVE = /^[A-Za-z]:\\/;

export function slashedDrivePath(value) {
  return BACKSLASHED_DRIVE.test(value) ? value.replaceAll("\\", "/") : value;
}

export function normalizeMsysPath(token, platform = process.platform) {
  if (platform !== "win32") return token;
  const match = DRIVE.exec(token);
  if (match === null) return token;
  const rest = token.slice(match[0].length);
  return `${match[1].toUpperCase()}:${rest === "" ? "/" : rest}`;
}

export function nativeHome(env = process.env, platform = process.platform) {
  if (platform !== "win32") return env.HOME || undefined;
  if (env.USERPROFILE) return env.USERPROFILE;
  return env.HOME ? normalizeMsysPath(env.HOME, platform) : undefined;
}
