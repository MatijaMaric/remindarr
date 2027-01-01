import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { setupTestDb, teardownTestDb } from "../test-utils/setup";
import {
  createInvitation,
  createUser,
  getInvitation,
  isFollowing,
  setSetting,
} from "../db/repository";
import {
  handleAuthWithSignupInvitation,
  SIGNUP_INVITE_HEADER,
} from "./signup-invitations";

const request = (code?: string) =>
  new Request("http://localhost:3000/api/auth/sign-up/email", {
    method: "POST",
    headers: code ? { [SIGNUP_INVITE_HEADER]: code } : undefined,
  });

async function makeInvitation() {
  const inviterId = await createUser(
    `inviter-${crypto.randomUUID()}`,
    "hash",
    "Inviter",
  );
  const invitation = await createInvitation(inviterId);
  return { inviterId, ...invitation };
}

async function createAuthResponse() {
  const user = await createUser(`invitee-${crypto.randomUUID()}`, "hash");
  return Response.json({ user: { id: user } });
}

describe("invite-only sign-up", () => {
  beforeAll(async () => {
    setupTestDb();
    await setSetting("signup_invite_only", "true");
  });
  afterAll(() => teardownTestDb());

  it("rejects missing and invalid invite codes before creating an account", async () => {
    const auth = { run: async (_request: Request) => createAuthResponse() };
    const handler = spyOn(auth, "run");
    const missing = await handleAuthWithSignupInvitation(request(), handler);
    const invalid = await handleAuthWithSignupInvitation(
      request("not-a-valid-code"),
      handler,
    );

    expect(missing.status).toBe(403);
    expect(invalid.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it("consumes a valid invitation once and preserves its mutual follow behavior", async () => {
    const invitation = await makeInvitation();
    const response = await handleAuthWithSignupInvitation(
      request(invitation.code),
      createAuthResponse,
    );
    const { user } = await response.json();
    const saved = await getInvitation(invitation.code);

    expect(response.status).toBe(200);
    expect(saved?.usedById).toBe(user.id);
    expect(await isFollowing(invitation.inviterId, user.id)).toBe(true);
    expect(await isFollowing(user.id, invitation.inviterId)).toBe(true);

    const retry = await handleAuthWithSignupInvitation(
      request(invitation.code),
      createAuthResponse,
    );
    expect(retry.status).toBe(403);
  });

  it("releases a reserved invitation when Better Auth rejects the sign-up", async () => {
    const invitation = await makeInvitation();
    const failed = await handleAuthWithSignupInvitation(
      request(invitation.code),
      async () =>
        Response.json({ message: "Invalid sign-up data" }, { status: 400 }),
    );
    const retry = await handleAuthWithSignupInvitation(
      request(invitation.code),
      createAuthResponse,
    );

    expect(failed.status).toBe(400);
    expect(retry.status).toBe(200);
  });

  it("allows only one of two concurrent sign-ups to claim an invitation", async () => {
    const invitation = await makeInvitation();
    const [first, second] = await Promise.all([
      handleAuthWithSignupInvitation(request(invitation.code), async () => {
        await Bun.sleep(5);
        return createAuthResponse();
      }),
      handleAuthWithSignupInvitation(request(invitation.code), async () => {
        await Bun.sleep(5);
        return createAuthResponse();
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 403]);
  });
});
