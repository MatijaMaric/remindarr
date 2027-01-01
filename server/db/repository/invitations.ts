import { eq, and, sql, desc, inArray, isNull, or } from "drizzle-orm";
import { getDb } from "../schema";
import { invitations, users } from "../schema";
import { traceDbQuery } from "../../tracing";

export async function createInvitation(
  createdById: string,
): Promise<{ id: string; code: string; expiresAt: string }> {
  return traceDbQuery("createInvitation", async () => {
    const db = getDb();
    const id = crypto.randomUUID();
    const code = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    await db
      .insert(invitations)
      .values({ id, code, createdById, expiresAt })
      .run();
    return { id, code, expiresAt };
  });
}

export async function getInvitation(code: string) {
  return traceDbQuery("getInvitation", async () => {
    const db = getDb();
    return (
      (await db
        .select({
          id: invitations.id,
          code: invitations.code,
          createdById: invitations.createdById,
          createdByUsername: users.username,
          usedById: invitations.usedById,
          createdAt: invitations.createdAt,
          usedAt: invitations.usedAt,
          expiresAt: invitations.expiresAt,
        })
        .from(invitations)
        .innerJoin(users, eq(users.id, invitations.createdById))
        .where(eq(invitations.code, code))
        .get()) ?? null
    );
  });
}

export async function redeemInvitation(
  code: string,
  usedById: string,
): Promise<boolean> {
  return traceDbQuery("redeemInvitation", async () => {
    const db = getDb();
    const redeemed = await db
      .update(invitations)
      .set({ usedById, usedAt: sql`(datetime('now'))` })
      .where(
        and(
          eq(invitations.code, code),
          isNull(invitations.usedById),
          sql`julianday(${invitations.expiresAt}) > julianday('now')`,
          or(
            eq(invitations.signupClaimToken, ""),
            sql`julianday(${invitations.signupClaimExpiresAt}) <= julianday('now')`,
          ),
        ),
      )
      .returning({ id: invitations.id })
      .get();
    return Boolean(redeemed);
  });
}

export async function claimInvitationForSignup(
  code: string,
  claimToken: string,
): Promise<string | null> {
  return traceDbQuery("claimInvitationForSignup", async () => {
    const db = getDb();
    const claimExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const claimed = await db
      .update(invitations)
      .set({
        signupClaimToken: claimToken,
        signupClaimExpiresAt: claimExpiresAt,
      })
      .where(
        and(
          eq(invitations.code, code),
          isNull(invitations.usedById),
          sql`julianday(${invitations.expiresAt}) > julianday('now')`,
          or(
            eq(invitations.signupClaimToken, ""),
            sql`julianday(${invitations.signupClaimExpiresAt}) <= julianday('now')`,
          ),
        ),
      )
      .returning({ createdById: invitations.createdById })
      .get();
    return claimed?.createdById ?? null;
  });
}

export async function completeSignupInvitation(
  code: string,
  claimToken: string,
  userId: string,
): Promise<string | null> {
  return traceDbQuery("completeSignupInvitation", async () => {
    const db = getDb();
    const completed = await db
      .update(invitations)
      .set({
        usedById: userId,
        usedAt: sql`(datetime('now'))`,
        signupClaimToken: "",
        signupClaimExpiresAt: "",
      })
      .where(
        and(
          eq(invitations.code, code),
          eq(invitations.signupClaimToken, claimToken),
          isNull(invitations.usedById),
          sql`julianday(${invitations.signupClaimExpiresAt}) > julianday('now')`,
        ),
      )
      .returning({ createdById: invitations.createdById })
      .get();
    return completed?.createdById ?? null;
  });
}

export async function releaseSignupInvitationClaim(
  code: string,
  claimToken: string,
): Promise<void> {
  return traceDbQuery("releaseSignupInvitationClaim", async () => {
    const db = getDb();
    await db
      .update(invitations)
      .set({ signupClaimToken: "", signupClaimExpiresAt: "" })
      .where(
        and(
          eq(invitations.code, code),
          eq(invitations.signupClaimToken, claimToken),
        ),
      )
      .run();
  });
}

export async function getUserInvitations(userId: string) {
  return traceDbQuery("getUserInvitations", async () => {
    const db = getDb();
    return await db
      .select({
        id: invitations.id,
        code: invitations.code,
        usedById: invitations.usedById,
        createdAt: invitations.createdAt,
        usedAt: invitations.usedAt,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .where(eq(invitations.createdById, userId))
      .orderBy(desc(invitations.createdAt))
      .all();
  });
}

export async function revokeInvitation(id: string, userId: string) {
  return traceDbQuery("revokeInvitation", async () => {
    const db = getDb();
    await db
      .delete(invitations)
      .where(and(eq(invitations.id, id), eq(invitations.createdById, userId)))
      .run();
  });
}

export async function getUsersByIds(
  ids: string[],
): Promise<
  Map<string, { id: string; username: string; display_name: string | null }>
> {
  if (ids.length === 0) return new Map();
  return traceDbQuery("getUsersByIds", async () => {
    const db = getDb();
    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        display_name: users.name,
      })
      .from(users)
      .where(inArray(users.id, ids))
      .all();
    const map = new Map<
      string,
      { id: string; username: string; display_name: string | null }
    >();
    for (const row of rows) {
      map.set(row.id, row);
    }
    return map;
  });
}
