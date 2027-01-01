# Traefik and Pocket ID

The [default Compose deployment](../README.md) runs independently with a local account. This example reuses an existing Traefik Docker provider for HTTPS and an existing Pocket ID issuer for optional OpenID Connect (OIDC). Either integration works on its own.

## Route one HTTPS hostname

1. Resolve a dedicated hostname such as `watch.example.com` to the LAN address of Traefik. Check both IPv4 and IPv6 records. If your local wildcard covers the name, no extra DNS record is needed. Leave public DNS and WAN forwarding unchanged.
2. Check the existing [Traefik Docker network and entry point](https://doc.traefik.io/traefik/reference/routing-configuration/other-providers/docker/). The example expects an HTTPS entry point with a certificate for this hostname. If your installation needs a router-specific certificate resolver, add the label `traefik.http.routers.remindarr.tls.certresolver` with that resolver's name to your private override.
3. Keep the installation's generated signing key on the data volume, or keep the same strong `BETTER_AUTH_SECRET` if you set one. Add these values to the untracked `.env` file, replacing the example names and IP address.

```dotenv
REMINDARR_HOST=watch.example.com
TRAEFIK_NETWORK=proxy
TRAEFIK_ENTRYPOINT=websecure
REMINDARR_LAN_CIDRS=192.168.10.0/24
TRUSTED_PROXIES=172.30.0.4
```

The overlay requires a [Traefik IP allowlist](https://doc.traefik.io/traefik-hub/api-gateway/secure/middleware/ip-allow-list). Set `REMINDARR_LAN_CIDRS` to the comma-separated ranges of actual trusted clients. Traefik checks the remote address by default. Keep WAN and tunnel traffic off this router. If an upstream proxy or NAT makes external callers appear local, isolate the entry point or restrict them at that upstream boundary first. Test from a permitted network and a denied network before relying on the deployment.

Set `TRUSTED_PROXIES` to Traefik's **exact, stable address** on that network. List multiple trusted peers separated by commas. Leave it empty when the address is unknown. Forwarded addresses will then be ignored and clients behind Traefik share the proxy's rate limit. Configure Traefik to append or overwrite the client address. Restrict access to the shared network to trusted containers.

Run from the repository root, keeping the same Compose project name and data volume when switching from a local installation. For an existing backup, [restore the database](restore.md) before the first start.

```sh
docker compose -f docker-compose.yml -f examples/traefik/compose.yml config -q
docker compose -f docker-compose.yml -f examples/traefik/compose.yml up -d --build
curl --fail https://watch.example.com/api/health
```

The [overlay](../examples/traefik/compose.yml) uses [`!reset`](https://docs.docker.com/reference/compose-file/merge/) to remove the published host port and joins the [existing network](https://docs.docker.com/reference/compose-file/networks/#external). It sets `BASE_URL` to `https://${REMINDARR_HOST}`. Traefik forwards HTTP to port 3000 inside Docker. Keep using both `-f` arguments for updates. With another proxy, set `BASE_URL` to the external origin yourself, forward requests to that same backend port and preserve the request host.

## Enable Pocket ID

In Pocket ID, [create a confidential client](https://pocket-id.org/docs/setup/connect-an-app) for Remindarr. Register this exact callback URL, substituting your hostname.

```text
https://watch.example.com/api/auth/callback/pocketid
```

Choose who can use this client in Pocket ID. In Remindarr, set the following values in `.env` and rerun the Compose `up` command, or enter them under **Settings → Admin → OpenID Connect**. Environment values take precedence. Enter the [issuer](https://pocket-id.org/docs/reference/oidc) without the discovery path. Leave the redirect URI blank for automatic derivation from `BASE_URL`. Clear any stale redirect URI saved in the admin panel during a hostname change.

```dotenv
OIDC_ISSUER_URL=https://id.example.com
OIDC_CLIENT_ID=replace-with-client-id
OIDC_CLIENT_SECRET=replace-with-client-secret
```

The browser and Remindarr container both need working DNS and TLS trust for the issuer. Remindarr uses [Better Auth's generic OAuth plugin](https://better-auth.com/docs/plugins/generic-oauth). The `pocketid` key in the URL preserves existing account links with compatible OIDC issuers. Keep the same issuer once accounts are linked. The application stores each external identity by provider key and subject.

By default, local sign-in and registration stay available. To prevent public self-registration, an administrator can enable **Settings → Admin → Registration → Require an invitation to sign up**. Existing members can create invitation links from **Invites**; each link can create one account and expires after seven days. Existing accounts are unaffected. The app creates its own authenticated sessions and ignores identity headers from the proxy. Use your existing network access controls if the instance should only be available to your household. An interactive access gate on every route can interrupt calendar clients, public share links and unauthenticated health probes.

## Keep an existing library

1. Sign in with the existing Remindarr username and password. Open **Settings → Account → OpenID Connect → Link account**. Reload after configuring the provider if the section is missing.
2. Authorize the same **verified** email address at Pocket ID. In the default mixed mode, an email match alone never links a local user. A first OIDC sign-in with a different address can create a separate library. The generated bootstrap admin has no email and stays local.
3. In a separate browser session, choose **Sign in with OpenID Connect** and check your username, watchlist, and permissions. Keep a working local admin login during the transition. If the hostname changed, register new Remindarr passkeys as needed. [Passkeys are scoped to a relying party ID](https://developer.mozilla.org/en-US/docs/Web/API/PublicKeyCredentialCreationOptions#rp).

For a new library, sign in with Pocket ID directly. Remindarr uses the provider's preferred username or the first part of the email address. If that name is taken, it adds a unique suffix. A matching username grants no rights to the existing account.

Optional role mapping uses the `groups` [claim from Pocket ID](https://pocket-id.org/docs/guides/scopes-and-claims). To let the provider manage roles, set both `OIDC_ADMIN_CLAIM=groups` and `OIDC_ADMIN_VALUE=remindarr-admins`. A successful OIDC login sets the role to admin for an exact match and user otherwise, including when consent for groups was declined. This affects the linked account's local login too. Leave both unset to keep manually assigned roles.

Open `/api/auth/custom/providers` to check whether Remindarr has all three required settings. A configured `oidc` object confirms their presence. Complete a browser sign-in to verify the issuer, redirect, TLS, consent and group mapping. If the issuer was offline during startup, restore its connectivity and restart Remindarr.

## Require Pocket ID

Back up the volume and check that at least one linked administrator can sign in. For an empty installation configure the admin claim and value above first. Exclusive mode creates no local bootstrap account or password. It never gives admin rights to the first person who signs in.

Set `OIDC_ONLY=true` in the Compose environment and recreate the container. Each change of mode ends all active sessions and cancels pending sign-ins and resets. Restarting in the same mode keeps valid sessions. Verify that `/api/auth/custom/providers` reports `local: false`, `passkey: false` and the configured Pocket ID provider. The login page should offer one sign-in button. Passwords, local passkeys, self-registration, account linking and password resets are blocked on the server. Passkeys managed by Pocket ID still work there.

The issuer must provide a verified email. An existing unlinked account can be adopted in exclusive mode only for a unique, exact verified email on both sides, with no competing subject. Unverified or ambiguous matches need an administrator to resolve them before cutover. A matching username is never enough. Keep the same issuer, subject and address for linked users. If a separate empty profile already exists, back up the database and verify both identities before consolidating them. Never move a whole family's accounts based on a username prefix.

If Pocket ID is unavailable, new logins stay disabled. Repair the issuer or its configuration and restart. For deliberate recovery with a retained local administrator, restrict network access first, set `OIDC_ONLY=false` and recreate the container. Restore the exclusive setting after verifying sign-in. Calendar, kiosk and explicit share links keep their independent token checks in both modes.

## Deploy changes from a private Git repository

Keep the application and the deployment configuration separate. This lets you review an app revision before selecting the image to run. The [publish workflow](../.github/workflows/publish.yml) checks out the revision that passed CI, tests the resulting image and publishes a `sha-<full commit>` tag. Use the registry manifest digest when pinning a release.

1. In a private repository, record the Compose service with a pinned image and one stable external volume mounted at `/app/data`. Use a preloaded, uniquely tagged image with `pull_policy: never` on an offline host. Put only variable references in Git. Supply secrets through your deployment manager.
2. Connect the private branch and Compose path using a read-only repository credential. Restrict management to administrators and use polling. In [Portainer](https://docs.portainer.io/user/docker/stacks/add), verify the source, Git reference and stack environment before deploying. Leave webhooks off for LAN-only service.
3. Back up the database and stop the old stack before starting the replacement. Check the image revision, container health, login options, saved library and background jobs. Test the proxy from both allowed and denied networks.
4. To check polling without changing the service, add a release comment to Compose, confirm `docker compose config` renders the same service, and verify the deployed Git revision advances. To promote an upgrade, commit the new image reference. Revert that commit for a compatible rollback. Use a matching [snapshot](restore.md) and image if the schema changed.
