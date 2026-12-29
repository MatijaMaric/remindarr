import { traceHttp } from "../tracing";
import { integrationFetch } from "../lib/outbound";
import { plainTextMessage, plainTextTitle } from "./plain-text";
import type { NotificationContent, NotificationProvider } from "./types";
import { PermanentDeliveryError, deliveryError } from "./types";

/**
 * Sends through a self-hosted Apprise API server
 * (https://github.com/caronc/apprise-api), in one of two forms:
 * - stateful: `POST /notify/<key>`, a configuration saved on that server,
 *   optionally narrowed by `tags`
 * - stateless: `POST /notify` with the service URLs in `urls`
 */
export class AppriseProvider implements NotificationProvider {
  readonly name = "apprise";

  // Errors must not echo `key` or `urls`: both can hold credentials.
  validateConfig(config: Record<string, string>): {
    valid: boolean;
    error?: string;
  } {
    if (!config.url) {
      return {
        valid: false,
        error:
          "Apprise server URL is required (e.g. https://apprise.example.com)",
      };
    }
    try {
      const u = new URL(config.url);
      if (!["http:", "https:"].includes(u.protocol)) {
        return { valid: false, error: "URL must use http or https" };
      }
    } catch {
      return { valid: false, error: "Invalid URL" };
    }
    const hasUrls = !!config.urls?.trim();
    if (!config.key && !hasUrls) {
      return {
        valid: false,
        error: "A configuration key or service URLs are required",
      };
    }
    if (config.key && hasUrls) {
      return {
        valid: false,
        error: "Use a configuration key or service URLs, not both",
      };
    }
    // Apprise's own key rule; it also keeps the key a single path segment.
    if (config.key && !/^[A-Za-z0-9_-]{1,128}$/.test(config.key)) {
      return {
        valid: false,
        error:
          "Configuration key may only contain letters, numbers, _ and - (max 128)",
      };
    }
    if (config.tags && !config.key) {
      return { valid: false, error: "Tags require a configuration key" };
    }
    return { valid: true };
  }

  async send(
    config: Record<string, string>,
    content: NotificationContent,
  ): Promise<void> {
    const {
      episodes,
      movies,
      streamingAlerts = [],
      achievementsEarned = [],
      personCredits = [],
    } = content;
    if (
      episodes.length === 0 &&
      movies.length === 0 &&
      streamingAlerts.length === 0 &&
      achievementsEarned.length === 0 &&
      personCredits.length === 0
    )
      return;

    const base = config.url.replace(/\/$/, "");
    // The key is stripped from telemetry by lib/telemetry-redaction.ts.
    const url = config.key ? `${base}/notify/${config.key}` : `${base}/notify`;

    await traceHttp("POST", url, async () => {
      const response = await integrationFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: plainTextTitle(content),
          body: plainTextMessage(content),
          type: "info",
          // Apprise escapes text for services that want HTML, but passes
          // markdown to plain-text services with its syntax still in it.
          format: "text",
          ...(config.key
            ? config.tags && { tag: config.tags }
            : { urls: config.urls }),
        }),
      });

      // Apprise API v1 answers 204 when the key or URLs match no service.
      if (response.status === 204) {
        throw new PermanentDeliveryError(
          "Apprise found no service to notify (204)",
        );
      }
      // At least one service failed, but the others may have been notified.
      // Failed sends are retried every minute, which would spam those.
      if (response.status === 424) {
        throw new PermanentDeliveryError(
          "Apprise could not notify every service (424)",
        );
      }
      if (!response.ok) {
        throw deliveryError("Apprise request failed", response.status);
      }
    });
  }
}
