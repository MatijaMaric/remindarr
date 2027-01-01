import { describe, expect, it } from "bun:test";

describe("invitation signup request", () => {
  it("sends the invitation code in the Better Auth request header", async () => {
    const originalFetch = globalThis.fetch;
    let invitationHeader: string | null = null;
    globalThis.fetch = async (input, init) => {
      const request =
        input instanceof Request ? input : new Request(input, init);
      invitationHeader = request.headers.get("x-remindarr-invite-code");
      return Response.json({ user: { id: "test-user" }, token: "test-token" });
    };

    try {
      const { authClient, getSignupFetchOptions } =
        await import("./auth-client.ts?invitation-header-test");
      await authClient.signUp.email(
        {
          username: "alice",
          email: "alice@example.com",
          password: "secret123",
          name: "Alice",
        },
        getSignupFetchOptions("abc123"),
      );

      expect(invitationHeader).toBe("abc123");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
