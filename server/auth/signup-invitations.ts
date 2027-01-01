import {
  claimInvitationForSignup,
  completeSignupInvitation,
  follow,
  getSetting,
  releaseSignupInvitationClaim,
} from "../db/repository";

const SIGNUP_PATH = "/api/auth/sign-up/email";
export const SIGNUP_INVITE_HEADER = "x-remindarr-invite-code";

type AuthHandler = (request: Request) => Promise<Response>;

function invitationRequired(): Response {
  return Response.json(
    {
      code: "INVITATION_REQUIRED",
      message: "A valid invitation link is required to create an account.",
    },
    { status: 403 },
  );
}

function signedUpUserId(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("user" in value)) {
    return null;
  }
  const user = value.user;
  if (typeof user !== "object" || user === null || !("id" in user)) {
    return null;
  }
  return typeof user.id === "string" && user.id ? user.id : null;
}

export async function handleAuthWithSignupInvitation(
  request: Request,
  authHandler: AuthHandler,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== SIGNUP_PATH) {
    return authHandler(request);
  }
  if ((await getSetting("signup_invite_only")) !== "true") {
    return authHandler(request);
  }

  const code = request.headers.get(SIGNUP_INVITE_HEADER)?.trim();
  if (!code || code.length > 64) return invitationRequired();

  const claimToken = crypto.randomUUID();
  const inviterId = await claimInvitationForSignup(code, claimToken);
  if (!inviterId) return invitationRequired();

  let response: Response;
  try {
    response = await authHandler(request);
  } catch (error) {
    await releaseSignupInvitationClaim(code, claimToken);
    throw error;
  }

  if (!response.ok) {
    await releaseSignupInvitationClaim(code, claimToken);
    return response;
  }

  let body: unknown;
  try {
    body = await response.clone().json();
  } catch (error) {
    await releaseSignupInvitationClaim(code, claimToken);
    throw new Error("Sign-up returned an invalid response", { cause: error });
  }
  const userId = signedUpUserId(body);
  if (!userId) {
    await releaseSignupInvitationClaim(code, claimToken);
    throw new Error("Sign-up succeeded without returning the new user");
  }

  const completedInviterId = await completeSignupInvitation(
    code,
    claimToken,
    userId,
  );
  if (!completedInviterId) {
    throw new Error("Could not complete the invitation used for sign-up");
  }

  await follow(completedInviterId, userId);
  await follow(userId, completedInviterId);
  return response;
}
