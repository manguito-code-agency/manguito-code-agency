const LOADER =
  /^(NODE_.*|OPENSSL_.*|SSLKEYLOGFILE|BASH_ENV|ENV|LD_.*|DYLD_.*)$/i;
const SECRET_NAME =
  /(^|_)(TOKEN|TOKENS|SECRET|SECRETS|KEY|APIKEY|PASSWORD|PASSWD|PASS|PWD(?=_)|CREDENTIAL|CREDENTIALS|AUTH|COOKIE|PAT|DSN|JWT)(_|$)/i;
const SECRET_PART =
  /PASSWORD|PASSWD|PASSPHRASE|PASSFILE|SECRET|APIKEY|WEBHOOK|(PRIVATE|ACCESS)KEY|TOKEN$|_PWD$|^(SSH|PG|DB|ROOT|ADMIN|SUDO)PASS$/i;
const SECRET_PREFIX = /^(AWS|AZURE)_/i;
const ADDRESS_WITH_SIGN_IN = [
  /:\/\/[^\s/]*@/,
  /:\/\/[^\s/]*:[^\s@]*@/,
  /(^|[\s=])\/\/[^\s/]*@/,
  /^[^\s/@:]*:[^\s/@]*@[\w.[-]/,
];
const VALUE_WITH_SIGN_IN = [
  /[?&;](password|passwd|pwd|secret|token|api_?key|access_token|sig)=/i,
  /(^|;)\s*(password|pwd|accountkey|sharedaccesskey)\s*=/i,
];

const withheld = ([name, value]) =>
  LOADER.test(name) ||
  SECRET_NAME.test(name) ||
  SECRET_PART.test(name) ||
  SECRET_PREFIX.test(name) ||
  (value.includes("@") &&
    ADDRESS_WITH_SIGN_IN.some((pattern) => pattern.test(value))) ||
  VALUE_WITH_SIGN_IN.some((pattern) => pattern.test(value));

export function pluginEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter((entry) => !withheld(entry)),
  );
}
