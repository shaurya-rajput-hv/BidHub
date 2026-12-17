// PostgreSQL error classes that can pass on their own:
// 08 connection, 40 conflict, 53 out of resources, 57 stopped or restarting.
const TEMPORARY_SQL_CLASS = /^(08|40|53|57)...$/;

// Errors from the network or from pg, which often have no error code.
const CONNECTION_PROBLEM =
  /ECONN|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|connection|timeout/i;

// True when trying again may work, because the database could not answer.
export function isTemporaryDatabaseError(error: unknown) {
  if (!(error instanceof Error)) return false;

  const { code } = error as { code?: unknown };

  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) && code !== "EPIPE") {
    return TEMPORARY_SQL_CLASS.test(code);
  }

  return CONNECTION_PROBLEM.test(`${code ?? ""} ${error.message}`);
}
