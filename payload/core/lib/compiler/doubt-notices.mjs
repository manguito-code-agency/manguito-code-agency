function doubted(roles, kind) {
  const found = roles
    .flatMap((role) => role.doubtedSkills ?? [])
    .filter((doubt) => doubt.kind === kind);
  return {
    names: [...new Set(found.map((doubt) => doubt.name))].sort(),
    paths: [...new Set(found.flatMap((doubt) => doubt.paths))].sort(),
  };
}

export function doubtNotices(roles) {
  const notices = [];
  const unverified = doubted(roles, "unverified");
  if (unverified.names.length > 0) {
    notices.push(
      `dropped from roles: ${unverified.names.join(", ")}. The install record cannot be verified here, so the kit cannot tell its own copy apart; run mca init, or set MCA_ENGINE_HOME to this workspace's engine`,
    );
  }
  const foreign = doubted(roles, "foreign");
  if (foreign.paths.length > 0) {
    notices.push(
      `dropped from roles: ${foreign.paths.join(", ")}. Not the kit's skill; read it, move it aside and run mca init`,
    );
  }
  return notices;
}
