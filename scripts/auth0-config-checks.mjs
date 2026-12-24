/**
 * Compares the configuration in an Auth0 Deploy CLI export with what Udibo's
 * hosted identity service offers, one check per setting. Pure: it takes the
 * parsed export and returns findings, and every value it repeats goes through
 * `safeText`, `safeUrl` or `settingName`.
 */

import { SUPPORTED_DEPLOY_CLI_MAJOR, safeText, safeUrl, settingName } from "./auth0-config-file.mjs";

/** The day the comparison was last checked against Udibo's public guides. */
export const CAPABILITIES_CHECKED = "2026-12-23";

/**
 * What a check concludes, worst first:
 * - `blocks`: Udibo has nothing that does this, so whatever relies on it can't
 *   move until you replace it.
 * - `unknown`: the export doesn't hold enough to tell.
 * - `decide`: a person has to choose or change something.
 * - `maps`: a Udibo setting does the same.
 */
export const STATUSES = ["blocks", "unknown", "decide", "maps"];

const DOCS = "https://www.udibo.com/docs/identity";
const GUIDES = {
  accountProtection: `${DOCS}/account-protection`,
  allowedOrigins: `${DOCS}/applications#allow-browser-origins`,
  apiAccess: `${DOCS}/applications#choose-how-your-api-validates-tokens`,
  apis: `${DOCS}/apis`,
  branding: `${DOCS}/branding`,
  callbacks: `${DOCS}/applications#register-the-callback-exactly`,
  clientType: `${DOCS}/applications#choose-the-client-type`,
  consent: `${DOCS}/applications#when-people-see-the-consent-screen`,
  email: `${DOCS}/email`,
  grants: `${DOCS}/applications#select-grants-and-identity-scopes`,
  import: `${DOCS}/user-import`,
  lifetimes: `${DOCS}/applications#set-token-lifetimes`,
  logout: `${DOCS}/applications#register-where-sign-out-returns`,
  machine: `${DOCS}/applications#register-a-machine-application`,
  mfa: `${DOCS}/mfa`,
  migrate: `${DOCS}/migrate`,
  oidcConnector: `${DOCS}/social-login#generic-oidc`,
  organizations: `${DOCS}/organizations`,
  passkeys: `${DOCS}/passkeys`,
  passwordless: `${DOCS}/passwordless`,
  passwordMigration: `${DOCS}/password-migration`,
  permissions: `${DOCS}/permissions`,
  protectedResources: `${DOCS}/protected-resources`,
  saml: `${DOCS}/saml`,
  scim: `${DOCS}/scim`,
  signIn: `${DOCS}/sign-in-methods`,
  signUpFields: `${DOCS}/signup-fields`,
  social: `${DOCS}/social-login#setting-up-a-connector`,
  sso: `${DOCS}/sso`,
  tokenAlgorithms: `${DOCS}/jwt-access-tokens#signing-algorithms-and-post-quantum-cryptography`,
  tokenExchange: `${DOCS}/apis#act-for-a-signed-in-person-from-another-service`,
  webhooks: `${DOCS}/webhooks`,
  whoSignsIn: `${DOCS}/applications#choose-who-signs-in`,
};

const NOT_OFFERED = "not offered";
const AWAITING_ROLLOUT = "awaiting rollout";

const SHAPES = {
  text: (value) => typeof value === "string",
  flag: (value) => typeof value === "boolean",
  number: (value) => typeof value === "number" && Number.isFinite(value),
  texts: (value) => Array.isArray(value) && value.every((entry) => typeof entry === "string"),
  records: (value) => Array.isArray(value) && value.every(isRecord),
  record: isRecord,
};

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
}

function isEmpty(value) {
  if (value === undefined || value === null || value === "" || value === false) return true;
  return typeof value === "object" && !(value instanceof Date) && Object.keys(value).length === 0;
}

/** The settings of `value` that `assessed` doesn't name. One set to false is included, since a check may be on by default. */
const unassessed = (value, assessed) => Object.keys(value).filter((key) => !assessed.includes(key) && (value[key] === false || !isEmpty(value[key]))).map(settingName).sort();

const count = (number, noun, plural = `${noun}s`) => `${number} ${number === 1 ? noun : plural}`;
const names = (values) => values.map((value) => `“${value}”`).join(", ");

/** One application, API, connection or other entry of the export, with the checks made on it. */
class Entry {
  #value;
  #read = new Set();

  constructor(label, line, value) {
    this.label = label;
    this.line = line;
    this.#value = isRecord(value) ? value : {};
    this.checks = [];
    if (!isRecord(value)) {
      this.add("unknown", "This entry is not shaped like a Deploy CLI entry, so nothing in it was assessed.", { next: "Export the tenant again and compare this line." });
    }
  }

  add(status, reason, { next, guide, udibo } = {}) {
    this.checks.push({ status, reason, ...(udibo ? { udibo } : {}), ...(next ? { next } : {}), ...(guide ? { guide } : {}) });
  }

  /** The setting `key`, or undefined when it is unset. A value of another shape than `shape` is reported and read as unset. */
  read(key, shape) {
    this.#read.add(key);
    const value = this.#value[key];
    if (value === undefined || value === null) return undefined;
    if (SHAPES[shape](value)) return value;
    this.add("unknown", `The setting ${key} has a shape this check doesn't know, so it was not assessed.`, { next: "Compare it with the setting in the Auth0 dashboard." });
    return undefined;
  }

  has(key) {
    return this.#value[key] !== undefined && this.#value[key] !== null;
  }

  /** Marks settings that change nothing about a move, such as a description. */
  ignore(...keys) {
    for (const key of keys) this.#read.add(key);
  }

  /** Reports the settings no check looked at, so none is dropped in silence. */
  reportUnread() {
    const unread = unassessed(this.#value, [...this.#read]);
    if (unread.length === 0) return;
    this.add("unknown", `Not assessed: ${unread.join(", ")}.`, { next: "Find out what relies on each of these settings before the move." });
  }
}

class Report {
  constructor(config) {
    this.config = config;
    this.groups = new Map();
  }

  group(title) {
    if (!this.groups.has(title)) this.groups.set(title, []);
    return this.groups.get(title);
  }

  /** Adds an entry for the value at `path` in the export, or for the whole report when `path` is undefined. */
  entry(title, label, path, value = {}) {
    const entry = new Entry(label, path && this.config.lineOf(path), value);
    this.group(title).push(entry);
    return entry;
  }

  /** The entries of a list section; a section of another shape is reported and read as empty. */
  list(section, title) {
    const value = this.config.sections[section];
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    this.entry(title, `Section ${section}`, [section]).add("unknown", "This section is not a list, so nothing in it was assessed.", { next: "Export the tenant again." });
    return [];
  }

  /** The values of `key` across a list section, for checking that a reference resolves. */
  known(section, key) {
    const value = this.config.sections[section];
    return Array.isArray(value) ? new Set(value.filter(isRecord).map((entry) => entry[key]).filter((name) => typeof name === "string")) : undefined;
  }
}

/** Reports the references in `wanted` that `known` doesn't hold; an absent section leaves all of them unresolved. */
function checkReferences(entry, wanted, known, what, section) {
  const missing = wanted.filter((name) => !known?.has(name));
  if (missing.length === 0) return;
  entry.add("unknown", `${count(missing.length, `${what} it refers to is`, `${what}s it refers to are`)} not in the export's ${section} section.`, {
    next: `Export ${section} too, and check that nothing was excluded.`,
  });
}

const LOOPBACK = /^\[::1\]$|^127\.0\.0\.1$/;
const REFUSED_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "blob:", "file:", "ws:", "wss:"]);

/** Sorts one redirect or sign-out URL by what Udibo's registration rules do with it. */
function classifyUrl(text, { signOut }) {
  if (/[{}]/.test(text)) return "placeholder";
  if (text.includes("*")) return "wildcard";
  let url;
  try {
    url = new URL(text);
  } catch {
    return "invalid";
  }
  if (text !== text.trim() || url.username || url.password || url.hash) return "refused";
  if (url.protocol === "https:") return "maps";
  if (url.protocol === "http:") return LOOPBACK.test(url.hostname) ? "maps" : "development";
  if (signOut || REFUSED_SCHEMES.has(url.protocol) || !url.host) return "refused";
  return "maps";
}

const URL_CHECKS = {
  maps: ["maps", (list) => `Register as written: ${list}.`],
  development: ["decide", (list) => `Plain http is accepted only on a Development application: ${list}.`, "Register a separate Development application for local addresses."],
  wildcard: ["decide", (list) => `Wildcards are refused on a Production application, and never accepted for sign-out: ${list}.`, "List each production address in full. A Development application accepts one wildcard label in a callback."],
  placeholder: ["decide", (list) => `Udibo fills in no placeholder such as an organization name: ${list}.`, "List each address in full, or return to one address and choose the organization there."],
  refused: ["decide", (list) => `Udibo refuses this form of address: ${list}.`, "Use an https address, or for a native app's callback a scheme with a host, such as myapp://callback."],
  invalid: ["unknown", (list) => `Not an absolute URL: ${list}.`, "Check the value in the Auth0 dashboard."],
};

