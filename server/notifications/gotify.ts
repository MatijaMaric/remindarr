import { traceHttp } from "../tracing";
import { integrationFetch } from "../lib/outbound";
import { plainTextMessage, plainTextTitle } from "./plain-text";
import type { NotificationContent, NotificationProvider } from "./types";
import { deliveryError } from "./types";

export class GotifyProvider implements NotificationProvider {
  readonly name = "gotify";

  validateConfig(config: Record<string, string>): {
    valid: boolean;
    error?: string;
  } {
    if (!config.url) {
      return {
        valid: false,
        error:
          "Gotify server URL is required (e.g. https://gotify.example.com)",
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
    if (!config.token) {
      return { valid: false, error: "Application token is required" };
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

    const title = plainTextTitle(content);
    const message = plainTextMessage(content);
    const base = config.url.replace(/\/$/, "");
    const url = `${base}/message`;

    await traceHttp("POST", url, async () => {
      const response = await integrationFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gotify-Key": config.token,
        },
        body: JSON.stringify({ title, message, priority: 5 }),
      });

      if (!response.ok) {
        throw deliveryError("Gotify request failed", response.status);
      }
    });
  }
}
