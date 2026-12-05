import { defineConfig, devices } from "@playwright/test";
import dotenv from "dotenv";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

dotenv.config({ path: ".env.local", quiet: true });

const { LOCAL_ISSUER, provider } = await import("./e2e/provider.mjs");

const appPort = new URL(provider.appOrigin).port;
const apiPort = new URL(provider.apiOrigin).port;
const appEnv = {
  ...process.env,
  OAUTH_ISSUER: provider.issuer,
  OAUTH_CLIENT_ID: provider.clientId,
  OAUTH_AUDIENCE: provider.audience,
  APP_BASE_URL: provider.appOrigin,
  API_BASE_URL: provider.apiOrigin,
};

// The local identity provider, seeded from e2e/idp.json. Its redirect URI
// matches the app on any loopback port, but CORS and the post-logout redirect
// need the exact origin, port included, so a copy of the seed adds it.
function localProvider() {
  const seed = JSON.parse(readFileSync("e2e/idp.json", "utf8"));
  const [spa, ...clients] = seed.clients;
  const config = join(mkdtempSync(join(tmpdir(), "e2e-idp-")), "idp.json");
  writeFileSync(config, JSON.stringify({
    ...seed,
    corsOrigins: [provider.appOrigin],
    clients: [{ ...spa, postLogoutRedirectUris: [provider.appOrigin] }, ...clients],
  }));
  return [
    {
      command: `npx udibo-oauth2 idp dev --config ${config} --port ${new URL(LOCAL_ISSUER).port} --issuer ${LOCAL_ISSUER}`,
      url: `${LOCAL_ISSUER}/.well-known/openid-configuration`,
      reuseExistingServer: false,
    },
  ];
}

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.mjs",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: provider.appOrigin,
    // A trace records what each step typed, the test password included.
    trace: process.env.CI ? "off" : "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
  // The authorization server sends the browser back only to a registered URL;
  // e2e/provider.mjs says where the app and the API listen for each provider.
  webServer: [
    ...(provider.issuer === LOCAL_ISSUER ? localProvider() : []),
    {
      command: "npm run build && node server.js",
      url: provider.appOrigin,
      env: { ...appEnv, SERVER_PORT: appPort },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "node api-server.js",
      url: `${provider.apiOrigin}/api/external`,
      env: { ...appEnv, API_PORT: apiPort },
      reuseExistingServer: false,
    },
  ],
});