const MAX_REGISTERED_URLS = 100;

function checkUrls(entry, what, urls, { signOut, guide }) {
  const kinds = Map.groupBy(new Set(urls), (url) => classifyUrl(url, { signOut }));
  for (const [kind, [status, reason, next]] of Object.entries(URL_CHECKS)) {
    const list = kinds.get(kind);
    if (list) entry.add(status, `${what}. ${reason(list.map(safeUrl).join(", "))}`, { next, guide });
  }
  if (urls.length > MAX_REGISTERED_URLS) {
    entry.add("decide", `${what}. The application lists ${urls.length} addresses, and one write to Udibo can name at most ${MAX_REGISTERED_URLS}.`, { next: "Remove addresses nothing uses, or split the application.", guide });
  }
}

const APP_TYPES = {
  spa: "a public application, with no client secret",
  native: "a public application, with no client secret",
  regular_web: "a confidential application, with a new client secret",
  non_interactive: "a machine application",
};

const PASSWORDLESS_GRANT = "http://auth0.com/oauth/grant-type/passwordless/otp";
const GRANT_CHECKS = {
  authorization_code: ["maps", "Authorization code"],
  refresh_token: ["maps", "Refresh token"],
  client_credentials: ["maps", "Client credentials"],
  implicit: ["decide", "Udibo doesn't offer the implicit grant. Auth0 can list it on an application that never uses it.", "Check whether the application asks for response_type=token or id_token. If it does, move it to authorization code with PKCE first."],
  "urn:ietf:params:oauth:grant-type:device_code": ["decide", "Udibo doesn't offer the device code grant. Auth0 can list it on an application that never uses it.", "Check whether a device signs in this way. If one does, it needs another sign-in before the move."],
  "urn:ietf:params:oauth:grant-type:token-exchange": ["decide", "Udibo offers token exchange only to a confidential application, for a person's access token.", "Compare each exchange the application makes with the guide.", GUIDES.tokenExchange],
  password: ["blocks", "The application may collect passwords itself (the password grant). Udibo accepts passwords only on its hosted sign-in page.", "Move the application to authorization code with PKCE."],
  "http://auth0.com/oauth/grant-type/password-realm": ["blocks", "The application may collect passwords itself (the password-realm grant). Udibo accepts passwords only on its hosted sign-in page.", "Move the application to authorization code with PKCE."],
  [PASSWORDLESS_GRANT]: ["blocks", "The application may collect emailed or texted codes itself. Udibo takes sign-in codes only on its hosted pages.", "Move the application to authorization code with PKCE."],
  "http://auth0.com/oauth/grant-type/mfa-otp": ["blocks", "The application may run the second factor itself. Udibo asks for it only on its hosted pages.", "Move the application to authorization code with PKCE."],
  "http://auth0.com/oauth/grant-type/mfa-oob": ["blocks", "The application may run the second factor itself. Udibo asks for it only on its hosted pages.", "Move the application to authorization code with PKCE."],
  "http://auth0.com/oauth/grant-type/mfa-recovery-code": ["blocks", "The application may run the second factor itself. Udibo asks for it only on its hosted pages.", "Move the application to authorization code with PKCE."],
  "urn:openid:params:grant-type:ciba": ["blocks", "Udibo doesn't offer backchannel sign-in requests (CIBA).", "Find what starts these requests and replace it."],
};

function checkGrants(entry, grants) {
  const mapped = [];
  for (const grant of new Set(grants)) {
    if (!Object.hasOwn(GRANT_CHECKS, grant)) {
      entry.add("unknown", `The grant ${safeText(grant)} is not one this check knows.`, { next: "Find out what the application uses it for.", guide: GUIDES.grants });
      continue;
    }
    const [status, reason, next, guide = GUIDES.grants] = GRANT_CHECKS[grant];
    if (status === "maps") mapped.push(reason);
    else entry.add(status, reason, { next, guide, udibo: status === "blocks" || !guide.includes("act-for") ? NOT_OFFERED : undefined });
  }
  if (mapped.length > 0) entry.add("maps", `Grants to select: ${mapped.join(", ")}.`, { guide: GUIDES.grants });
  if (grants.includes("client_credentials") && grants.includes("authorization_code")) {
    entry.add("decide", "One Udibo application can't hold both Client credentials and Authorization code.", { next: "Register the machine part as its own application.", guide: GUIDES.machine });
  }
}

const DAY = 24 * 60 * 60;

function checkRefreshTokens(entry, settings) {
  if (settings.rotation_type === "non-rotating") {
    entry.add("decide", "Refresh tokens don't rotate at Auth0. Udibo replaces the refresh token on every refresh.", { next: "Check that the application stores the new refresh token each time.", guide: GUIDES.lifetimes });
  }
  const idle = settings.idle_token_lifetime;
  if (settings.infinite_idle_token_lifetime === true || (typeof idle === "number" && idle > 30 * DAY)) {
    entry.add("decide", "A refresh token can sit unused for longer than the 30 days Udibo allows.", { next: "Plan for people who return after 30 days to sign in again.", guide: GUIDES.lifetimes });
  }
  const total = settings.token_lifetime;
  if (settings.expiration_type === "expiring" && settings.infinite_token_lifetime !== true && typeof total === "number" && total > 365 * DAY) {
    entry.add("decide", "Refreshes can last for more than the 365 days Udibo's longest cap allows.", { next: "Choose a cap up to 365 days, or none.", guide: GUIDES.lifetimes });
  }
  const unread = unassessed(settings, ["rotation_type", "expiration_type", "leeway", "token_lifetime", "infinite_token_lifetime", "idle_token_lifetime", "infinite_idle_token_lifetime"]);
  for (const key of ["token_lifetime", "idle_token_lifetime"]) if (!isEmpty(settings[key]) && typeof settings[key] !== "number") unread.push(key);
  if (unread.length > 0) entry.add("unknown", `Refresh token settings not assessed: ${unread.join(", ")}.`, { next: "Find out what relies on them." });
}

