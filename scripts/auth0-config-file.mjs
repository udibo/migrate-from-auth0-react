/**
 * Reads the `tenant.yaml` that Auth0's Deploy CLI writes
 * (`a0deploy export --format=yaml`) without a network connection, and turns
 * any value from it into text that is safe to print: no email address, no
 * token-like string, no URL query or credentials, and no control character.
 */

import fs from "node:fs";
import path from "node:path";

import { LineCounter, isMap, isScalar, parseDocument, visit } from "yaml";

/** The Deploy CLI major version whose YAML export this reads. */
export const SUPPORTED_DEPLOY_CLI_MAJOR = 9;

const MAX_CONFIG_BYTES = 32 * 1024 * 1024;
const MAX_CODE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_LENGTH = 80;

const EMAIL = /[^\s@/:<>"']+(?:@|%40)[^\s@/:<>"']+/gi;
const PHONE = /\+?\d(?:[ ()-]*\d){8,}/g;
const CREDENTIAL_PREFIX = /\b(?:[srp]k_(?:live|test)_|whsec_|gh[opsur]_|github_pat_|xox[a-z]-|AKIA|eyJ)[A-Za-z0-9_-]{8,}/g;
const TOKEN_LIKE = /(?=[A-Za-z0-9_+=-]*\d)(?=[A-Za-z0-9_+=-]*[A-Za-z])[A-Za-z0-9_+=-]{24,}/g;
// Control characters, and the format characters that reorder or hide text.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const PLACEHOLDER = /##[A-Za-z0-9_]+##|@@[A-Za-z0-9_]+@@/;
const SECRET_KEY = /secret|pass|token|credential|api_?key|access_?key|private_?key|authorization|connection_?string|smtp_|webhook/i;

/** `value` as one short line of text, with anything that could identify a person or be a credential removed. */
export function safeText(value) {
  const text = String(value)
    .slice(0, 4096)
    .replace(UNPRINTABLE, " ")
    .replace(EMAIL, "[email removed]")
    .replace(CREDENTIAL_PREFIX, "[removed]")
    .replace(TOKEN_LIKE, "[removed]")
    .replace(PHONE, "[number removed]")
    .replace(/[`<>|]/g, " ")
    .trim();
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text;
}

/** A URL without its credentials, query or fragment, whether or not it has a host. */
export function safeUrl(value) {
  const [, address, rest] = /^([^?#]*)(.*)$/s.exec(String(value));
  const note = rest ? " (query or fragment removed)" : "";
  const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/]*)(.*)$/is.exec(address);
  if (!match) return `${safeText(address)}${note}`;
  const [, scheme, authority, pathname] = match;
  // A password holding a slash leaves its "@" in the path, so the host can't be told from it.
  if (pathname.includes("@")) return `${scheme}[address removed]`;
  return `${safeText(scheme + authority.slice(authority.lastIndexOf("@") + 1) + pathname)}${note}`;
}

/** A setting's name as the export spells it, or a stand-in when it is not shaped like one. */
export function settingName(key) {
  return /^[A-Za-z][A-Za-z0-9_-]{0,48}$/.test(key) && safeText(key) === key ? key : "(name not shown)";
}

/** A reason the export can't be read, worded without quoting the file. */
export class ConfigFileError extends Error {}

function readText(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new ConfigFileError("The export file could not be opened.");
  }
  if (stat.isDirectory()) {
    throw new ConfigFileError(
      "The path is a folder. Give the tenant.yaml file inside it. The Deploy CLI's directory format is not supported; export again with --format=yaml.",
    );
  }
  if (stat.size > MAX_CONFIG_BYTES) throw new ConfigFileError("The export file is larger than 32 MiB.");
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    throw new ConfigFileError("The export file could not be read.");
  }
}

/**
 * Reads the export at `file`. Resolves nothing the file points at: it returns
 * `{ sections, lineOf, placeholders, unresolvedTags, readCode }`, where
 * `lineOf(path)` is the 1-based line of the value at `path`, `placeholders`
 * are the lines where a Deploy CLI keyword such as `##NAME##` stands in for a
 * value that is not a secret, and `readCode(reference)` reads a code file the
 * export names as text (see `codeReader`).
 *
 * Throws a `ConfigFileError`, which never quotes the file.
 */
export function readConfigFile(file) {
  const lineCounter = new LineCounter();
  const document = parseDocument(readText(file), { lineCounter, prettyErrors: false, logLevel: "silent" });
  const [error] = document.errors;
  if (error) throw new ConfigFileError(`Line ${lineCounter.linePos(error.pos[0]).line} is not valid YAML (${error.code}).`);
  if (!isMap(document.contents)) throw new ConfigFileError("The file does not hold a Deploy CLI export: its top level is not a set of named sections.");

  const placeholders = [];
  const unresolvedTags = [];
  const lineAt = (node) => (node?.range ? lineCounter.linePos(node.range[0]).line : undefined);
  const noteTag = (node) => {
    if (node.tag && !node.tag.startsWith("tag:yaml.org,2002:")) unresolvedTags.push(lineAt(node));
  };
  visit(document, {
    Collection: (_key, node) => noteTag(node),
    Pair(_key, pair) {
      if (isScalar(pair.key) && SECRET_KEY.test(String(pair.key.value)) && !/lifetime/i.test(String(pair.key.value)) && !isMap(pair.value)) return visit.SKIP;
      return undefined;
    },
    Scalar(key, node) {
      noteTag(node);
      if (key !== "key" && typeof node.value === "string" && PLACEHOLDER.test(node.value)) placeholders.push(lineAt(node));
    },
  });

  let sections;
  try {
    sections = document.toJS({ maxAliasCount: 100 });
  } catch {
    throw new ConfigFileError("The file repeats YAML aliases more than a Deploy CLI export would.");
  }
  return {
    sections,
    lineOf: (keys) => {
      const pair = keys.length === 1 && document.contents.items.find((item) => item.key?.value === keys[0]);
      return lineAt(pair ? pair.key : document.getIn(keys, true));
    },
    placeholders: [...new Set(placeholders)],
    unresolvedTags: [...new Set(unresolvedTags)],
    readCode: codeReader(path.dirname(file)),
  };
}

/**
 * A function reading a code file the export refers to, such as
 * `./actions/check/code.js`, as text and never as a module. It returns
 * undefined for a file that is missing, too large, or outside `folder`,
 * symbolic links included.
 */
function codeReader(folder) {
  return (reference) => {
    if (typeof reference !== "string" || !/^\.{0,2}[\w./ -]+\.js$/.test(reference)) return undefined;
    try {
      const root = fs.realpathSync(folder);
      const target = fs.realpathSync(path.resolve(root, reference));
      const stat = fs.statSync(target);
      if (!target.startsWith(root + path.sep) || !stat.isFile() || stat.size > MAX_CODE_BYTES) return undefined;
      return fs.readFileSync(target, "utf8");
    } catch {
      return undefined;
    }
  };
}
