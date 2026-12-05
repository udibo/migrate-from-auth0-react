import { DirectClient } from "@udibo/oauth2/client";

/**
 * The app's OAuth2 client: a public client (no secret) in the browser, with
 * PKCE, pending sign-ins in sessionStorage and tokens in memory. `audience`,
 * when set, goes on every sign-in, as Auth0 needs it to issue a JWT access
 * token for the API.
 */
export function createClient({ issuer, clientId, audience }) {
  return new DirectClient({
    issuer,
    clientId,
    redirectUri: window.location.origin,
    scope: "openid profile email",
    ...(audience ? { authorizationParams: { audience } } : {}),
  });
}
