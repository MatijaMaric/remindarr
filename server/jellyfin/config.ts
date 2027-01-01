import { getSetting } from "../db/repository/settings";

export interface JellyfinConnection {
  serverUrl: string;
  apiKey: string;
}

export async function getJellyfinConnection(): Promise<JellyfinConnection | null> {
  const [serverUrl, apiKey] = await Promise.all([
    getSetting("jellyfin_server_url"),
    getSetting("jellyfin_api_key"),
  ]);
  if (!serverUrl || !apiKey) return null;
  return { serverUrl, apiKey };
}