function checkApplications(report) {
  const title = "Applications and callbacks";
  for (const [index, client] of report.list("clients", title).entries()) {
    const entry = report.entry(title, `Application ${names([safeText(client?.name ?? "unnamed")])}`, ["clients", index], client);
    entry.ignore("name", "client_id", "description", "logo_uri", "sso", "sso_disabled", "custom_login_page_on");

    const type = entry.read("app_type", "text");
    const machine = type === "non_interactive";
    const isPublic = type === "spa" || type === "native";
    if (type === undefined) entry.add("unknown", "The export doesn't say what type of application this is.", { next: "Look up its type in the Auth0 dashboard.", guide: GUIDES.clientType });
    else if (Object.hasOwn(APP_TYPES, type)) entry.add("maps", `Register it as ${APP_TYPES[type]}.`, { guide: GUIDES.clientType });
    else entry.add("unknown", `The application type ${safeText(type)} is not one this check knows.`, { next: "Find out what this application does.", guide: GUIDES.clientType });

    const method = entry.read("token_endpoint_auth_method", "text");
    if (method !== undefined && !["none", "client_secret_post", "client_secret_basic"].includes(method)) {
      entry.add("unknown", `The client authentication method ${safeText(method)} is not one this check knows.`, { next: "Check how the application authenticates." });
    } else if ((method === "none" && !isPublic && type !== undefined) || (method?.startsWith("client_secret") && isPublic)) {
      entry.add("decide", "The application's type and its client authentication method disagree about whether it can keep a secret.", { next: "Decide whether it runs on a server you control, and register it to match.", guide: GUIDES.clientType });
    }
    if (!isEmpty(entry.read("client_authentication_methods", "record"))) {
      entry.add("blocks", "The application authenticates with a signed assertion or a certificate. Udibo accepts a client secret or a public client.", { udibo: NOT_OFFERED, next: "Change it to a client secret, or to a public client with PKCE.", guide: GUIDES.clientType });
    }

    const callbacks = entry.read("callbacks", "texts") ?? [];
    if (callbacks.length > 0) checkUrls(entry, "Callbacks", callbacks, { signOut: false, guide: GUIDES.callbacks });
    else if (!machine) entry.add("unknown", "The export lists no callback for this application.", { next: "Check whether anyone signs in through it.", guide: GUIDES.callbacks });
    const signOutUrls = entry.read("allowed_logout_urls", "texts") ?? [];
    if (signOutUrls.length > 0) checkUrls(entry, "Sign-out addresses", signOutUrls, { signOut: true, guide: GUIDES.logout });

    const origins = [...new Set([...(entry.read("web_origins", "texts") ?? []), ...(entry.read("allowed_origins", "texts") ?? [])])];
    if (origins.length > 0) {
      const callbackOrigins = new Set(callbacks.filter((url) => URL.canParse(url)).map((url) => new URL(url).origin));
      const extra = origins.filter((origin) => !callbackOrigins.has(origin.replace(/\/$/, "")));
      if (!isPublic) entry.add("decide", "It lists browser origins, which Udibo accepts only on a public application.", { next: "Check whether a page calls the token endpoint. If one does, register that page as a public application.", guide: GUIDES.allowedOrigins });
      else if (extra.length === 0) entry.add("maps", "Its browser origins are the origins of its callbacks, which need no separate setting.", { guide: GUIDES.allowedOrigins });
      else {
        const kinds = Map.groupBy(extra, (origin) => {
          const kind = classifyUrl(origin, { signOut: true });
          return kind === "maps" && !origin.startsWith("https:") ? "development" : kind;
        });
        for (const [kind, list] of kinds) {
          const shown = list.map(safeUrl).join(", ");
          if (kind === "maps") entry.add("maps", `Add as allowed origins, with no path or trailing slash: ${shown}.`, { guide: GUIDES.allowedOrigins });
          else if (kind === "development") entry.add("decide", `A plain http origin is accepted only on a Development application: ${shown}.`, { next: "Register a separate Development application for local addresses.", guide: GUIDES.allowedOrigins });
          else if (kind === "wildcard" || kind === "placeholder") entry.add("decide", `Allowed origins take no wildcard or placeholder: ${shown}.`, { next: "List each origin in full.", guide: GUIDES.allowedOrigins });
          else entry.add("decide", `Udibo refuses this form of origin: ${shown}.`, { next: "Give the scheme, host and port of an https page.", guide: GUIDES.allowedOrigins });
        }
      }
    }

    const grants = entry.read("grant_types", "texts");
    if (grants === undefined) entry.add("unknown", "The export doesn't list the application's grants.", { next: "Look them up in the Auth0 dashboard.", guide: GUIDES.grants });
    else checkGrants(entry, grants);

    const refresh = entry.read("refresh_token", "record");
    if (refresh && grants?.includes("refresh_token")) checkRefreshTokens(entry, refresh);

    const jwt = entry.read("jwt_configuration", "record");
    if (jwt?.alg === "HS256") entry.add("decide", "Auth0 signs its ID tokens with the client secret (HS256). Udibo signs them with a key pair.", { next: "Have the application verify ID tokens with the tenant's published keys.", guide: GUIDES.tokenAlgorithms });
    else if (jwt?.alg !== undefined) entry.add("decide", `Its ID tokens are signed with ${safeText(jwt.alg)} at Auth0 and with ES256 by default at Udibo.`, { next: "Check that the application takes the algorithm from discovery and doesn't pin one.", guide: GUIDES.tokenAlgorithms });

    if (!machine) checkWhoSignsIn(entry);

    const firstParty = entry.read("is_first_party", "flag");
    if (firstParty !== undefined && !machine) entry.add("maps", firstParty ? "Register it as first-party, so people see no consent screen." : "Register it as third-party. People approve it again at Udibo.", { guide: GUIDES.consent });
    if (entry.read("oidc_conformant", "flag") === false) entry.add("decide", "It uses Auth0's older, non-standard sign-in behavior.", { next: "Turn on OIDC conformance at Auth0 and fix what breaks before you change issuers." });
    if (entry.read("custom_login_page", "text") && client.custom_login_page_on !== false) {
      entry.add("decide", "It has its own sign-in page HTML. Udibo's sign-in page takes branding settings, not HTML.", { udibo: NOT_OFFERED, next: "Check what the page adds beyond looks, such as extra fields or scripts.", guide: GUIDES.branding });
    }
    if (entry.read("cross_origin_authentication", "flag") === true) {
      entry.add("decide", "It may show its own sign-in form (cross-origin authentication). Udibo signs people in only on its hosted pages.", { udibo: NOT_OFFERED, next: "Check whether the application embeds a form. If it does, redirect to the hosted page.", guide: GUIDES.signIn });
    }
    entry.ignore("cross_origin_loc");
    for (const addon of Object.keys(entry.read("addons", "record") ?? {}).sort()) {
      const federation = addon === "samlp" || addon === "wsfed";
      entry.add(federation ? "blocks" : "unknown", federation ? "The application signs people in with SAML or WS-Federation. Udibo signs people in to applications with OpenID Connect only." : `The add-on ${settingName(addon)} was not assessed.`, {
        ...(federation ? { udibo: NOT_OFFERED, guide: GUIDES.saml } : {}),
        next: federation ? "Move the application to OpenID Connect, or keep it on a provider that issues SAML assertions." : "Find out what uses it.",
      });
    }
    for (const key of ["oidc_logout", "oidc_backchannel_logout"]) {
      if (!isEmpty(entry.read(key, "record"))) entry.add("blocks", "It may receive back-channel logout tokens. Udibo doesn't send them.", { udibo: NOT_OFFERED, next: "Check whether the application ends sessions this way, and decide how it will learn of a sign-out.", guide: `${DOCS}/oidc-back-channel-logout` });
    }
    if (!isEmpty(entry.read("client_metadata", "record"))) entry.add("decide", "It has metadata that login code or your own scripts may read. It isn't copied.", { next: "Search your code and Actions for what reads it." });
    entry.reportUnread();
  }
}

const WHO_SIGNS_IN = {
  deny: "Anyone with an account",
  allow: "Both",
  require: "Only members of an organization",
};

function checkWhoSignsIn(entry) {
  const usage = entry.read("organization_usage", "text");
  if (usage === undefined) return;
  if (Object.hasOwn(WHO_SIGNS_IN, usage)) entry.add("maps", `For “Who signs in?”, choose “${WHO_SIGNS_IN[usage]}”.`, { guide: GUIDES.whoSignsIn });
  else entry.add("unknown", `The organization setting ${safeText(usage)} is not one this check knows.`, { guide: GUIDES.whoSignsIn });
  const prompt = entry.read("organization_require_behavior", "text");
  if (usage === "require" && prompt !== "post_login_prompt") {
    entry.add("decide", "The application names the organization, or asks for it, before sign-in. Udibo can take it as a parameter or ask after sign-in.", { next: "Test which organization each sign-in opens, with a person who belongs to two.", guide: `${DOCS}/applications#choose-the-organization-at-sign-in` });
  }
}

const PERMISSION_KEY = /^[a-z][a-z0-9.:_-]{0,119}$/;
const MAX_PERMISSIONS = 500;

const scopeNames = (api) => (Array.isArray(api?.scopes) ? api.scopes : []).map((scope) => scope?.value ?? scope?.name);

