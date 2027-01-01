import { and, eq, or, sql } from "drizzle-orm";
import { account, users } from "../db/schema";
import type { DrizzleDb } from "../platform/types";

// Keep this list deliberately small. A future plugin must not silently add an
// alternative authentication or enrollment method to a Pocket ID deployment.
const sessionEndpoints = new Set([
  "GET /api/auth/get-session",
  "POST /api/auth/get-session",
  "GET /api/auth/list-sessions",
  "GET /api/auth/list-accounts",
  "GET /api/auth/account-info",
  "POST /api/auth/sign-out",
  "POST /api/auth/revoke-session",
  "POST /api/auth/revoke-sessions",
  "POST /api/auth/revoke-other-sessions",
]);

const signInFields = new Set([
  "provider",
  "callbackURL",
  "newUserCallbackURL",
  "errorCallbackURL",
  "disableRedirect",
  "loginHint",
]);

export async function checkPocketIdRequest(
  request: Request,
  path: string,
  providerAvailable: () => Promise<boolean>,
): Promise<Response | undefined> {
  const endpoint = `${request.method} ${path}`;
  if (sessionEndpoints.has(endpoint)) return;
  const denied = () =>
    Response.json({ error: "Pocket ID sign-in required" }, { status: 403 });

  if (endpoint === "POST /api/auth/sign-in/social") {
    // Only initiate browser authorization. Accept no caller-supplied ID
    // tokens, profile, claims, additional state or authorization parameters.
    const body = await request
      .clone()
      .json()
      .catch(() => null);
    if (
      body?.provider !== "pocketid" ||
      Object.keys(body).some((key) => !signInFields.has(key))
    )
      return denied();
  } else if (
    endpoint !== "GET /api/auth/callback/pocketid" &&
    endpoint !== "POST /api/auth/callback/pocketid"
  ) {
    return denied();
  }
  if (!(await providerAvailable().catch(() => false))) {
    return Response.json(
      { error: "Pocket ID is unavailable" },
      { status: 503 },
    );
  }
}

/**
 * Allow a new binding only when both sides verified the same unique email and
 * there is no competing Pocket ID subject. Better Auth looks up local addresses
 * in lowercase. Never select one of several matches.
 */
export function canBindPocketId(db: DrizzleDb, email: string, subject: string) {
  const matches = db
    .select({
      id: users.id,
      email: users.email,
      verified: users.emailVerified,
      subject: users.providerSubject,
    })
    .from(users)
    .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
    .limit(2)
    .all();
  if (matches.length > 1) return false;
  const owner = matches[0];
  if (
    owner &&
    (!owner.verified ||
      owner.email !== email ||
      (owner.subject && owner.subject !== subject))
  ) {
    return false;
  }
  const links = db
    .select({ userId: account.userId, subject: account.accountId })
    .from(account)
    .where(
      and(
        eq(account.providerId, "pocketid"),
        or(
          eq(account.accountId, subject),
          owner ? eq(account.userId, owner.id) : undefined,
        ),
      ),
    )
    .limit(2)
    .all();
  return (
    // The adapter would create a duplicate for a mixed-case legacy address.
    (links.length === 0 && (!owner || owner.email === email.toLowerCase())) ||
    (links.length === 1 &&
      links[0].userId === owner?.id &&
      links[0].subject === subject)
  );
}