function checkApis(report) {
  const title = "APIs, audiences and scopes";
  const scopesByApi = new Map((Array.isArray(report.config.sections.resourceServers) ? report.config.sections.resourceServers : []).filter(isRecord).map((api) => [api.identifier, new Set(scopeNames(api))]));
  const uses = Map.groupBy([...scopesByApi.values()].flatMap((scopes) => [...scopes]), (scope) => scope);
  const isShared = (scope) => (uses.get(scope)?.length ?? 0) > 1;
  const permissions = new Set();
  for (const [index, api] of report.list("resourceServers", title).entries()) {
    const entry = report.entry(title, `API ${names([safeText(api?.name ?? "unnamed")])}`, ["resourceServers", index], api);
    entry.ignore("name", "skip_consent_for_verifiable_first_party_clients", "allow_offline_access", "client_id");
    const audience = entry.read("identifier", "text");
    if (entry.read("is_system", "flag") === true || /^https:\/\/[^/]+\/(api\/v2|me|my-org)\/$/.test(audience ?? "")) {
      entry.add("decide", "This is one of Auth0's own APIs. Nothing at Udibo answers its calls.", { next: "List the scripts and services that call it, and rewrite each against Udibo's APIs.", guide: GUIDES.apis });
      continue;
    }
    if (audience === undefined) entry.add("unknown", "The export doesn't give this API's audience.", { next: "Look it up in the Auth0 dashboard." });
    else entry.add("maps", `Keep the audience ${safeUrl(audience)} by setting it on each application that calls the API.`, { guide: GUIDES.apiAccess });
    if (/^https:\/\/[^?#@]+$/.test(audience ?? "")) {
      entry.add("decide", "An application that calls more than one API needs each registered as a protected resource, where tokens last at most 1 hour.", { next: "Count the APIs each application calls.", guide: GUIDES.protectedResources });
    } else if (audience !== undefined) {
      entry.add("decide", "A Udibo application has one audience, and this one can't be a protected resource because it is not a plain https URL.", { next: "Check that no application that calls this API also calls another.", guide: GUIDES.protectedResources });
    }

    const scopes = scopeNames({ scopes: entry.read("scopes", "records") });
    const valid = scopes.filter((scope) => typeof scope === "string" && PERMISSION_KEY.test(scope));
    for (const scope of valid) permissions.add(scope);
    const [own, shared] = [valid.filter((scope) => !isShared(scope)), valid.filter(isShared)];
    if (own.length > 0) entry.add("maps", `${count(own.length, "scope")} can be registered as ${own.length === 1 ? "a permission" : "permissions"} under the same ${own.length === 1 ? "name" : "names"}: ${own.map(safeText).join(", ")}.`, { guide: GUIDES.permissions });
    if (shared.length > 0) entry.add("decide", `Another API has ${shared.length === 1 ? "a scope" : "scopes"} of the same name: ${shared.map(safeText).join(", ")}. A Udibo permission belongs to the whole tenant, so one name would give access to both APIs.`, { next: "Give each API's permission its own name, and change the API to check it.", guide: GUIDES.permissions });
    if (scopes.length > valid.length) entry.add("decide", `${count(scopes.length - valid.length, "scope")} can't keep ${scopes.length - valid.length === 1 ? "its name" : "their names"}. A Udibo permission starts with a lowercase letter and uses lowercase letters, digits and . : _ -`, { next: "Choose new names, and change the API to check them.", guide: GUIDES.permissions });
    if (scopes.length > 0) entry.add("decide", "Udibo puts what a person may do in the token's permissions claim, not in its scope.", { next: "Change the API to read permissions, and test one request it must refuse.", guide: GUIDES.permissions });

    const algorithm = entry.read("signing_alg", "text");
    if (algorithm === "HS256") entry.add("decide", "The API checks tokens with a shared secret (HS256). Udibo signs them with a key pair.", { next: "Change the API to verify with the tenant's published keys.", guide: GUIDES.tokenAlgorithms });
    else if (algorithm !== undefined) entry.add("decide", `The API's tokens are signed with ${safeText(algorithm)} at Auth0 and with ES256 by default at Udibo.`, { next: "Check that the API doesn't accept one algorithm only, and that it accepts the token type at+jwt.", guide: GUIDES.apiAccess });
    entry.ignore("signing_secret");
    const lifetimes = [entry.read("token_lifetime", "number"), entry.read("token_lifetime_for_web", "number")].filter((value) => value !== undefined);
    if (lifetimes.some((lifetime) => lifetime > DAY)) entry.add("decide", "Its access tokens last longer than the 1 day Udibo allows.", { next: "Use a refresh token, and choose a shorter lifetime.", guide: GUIDES.lifetimes });
    else if (lifetimes.length > 0) entry.add("maps", "Its access token lifetime fits an application's setting. A protected resource allows at most 1 hour.", { guide: GUIDES.lifetimes });
    const enforced = entry.read("enforce_policies", "flag");
    const dialect = entry.read("token_dialect", "text");
    if (enforced === false && scopes.length > 0) entry.add("decide", "Auth0 doesn't check roles for this API, so any person may be granted the scopes an application asks for.", { next: "Decide who should hold each permission before you assign roles.", guide: GUIDES.permissions });
    if (dialect !== undefined && !["access_token", "access_token_authz", "rfc9068_profile", "rfc9068_profile_authz"].includes(dialect)) entry.add("unknown", `The token profile ${safeText(dialect)} is not one this check knows.`);
    entry.reportUnread();
  }
  if (permissions.size > MAX_PERMISSIONS) report.entry(title, "All APIs together").add("blocks", `The APIs define ${permissions.size} different scopes, and a Udibo tenant holds at most ${MAX_PERMISSIONS} permissions.`, { next: "Remove or combine scopes.", guide: GUIDES.permissions });

  const clients = report.known("clients", "name");
  const audiences = report.known("resourceServers", "identifier");
  for (const [index, grant] of report.list("clientGrants", title).entries()) {
    const client = safeText(grant?.client_id ?? "every third-party application");
    const entry = report.entry(title, `API access for ${names([client])}`, ["clientGrants", index], grant);
    const [clientName, audience] = [entry.read("client_id", "text"), entry.read("audience", "text")];
    if (clientName !== undefined) checkReferences(entry, [clientName], clients, "application", "clients");
    if (audience !== undefined && !/\/api\/v2\/$/.test(audience)) checkReferences(entry, [audience], audiences, "API", "resourceServers");
    const scopes = entry.read("scope", "texts") ?? [];
    const all = entry.read("allow_all_scopes", "flag") === true;
    const subject = entry.read("subject_type", "text") ?? "client";
    if (subject === "client") {
      entry.add("decide", `A machine application may ask for ${all ? "every scope" : count(scopes.length, "scope")} of this API. At Udibo, a machine application's allowed scopes cover Udibo's own APIs only.`, {
        next: "Have your API decide what this caller may do from the token's client_id and audience.",
        guide: GUIDES.machine,
      });
    } else {
      entry.add("decide", "This limits what an application may ask for when a person signs in. At Udibo the person's permissions decide.", { next: "Check that no one gains access through this application.", guide: GUIDES.permissions });
    }
    entry.reportUnread();
  }

  const roles = report.list("roles", title);
  for (const [index, role] of roles.entries()) {
    const entry = report.entry(title, `Role ${names([safeText(role?.name ?? "unnamed")])}`, ["roles", index], role);
    entry.ignore("name", "description", "type");
    const held = entry.read("permissions", "records") ?? [];
    const unresolved = held.filter((permission) => !scopesByApi.get(permission.resource_server_identifier)?.has(permission.permission_name));
    const renamed = held.filter((permission) => !unresolved.includes(permission) && (isShared(permission.permission_name) || !PERMISSION_KEY.test(permission.permission_name)));
    if (unresolved.length > 0) entry.add("unknown", `${count(unresolved.length, "permission it holds is", "permissions it holds are")} not among the scopes of an API in the export.`, { next: "Find out what each one allows. Udibo refuses a role that names a permission you haven't registered.", guide: GUIDES.permissions });
    if (renamed.length > 0) entry.add("decide", `${count(renamed.length, "permission it holds needs", "permissions it holds need")} a new name at Udibo.`, { next: "Use the names you choose for its APIs.", guide: GUIDES.permissions });
    if (unresolved.length + renamed.length === 0) entry.add("maps", `Create the role with ${count(held.length, "permission")}. Who holds it is not in the export.`, { guide: GUIDES.permissions });
    const used = held.map((permission) => permission.resource_server_identifier).filter((identifier) => typeof identifier === "string");
    if (used.length > 0) checkReferences(entry, [...new Set(used)], audiences, "API", "resourceServers");
    entry.reportUnread();
  }
}

const SOCIAL_PRESETS = { "google-oauth2": "Google", github: "GitHub", apple: "Apple" };
const OIDC_CAPABLE = new Set(["oidc", "okta", "waad", "google-apps"]);
const SAML_OR_DIRECTORY = new Set(["samlp", "adfs", "pingfederate", "ad", "auth0-adldap", "sharepoint", "office365"]);
const OTHER_SOCIAL = new Set([
  "amazon", "baidu", "bitbucket", "box", "daccount", "dropbox", "dwolla", "evernote", "evernote-sandbox", "exact", "facebook", "fitbit", "instagram", "line", "linkedin", "miicard", "oauth1", "oauth2", "paypal", "paypal-sandbox", "planningcenter", "renren", "salesforce", "salesforce-community", "salesforce-sandbox", "shop", "shopify", "soundcloud", "thecity", "thecity-sandbox", "thirtysevensignals", "twitter", "untappd", "vkontakte", "weibo", "windowslive", "wordpress", "yahoo", "yammer", "yandex",
]);
const PROFILE_SCOPES = new Set(["openid", "profile", "email", "user:email", "read:user", "name"]);

function connectionStrategies(report) {
  const connections = report.config.sections.connections;
  return new Map(Array.isArray(connections) ? connections.filter(isRecord).map((connection) => [connection.name, connection.strategy]) : []);
}

function checkConnections(report) {
  const title = "Connections";
  const clients = report.known("clients", "name");
  for (const [index, database] of report.list("databases", title).entries()) checkDatabase(report.entry(title, "Database connection", ["databases", index], database), database, clients);

  for (const [index, connection] of report.list("connections", title).entries()) {
    const strategy = connection?.strategy;
    const entry = report.entry(title, `Connection of type ${safeText(strategy ?? "unknown")}`, ["connections", index], connection);
    entry.ignore("name", "display_name", "strategy", "realms", "is_domain_connection", "show_as_button", "metadata");
    const options = entry.read("options", "record") ?? {};
    checkEnabledClients(entry, clients);

    if (Object.hasOwn(SOCIAL_PRESETS, strategy)) {
      entry.add("maps", `Set up Udibo's ${SOCIAL_PRESETS[strategy]} connector with your own client, and add Udibo's callback at the provider.`, { guide: GUIDES.social });
      if (!options.client_id) entry.add("decide", "The export shows no client ID, so this connection may use Auth0's shared development keys.", { next: "Register your own client at the provider before you import anyone.", guide: GUIDES.social });
    } else if (OIDC_CAPABLE.has(strategy)) {
      entry.add(strategy === "oidc" ? "maps" : "decide", strategy === "oidc" ? "A generic OpenID Connect connector does this, offered to everyone on the tenant." : "Udibo reaches this provider through its generic OpenID Connect connector, offered to everyone on the tenant.", {
        next: "Check the provider's discovery document, and compare the subject it sends with the one Auth0 stored.",
        guide: GUIDES.oidcConnector,
      });
      if (!isEmpty(options.type) && options.type !== "back_channel") entry.add("decide", "Auth0 takes this provider's ID token through the browser. Udibo's connector exchanges a code from its server.", { next: "Check that the provider allows the authorization code flow, and get a client secret from it.", guide: GUIDES.oidcConnector });
      if (!isEmpty(options.domain_aliases) || !isEmpty(options.tenant_domain)) entry.add("decide", "It sends people to this provider by their email domain. Udibo can't do that until organization single sign-on is available.", { udibo: AWAITING_ROLLOUT, next: "Decide whether a button on the sign-in page is enough until then.", guide: GUIDES.sso });
    } else if (SAML_OR_DIRECTORY.has(strategy)) {
      entry.add("blocks", "It signs people in through SAML, WS-Federation or a directory agent. Udibo connects to OpenID Connect providers only.", { udibo: NOT_OFFERED, next: "Ask whoever runs that identity provider whether it can offer OpenID Connect instead.", guide: GUIDES.saml });
    } else if (strategy === "email") {
      entry.add("maps", "Turn on the emailed code or link.", { guide: GUIDES.passwordless });
      if (options.disable_signup !== true) entry.add("decide", "A new person can create an account with an emailed code at Auth0. At Udibo, codes and links sign in existing accounts only.", { next: "Choose how a new person signs up.", guide: `${GUIDES.passwordless}#plan-account-creation-before-going-email-only` });
    } else if (strategy === "sms") {
      entry.add("blocks", "It signs people in with a texted code. Udibo doesn't send texts.", { udibo: NOT_OFFERED, next: "Collect and verify an email address for each person before the move.", guide: GUIDES.signIn });
    } else if (OTHER_SOCIAL.has(strategy)) {
      entry.add("decide", "Udibo has no built-in connector for this provider. A generic connector works only if the provider supports OpenID Connect discovery.", { next: "Check the provider's discovery document. Without one, these people need another way to sign in.", guide: GUIDES.oidcConnector });
    } else {
      entry.add("unknown", "This connection type is not one this check knows.", { next: "Find out who signs in through it, and with which protocol." });
    }
    const extra = [options.scope].flat().filter((scope) => typeof scope === "string").flatMap((scope) => scope.split(/[\s,]+/)).filter((scope) => scope !== "" && !PROFILE_SCOPES.has(scope));
    if (extra.length > 0 && strategy !== "email") entry.add("decide", "It asks the provider for more than a profile, perhaps to call the provider's API with the person's token.", { next: "Find what uses that token. Your application needs its own way to get one.", guide: GUIDES.social });
    if (!isEmpty(options.scripts)) entry.add("unknown", "It runs your own code to read the person's profile. The code was not assessed.", { next: "Check what the code changes about the profile or the subject." });

    if (!isEmpty(entry.read("scim_configuration", "record")) || !isEmpty(entry.read("directory_provisioning_configuration", "record"))) {
      entry.add("blocks", "A directory creates and removes these accounts. Udibo has no directory provisioning.", { udibo: NOT_OFFERED, next: "Decide how someone who leaves the company will lose access.", guide: GUIDES.scim });
    }
    const assessed = ["client_id", "client_secret", "app_secret", "scope", "domain_aliases", "tenant_domain", "disable_signup", "scripts", "email", "profile", "name", "brute_force_protection", "issuer", "discovery_url", "authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri", "type", "schema_version", "icon_url"];
    const unread = SAML_OR_DIRECTORY.has(strategy) ? [] : unassessed(options, assessed);
    if (unread.length > 0) entry.add("unknown", `Connection options not assessed: ${unread.join(", ")}.`, { next: "Compare them with the connector's settings.", guide: GUIDES.social });
    entry.reportUnread();
  }
}

function checkEnabledClients(entry, clients) {
  const enabled = entry.read("enabled_clients", "texts");
  if (enabled === undefined) return;
  if (enabled.length === 0) entry.add("decide", "No application uses it.", { next: "Confirm that, then leave it behind." });
  else {
    checkReferences(entry, enabled, clients, "application", "clients");
    if (clients && enabled.length < clients.size) entry.add("decide", `Auth0 offers it to ${enabled.length} of ${clients.size} applications. Udibo offers a sign-in method to every application on the tenant.`, { next: "Decide whether every application may offer it.", guide: GUIDES.signIn });
  }
}

function checkDatabase(entry, database, clients) {
  entry.ignore("name", "display_name", "strategy", "realms", "is_domain_connection", "metadata");
  const options = entry.read("options", "record") ?? {};
  checkEnabledClients(entry, clients);
  entry.add("unknown", "The export has no users and no password hashes.", { next: "Plan how each group of people will sign in the first time.", guide: `${GUIDES.migrate}#4-choose-a-credential-strategy` });
  if (options.enabledDatabaseCustomization === true || !isEmpty(options.customScripts)) {
    entry.add("decide", `Your own code checks passwords against another database${options.import_mode === true ? ", and copies each person into Auth0 at sign-in" : ""}. Udibo runs no such code, but can ask an endpoint you host at a person's first sign-in.`, { next: "Find out which people are only in the other database. An Auth0 export misses them.", guide: GUIDES.passwordMigration });
  }
  const signUpClosed = options.disable_signup === true;
  entry.add("maps", signUpClosed ? "Close self-serve sign-up." : "Open self-serve sign-up, if you want new people to join by themselves.", { guide: `${GUIDES.signIn}#decide-who-can-create-an-account` });
  const attributes = isRecord(options.attributes) ? options.attributes : {};
  const methods = isRecord(options.authentication_methods) ? options.authentication_methods : {};
  if (options.requires_username === true || attributes.username?.identifier?.active === true) entry.add("maps", "Set the login identifier to allow usernames.", { guide: `${GUIDES.signIn}#what-the-login-identifier-controls` });
  if (attributes.email?.unique === false) entry.add("decide", "Two people can have the same email address. A Udibo tenant allows each address once.", { next: "Find the people who share one, and choose an address for each before the import.", guide: `${GUIDES.import}#what-happens-to-each-record` });
  if (attributes.email?.identifier?.active === false) entry.add("decide", "People don't sign in with their email address.", { next: "Choose a login identifier they know, and check that each person has one.", guide: `${GUIDES.signIn}#what-the-login-identifier-controls` });
  if (methods.password?.enabled === false) entry.add("decide", "Password sign-in is turned off.", { next: "Turn passwords off at Udibo too, once people have another way in.", guide: GUIDES.signIn });
  if (Object.values(attributes).some((attribute) => attribute?.profile_required === true || !isEmpty(attribute?.signup) || !isEmpty(attribute?.validation))) entry.add("decide", "It says which details sign-up asks for and checks.", { next: "Compare them with Udibo's sign-up fields.", guide: GUIDES.signUpFields });
  if (options.mfa?.active === false) entry.add("decide", "The second factor is turned off for this connection. Udibo's policy covers the tenant or an organization.", { next: "Decide which policy these people should have.", guide: `${GUIDES.mfa}#setting-the-policy` });
  const unknownParts = [
    ...unassessed(attributes, ["email", "username", "phone_number"]),
    ...unassessed(methods, ["password", "passkey", "email_otp", "phone_otp"]),
    ...["attributes", "authentication_methods"].filter((key) => !isEmpty(options[key]) && !isRecord(options[key])),
  ];
  if (unknownParts.length > 0) entry.add("unknown", `Sign-in attributes or methods not assessed: ${unknownParts.join(", ")}.`, { next: "Find out who signs in with each." });
  if (attributes.phone_number?.identifier?.active === true || methods.phone_otp?.enabled === true) entry.add("blocks", "People can sign in with a phone number. Udibo has no phone sign-in.", { udibo: NOT_OFFERED, next: "Collect and verify an email address for each person before the move.", guide: GUIDES.signIn });
  if (methods.passkey?.enabled === true) entry.add("decide", "Turn on passkeys. The ones people have at Auth0 don't move.", { next: "Plan another way in for the first sign-in, then have people add a new passkey.", guide: GUIDES.passkeys });
  if (methods.email_otp?.enabled === true) entry.add("maps", "Turn on the emailed code.", { guide: GUIDES.passwordless });
  const passwordRules = ["passwordPolicy", "password_complexity_options", "password_dictionary", "password_history", "password_no_personal_info", "password_options"].filter((key) => !isEmpty(options[key]));
  if (passwordRules.length > 0) entry.add("decide", "It has password rules. Udibo sets its own per tenant.", { next: "Compare them, and set the policy before the first import.", guide: `${GUIDES.accountProtection}#set-the-password-policy` });
  const assessed = [...passwordRules, "enabledDatabaseCustomization", "customScripts", "import_mode", "disable_signup", "requires_username", "attributes", "authentication_methods", "brute_force_protection", "mfa", "strategy_version", "configuration", "bareConfiguration"];
  const unread = unassessed(options, assessed);
  if (unread.length > 0) entry.add("unknown", `Connection options not assessed: ${unread.join(", ")}.`, { next: "Find out what relies on them." });
  entry.reportUnread();
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function checkOrganizations(report) {
  const title = "Organizations";
  const strategies = connectionStrategies(report);
  const connections = new Set([...(report.known("connections", "name") ?? []), ...(report.known("databases", "name") ?? [])]);
  const clients = report.known("clients", "name");
  for (const [index, organization] of report.list("organizations", title).entries()) {
    const entry = report.entry(title, `Organization ${index + 1}`, ["organizations", index], organization);
    entry.ignore("name", "display_name");
    if (SLUG.test(organization?.name ?? "")) entry.add("maps", "Create the organization. Its Auth0 name can be its slug.", { guide: GUIDES.organizations });
    else entry.add("decide", "Create the organization with a new slug. Udibo's use lowercase letters, digits and single hyphens.", { next: "Keep a record of which organization became which.", guide: GUIDES.organizations });
    if (!isEmpty(entry.read("metadata", "record"))) entry.add("maps", "Its metadata fits an organization's metadata, which only your administrators can read.", { guide: `${GUIDES.organizations}#the-shape` });
    if (!isEmpty(entry.read("branding", "record"))) entry.add("decide", "It has its own branding. Udibo's hosted pages have one brand per tenant.", { udibo: NOT_OFFERED, next: "Tell the customer that the sign-in page will change.", guide: GUIDES.branding });

    const attached = entry.read("connections", "records") ?? [];
    const attachedNames = attached.map((connection) => connection.name).filter((name) => typeof name === "string");
    checkReferences(entry, attachedNames, connections, "connection", "connections and databases");
    if (attachedNames.length < attached.length) entry.add("unknown", "A connection it uses has no name in the export.", { next: "Look up the organization's connections in the Auth0 dashboard." });
    if (attachedNames.some((name) => OIDC_CAPABLE.has(strategies.get(name)))) entry.add("decide", "Its people sign in through their own company's provider. Udibo can only offer that provider to the whole tenant until organization single sign-on is available.", { udibo: AWAITING_ROLLOUT, next: "Decide whether this customer waits, or uses a tenant-wide connector.", guide: GUIDES.sso });
    if (attachedNames.some((name) => SAML_OR_DIRECTORY.has(strategies.get(name)))) entry.add("blocks", "Its people sign in through a SAML or directory connection, which Udibo doesn't have.", { udibo: NOT_OFFERED, next: "Keep this customer on Auth0 until they have another way to sign in.", guide: GUIDES.saml });
    if (attached.some((connection) => connection.assign_membership_on_login === true)) entry.add("decide", "Signing in makes someone a member. Udibo adds a member only through an invitation or your own backend.", { udibo: NOT_OFFERED, next: "Decide who will add new people to this organization.", guide: `${GUIDES.organizations}#inviting-members` });
    if (attached.some((connection) => connection.is_signup_enabled === true)) entry.add("decide", "New people can sign up through this organization. Udibo's sign-up creates an account in the tenant, not a member.", { next: "Decide who will add new people to this organization.", guide: `${GUIDES.organizations}#inviting-members` });
    const unread = [...new Set(attached.flatMap((connection) => unassessed(connection, ["name", "connection_id", "connection", "assign_membership_on_login", "is_signup_enabled", "show_as_button"])))];
    if (unread.length > 0) entry.add("unknown", `Settings of its connections not assessed: ${unread.join(", ")}.`, { next: "Find out what relies on each." });
    if (!isEmpty(entry.read("discovery_domains", "records"))) entry.add("decide", "It is found by email domain at sign-in. Udibo can't do that until organization single sign-on is available.", { udibo: AWAITING_ROLLOUT, next: "Have your application suggest the organization until then.", guide: `${GUIDES.organizations}#can-an-email-domain-choose-the-organization` });
    const machines = (entry.read("client_grants", "records") ?? []).map((grant) => grant.client_id).filter((name) => typeof name === "string");
    if (machines.length > 0) {
      checkReferences(entry, machines, clients, "application", "clients");
      entry.add("decide", `${count(machines.length, "machine application")} may act for this organization.`, { next: "Have your API decide which organizations each caller may reach.", guide: GUIDES.machine });
    }
    entry.add("unknown", "Its members and their roles are not in the export.", { next: "Export memberships from Auth0, and compare access after the move.", guide: `${GUIDES.migrate}#rehearse-the-account-mapping` });
    entry.reportUnread();
  }
}

/** When Auth0 runs each kind of login code: `decides` runs inside the request and can refuse it, `notifies` runs after it. */
const TRIGGERS = {
  "post-login": ["decides", "at each sign-in"],
  "credentials-exchange": ["decides", "when a machine application asks for a token"],
  "client-credentials-exchange": ["decides", "when a machine application asks for a token"],
  "pre-user-registration": ["decides", "before an account is created"],
  "password-reset-post-challenge": ["decides", "during a password reset"],
  "custom-token-exchange": ["decides", "when a token is exchanged"],
  "login-post-identifier": ["decides", "after someone enters their email or username"],
  "signup-post-identifier": ["decides", "after someone enters their email or username to sign up"],
  "post-credential-validation": ["decides", "after a password is checked"],
  "post-user-registration": ["notifies", "after an account is created"],
  "post-change-password": ["notifies", "after a password changes"],
  "send-phone-message": ["texts", "to send a text"],
};

const REFUSES = /\baccess\s*\??\.\s*deny\b|\brejected\s*\??\.\s*deny\b|\bapi\s*\??\.\s*validation\b|\bsession\s*\??\.\s*revoke\b|UnauthorizedError|\bcallback\s*\(\s*(?!null\b|undefined\b)[^\s)]|\bcb\s*\(\s*(?!null\b|undefined\b)[^\s)]|\bthrow\b/;
const CHANGES_TOKENS = /setCustomClaim|\b(?:idToken|accessToken)\s*\[|\b(?:addScope|removeScope)\b|accessToken\.scope/;
const ASKS_SECOND_FACTOR = /\bmultifactor\b|\bchallengeWith|\benrollWith/;
const REDIRECTS = /sendUserTo\b|\bcontext\.redirect\b/;
const CHANGES_PROFILE = /set(?:App|User)Metadata|update(?:App|User)Metadata/;

/** Assesses one piece of login code. The code is searched as text and never run or repeated. */
function checkLoginCode(entry, trigger, code) {
  const [effect, when] = Object.hasOwn(TRIGGERS, trigger ?? "") ? TRIGGERS[trigger] : [];
  if (effect === undefined) {
    entry.add("unknown", "It runs at a point this check doesn't know.", { next: "Find out when it runs, and whether it can refuse a sign-in." });
  } else if (effect === "texts") {
    entry.add("blocks", "It sends texts. Udibo sends no texts, for sign-in or for a second factor.", { udibo: NOT_OFFERED, next: "Move these people to email, an authenticator app or a passkey.", guide: GUIDES.signIn });
    return;
  } else if (effect === "notifies") {
    entry.add("decide", `It runs ${when} and can't refuse anything. A signed webhook can tell your server about the event.`, { next: "Rewrite it as a webhook receiver. Handle a delivery that arrives twice or late.", guide: GUIDES.webhooks });
  }
  if (code === undefined) {
    entry.add("unknown", "Its code file is missing from the export, so what it does was not assessed.", { next: "Export again, and keep the code files beside tenant.yaml." });
    if (effect === "decides") entry.add("unknown", `It runs ${when}, so it may refuse. A webhook can't replace a refusal.`, { next: "Read the code before you plan the move.", guide: GUIDES.webhooks });
    return;
  }
  if (effect === "decides" && REFUSES.test(code)) {
    entry.add("blocks", `It runs ${when} and its code appears to refuse some requests. Udibo runs no code there, and a webhook arrives after the decision, so it can't replace this.`, {
      udibo: NOT_OFFERED,
      next: "Enforce the rule in your application's backend, before it opens a session and on each request. Then test someone it must refuse.",
      guide: GUIDES.permissions,
    });
  } else if (effect === "decides") {
    entry.add("decide", `It runs ${when}, where it could refuse. A text search found no refusal, which doesn't prove there is none.`, { next: "Read the code. If it only sends a notification, a webhook can take over. If it refuses anyone, your backend must.", guide: GUIDES.webhooks });
  }
  if (CHANGES_TOKENS.test(code)) entry.add("decide", "It appears to change tokens. Udibo's carry the person's permissions and organization, and none of your own claims.", { udibo: NOT_OFFERED, next: "List the claims your applications and APIs read, and where each will come from.", guide: GUIDES.permissions });
  if (ASKS_SECOND_FACTOR.test(code)) entry.add("decide", "It appears to ask for a second factor under some condition.", { next: "Compare the condition with Udibo's policy for a tenant or an organization, and with asking from your application.", guide: GUIDES.mfa });
  if (REDIRECTS.test(code)) entry.add("decide", "It appears to send people to another page during sign-in.", { udibo: NOT_OFFERED, next: "Show that page from your application after sign-in.", guide: GUIDES.signUpFields });
  if (CHANGES_PROFILE.test(code)) entry.add("decide", "It appears to write to the person's metadata.", { next: "Write that data from your application.", guide: GUIDES.signUpFields });
}

function checkLoginCustomizations(report) {
  const title = "Login customizations";
  const triggers = report.config.sections.triggers;
  const bound = new Map();
  let allTriggersRead = isRecord(triggers);
  if (isRecord(triggers)) {
    const actions = report.known("actions", "name");
    for (const [trigger, bindings] of Object.entries(triggers)) {
      if (isEmpty(bindings)) continue;
      const entry = report.entry(title, `Trigger ${settingName(trigger)}`, ["triggers", trigger]);
      const used = (Array.isArray(bindings) ? bindings : []).map((binding) => binding?.action_name).filter((name) => typeof name === "string");
      if (!Array.isArray(bindings) || used.length < bindings.length) {
        allTriggersRead = false;
        entry.add("unknown", "What this trigger runs could not be read.", { next: "Look it up in the Auth0 dashboard." });
      }
      checkReferences(entry, used, actions, "Action", "actions");
      if (used.length > 0) entry.add("decide", `It runs ${count(used.length, "Action")} in order. Each one in the export is assessed below.`, { next: "Check whether a later one relies on an earlier one." });
      for (const name of used) bound.set(name, [...(bound.get(name) ?? []), trigger]);
    }
  } else if (!isEmpty(triggers)) {
    report.entry(title, "Section triggers", ["triggers"]).add("unknown", "This section has a shape this check doesn't know, so nothing says which Actions run.", { next: "Export the tenant again." });
  }

  for (const [index, action] of report.list("actions", title).entries()) {
    const entry = report.entry(title, `Action ${names([safeText(action?.name ?? "unnamed")])}`, ["actions", index], action);
    entry.ignore("name", "runtime", "status", "deployed", "id");
    const code = report.config.readCode(entry.read("code", "text"));
    const supported = (entry.read("supported_triggers", "records") ?? []).map((trigger) => trigger.id);
    const running = bound.get(action?.name);
    if (running === undefined) {
      if (allTriggersRead) entry.add("decide", "No trigger in the export runs it.", { next: "Confirm that it is unused, then leave it behind." });
      else entry.add("unknown", "The export doesn't say whether this Action runs, because its triggers are missing or unreadable.", { next: "Export triggers too." });
    }
    if (action?.deployed === false) entry.add("decide", "It has changes that are not deployed, so what runs can differ from this code.", { next: "Compare it with the deployed version." });
    for (const trigger of new Set(running ?? supported)) checkLoginCode(entry, trigger, code);
    if (running === undefined && supported.length === 0) checkLoginCode(entry, undefined, code);
    if (!isEmpty(entry.read("secrets", "records"))) entry.add("decide", "It uses secrets. They are not in this report.", { next: "Issue new ones for whatever replaces it." });
    if (!isEmpty(entry.read("dependencies", "records"))) entry.add("unknown", "It uses packages, which were not assessed.", { next: "Check what they do." });
    if (!isEmpty(entry.read("modules", "records"))) entry.add("unknown", "It uses shared Action modules, whose code was not assessed.", { next: "Read them for a refusal too." });
    entry.reportUnread();
  }

  for (const [section, kind] of [["rules", "Rule"], ["hooks", "Hook"]]) {
    for (const [index, item] of report.list(section, title).entries()) {
      const entry = report.entry(title, `${kind} ${names([safeText(item?.name ?? "unnamed")])}`, [section, index], item);
      entry.ignore("name", "order", "stage", "dependencies", "id");
      const enabled = entry.read("enabled", "flag");
      const trigger = section === "rules" ? "post-login" : entry.read("triggerId", "text");
      const code = report.config.readCode(entry.read("script", "text"));
      if (enabled === false) {
        entry.add("decide", "It is turned off.", { next: "Confirm that nothing needs it, then leave it behind." });
      } else checkLoginCode(entry, trigger, code);
      if (!isEmpty(entry.read("secrets", "record"))) entry.add("decide", "It uses secrets. They are not in this report.", { next: "Issue new ones for whatever replaces it." });
      entry.reportUnread();
    }
  }

  const pages = report.list("pages", title);
  for (const [index, page] of pages.entries()) {
    if (page?.enabled === false || (isEmpty(page?.html) && isEmpty(page?.url))) continue;
    report.entry(title, `Custom page ${names([safeText(page?.name ?? "unnamed")])}`, ["pages", index], page).add("decide", "It replaces one of Auth0's pages with your own HTML or address. Udibo's hosted pages take branding settings, not HTML. The page was not assessed.", { udibo: NOT_OFFERED, next: "Check what it adds beyond looks, such as extra fields or scripts.", guide: GUIDES.branding });
  }
}

function checkTenantSettings(report) {
  const title = "Tenant-wide settings";
  const { sections } = report.config;
  if (!isEmpty(sections.customDomains)) {
    report.entry(title, "Custom domain", ["customDomains"]).add("decide", "People sign in on your own domain at Auth0. Udibo's hosted pages have no custom domains yet.", { udibo: AWAITING_ROLLOUT, next: "Decide whether to wait. Changing the sign-in host later also affects passkeys.", guide: `${GUIDES.branding}#where-your-hosted-pages-live` });
  }
  const factors = report.list("guardianFactors", title);
  const FACTORS = {
    otp: ["maps", "Authenticator apps", "Turn on two-step sign-in. People enroll again.", GUIDES.mfa],
    "recovery-code": ["maps", "Recovery codes", "Udibo gives new recovery codes when someone enrolls.", GUIDES.mfa],
    "webauthn-roaming": ["decide", "Security keys", "Udibo takes them as passkeys. People add them again.", GUIDES.passkeys],
    "webauthn-platform": ["decide", "Device biometrics", "Udibo takes them as passkeys. People add them again.", GUIDES.passkeys],
    sms: ["blocks", "Texted codes", "Udibo has no such second factor.", GUIDES.mfa],
    "push-notification": ["blocks", "Push notifications", "Udibo has no such second factor.", GUIDES.mfa],
    email: ["blocks", "Emailed codes as a second factor", "Udibo uses emailed codes to sign in, not as a second factor.", GUIDES.mfa],
    duo: ["blocks", "Duo", "Udibo has no such second factor.", GUIDES.mfa],
  };
  for (const [index, factor] of factors.entries()) {
    if (factor?.enabled !== true) continue;
    const known = Object.hasOwn(FACTORS, factor.name ?? "") ? FACTORS[factor.name] : undefined;
    const entry = report.entry(title, `Second factor: ${known ? known[1] : settingName(String(factor.name))}`, ["guardianFactors", index]);
    if (!known) entry.add("unknown", "This second factor is not one this check knows.", { next: "Find out who uses it." });
    else entry.add(known[0], known[2], { udibo: known[0] === "blocks" ? NOT_OFFERED : undefined, next: known[0] === "maps" ? undefined : "Tell the people who use it what they will need, before the move.", guide: known[3] });
  }
  const policies = [sections.guardianPolicies?.policies ?? sections.guardianPolicies].flat().filter((policy) => typeof policy === "string");
  if (policies.length > 0) {
    const entry = report.entry(title, "Second factor policy", ["guardianPolicies"]);
    for (const policy of policies) {
      if (policy === "all-applications") entry.add("maps", "Require two-step sign-in for the tenant.", { guide: `${GUIDES.mfa}#setting-the-policy` });
      else if (policy !== "confidence-score") entry.add("unknown", "This second factor policy is not one this check knows.", { next: "Look it up in the Auth0 dashboard." });
      else entry.add("decide", "Auth0 asks for a second factor only when a sign-in looks risky. Udibo's policy is off, optional or required.", { next: "Choose a policy, and tell people if they will be asked more often.", guide: `${GUIDES.mfa}#setting-the-policy` });
    }
  }
  const SIMPLE = {
    tenant: ["Tenant settings and session lifetimes", "Session lifetimes, error pages and feature flags don't move.", "Set session lifetimes by hand, and compare the rest.", `${GUIDES.accountProtection}#set-session-lifetimes`],
    attackProtection: ["Attack protection", "Lockout, rate limits and bot checks don't move.", "Set them before you open sign-in.", GUIDES.accountProtection],
    branding: ["Branding", "Colors, logo and page templates don't move.", "Set the name, logo and colors by hand. Page templates have no equivalent.", GUIDES.branding],
    themes: ["Page themes", "Themes don't move.", "Set the name, logo and colors by hand.", GUIDES.branding],
    prompts: ["Sign-in page text and added content", "Custom text, and content or scripts added to pages, don't move.", "Check whether any of it collects data or blocks a sign-in.", GUIDES.signUpFields],
    emailProvider: ["Email sender", "The sender and its credentials don't move.", "Connect your own sender and send a test.", `${GUIDES.email}#connect-your-own-sender`],
    emailTemplates: ["Email templates", "Templates don't move. Udibo's emails take your branding.", "Compare what each email says before launch.", `${GUIDES.email}#emails-your-users-receive`],
    logStreams: ["Log streams", "Udibo has signed webhooks and an audit log export, and no log stream.", "List who reads the stream and what they need.", GUIDES.webhooks],
    eventStreams: ["Event streams", "Udibo sends events as signed webhooks.", "Rewrite each receiver to check the new signature and event names.", GUIDES.webhooks],
    tokenExchangeProfiles: ["Token exchange profiles", "Your own code can validate the token being exchanged at Auth0. Udibo exchanges only access tokens it issued.", "Compare each profile with the guide.", GUIDES.tokenExchange],
    selfServiceProfiles: ["Self-service single sign-on", "Customers set up their own connection. Udibo has this in organization single sign-on, which isn't available yet.", "Decide whether these customers can wait.", GUIDES.sso, AWAITING_ROLLOUT],
    forms: ["Forms", "Forms can add steps to a sign-in. Udibo has sign-up fields and no added steps.", "Check whether a form can stop a sign-in.", GUIDES.signUpFields, NOT_OFFERED],
    flows: ["Flows", "Flows run logic during a sign-in. Udibo runs none there.", "Check whether a flow can stop a sign-in. If it can, your backend must take that over.", GUIDES.permissions, NOT_OFFERED],
  };
  for (const [section, [label, reason, next, guide, udibo]] of Object.entries(SIMPLE)) {
    if (!isEmpty(sections[section])) report.entry(title, label, [section]).add("decide", reason, { next, guide, udibo });
  }
  if (!isEmpty(sections.emailTemplates) || !isEmpty(sections.prompts) || !isEmpty(sections.forms) || !isEmpty(sections.flows)) {
    report.entry(title, "Contents of email templates, page text, forms and flows").add("unknown", "They were counted as present and not read.", { next: "Review each by hand." });
  }
}

const ASSESSED_SECTIONS = {
  clients: "applications and callbacks",
  resourceServers: "APIs, audiences and scopes",
  clientGrants: "which applications may call which APIs",
  roles: "roles",
  connections: "social and company connections",
  databases: "password connections",
  organizations: "organizations",
  actions: "Actions",
  triggers: "which Actions run",
  rules: "Rules",
  hooks: "Hooks",
  pages: "custom pages",
  prompts: "sign-in page text and added content",
  forms: "Forms",
  flows: "Flows",
  customDomains: "custom domains",
  guardianFactors: "second factors",
  guardianPolicies: "the second factor policy",
  tenant: "tenant settings",
  attackProtection: "attack protection",
  branding: "branding",
  themes: "page themes",
  emailProvider: "the email sender",
  emailTemplates: "email templates",
  logStreams: "log streams",
  eventStreams: "event streams",
  tokenExchangeProfiles: "token exchange profiles",
  selfServiceProfiles: "self-service single sign-on",
};

const ABSENT_DATA = [
  ["Users", "The export has no user, so it can't show who will move or whose records conflict.", `${GUIDES.import}#prepare-your-import`],
  ["Passwords, second factors and passkeys", "The export has no credential, so it can't show who will be able to sign in.", `${GUIDES.migrate}#4-choose-a-credential-strategy`],
  ["Organization members and who holds each role", "The export has no membership or role assignment, so it can't show who will reach which data.", `${GUIDES.migrate}#rehearse-the-account-mapping`],
  ["Consent people gave to applications", "The export has no grant a person made. People approve third-party applications again.", GUIDES.consent],
];

function checkCoverage(report, deployCliVersion) {
  const title = "What this export can't show";
  const { sections, placeholders, unresolvedTags } = report.config;
  for (const [label, reason, guide] of ABSENT_DATA) report.entry(title, label).add("unknown", reason, { next: "Assess it separately.", guide });

  const major = /^v?(\d+)\.\d+\.\d+/.exec(deployCliVersion ?? "")?.[1];
  if (deployCliVersion === undefined) {
    report.entry(title, "Deploy CLI version").add("unknown", "The export doesn't record the version that wrote it.", { next: "Run a0deploy --version, and pass it as --deploy-cli-version." });
  } else if (major !== String(SUPPORTED_DEPLOY_CLI_MAJOR)) {
    report.entry(title, "Deploy CLI version").add("unknown", `This check knows the YAML that Deploy CLI ${SUPPORTED_DEPLOY_CLI_MAJOR} writes, not the version you gave. Anything in this report may be wrong.`, { next: `Export again with version ${SUPPORTED_DEPLOY_CLI_MAJOR}.` });
  }

  const missing = Object.keys(ASSESSED_SECTIONS).filter((section) => sections[section] === undefined || sections[section] === null);
  if (missing.length > 0) {
    const entry = report.entry(title, "Missing sections");
    for (const section of missing) entry.add("unknown", `The export has no ${section} section, so it says nothing about ${ASSESSED_SECTIONS[section]}. Missing isn't the same as none.`);
    entry.checks.at(-1).next = "Check the Deploy CLI application's permissions and exclusions, then export again.";
  }
  for (const section of Object.keys(sections).filter((key) => !Object.hasOwn(ASSESSED_SECTIONS, key)).sort()) {
    if (isEmpty(sections[section])) continue;
    report.entry(title, `Section ${settingName(section)}`, [section]).add("unknown", "This section was not assessed.", { next: "Review it by hand." });
  }
  const lines = (list) => `${list.length === 1 ? "line" : "lines"} ${list.join(", ")}`;
  if (placeholders.length > 0) report.entry(title, "Keyword placeholders").add("unknown", `A Deploy CLI keyword stands in for a setting on ${lines(placeholders)}, so the real value was not assessed.`, { next: "Export again without keyword preservation." });
  if (unresolvedTags.length > 0) report.entry(title, "Included files").add("unknown", `Another file is included on ${lines(unresolvedTags)}. It was not read.`, { next: "Assess a fresh export, which holds everything in one file." });
}

/**
 * Assesses a parsed export (`readConfigFile`'s result). Returns
 * `{ groups: [{ title, entries: [{ label, line, status, checks }] }], totals }`
 * in the export's own order, where an entry's `status` is its worst check's
 * and `totals` counts checks by status.
 */
export function assessConfig(config, { deployCliVersion } = {}) {
  const report = new Report(config);
  checkApplications(report);
  checkApis(report);
  checkConnections(report);
  checkOrganizations(report);
  checkLoginCustomizations(report);
  checkTenantSettings(report);
  checkCoverage(report, deployCliVersion);

  const groups = [...report.groups].map(([title, entries]) => ({
    title,
    entries: entries.map(({ label, line, checks }) => ({
      label,
      ...(line === undefined ? {} : { line }),
      status: STATUSES.find((status) => checks.some((check) => check.status === status)) ?? "unknown",
      checks: checks.toSorted((a, b) => STATUSES.indexOf(a.status) - STATUSES.indexOf(b.status)),
    })),
  }));
  const checks = groups.flatMap((group) => group.entries.flatMap((entry) => entry.checks));
  return { groups, totals: Object.fromEntries(STATUSES.map((status) => [status, checks.filter((check) => check.status === status).length])) };
}
