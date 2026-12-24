/**
 * Compares accounts and access before and after a move to another issuer, from
 * files you supply. It matches each application account's old issuer and
 * subject to a new one, says whether that person can sign in, and compares
 * their organizations and access with what you expected. It reads and writes
 * local files only, and changes nothing in either tenant or your application.
 *
 *   npm run reconcile -- <folder> [--write-details=<file>]
 *
 * The folder holds one NDJSON file per kind of record (`FILES` below;
 * docs/reconcile-accounts.md describes each field). The summary on stdout has
 * counts and reasons only. `--write-details` also writes who each count is
 * about, to a file only you can read.
 *
 * Exit code 0 means the files show no difference and nothing unresolved, 3
 * that they show some, 1 that a file could not be read.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { withInterrupts, writePrivateNdjson } from "./private-file.mjs";

const USAGE = "Usage: npm run reconcile -- <folder> [--write-details=<file>]";
const DIFFERENCES_EXIT_CODE = 3;

const text = (value) => typeof value === "string" && value.trim() !== "";
const flag = (value) => typeof value === "boolean";
const oneOf = (...values) => (value) => values.includes(value);
const identities = (value) => Array.isArray(value) && value.every((identity) => identity !== null && typeof identity === "object" && text(identity.provider) && text(identity.subject));

const IDENTITY = { issuer: text, subject: text };
const STATUS = oneOf("active", "suspended", "unknown");
const RESULT = oneOf("allow", "deny", "unknown");

/** The files read from the folder, with each field's rule. A field is required unless it is listed in `optional`. */
export const FILES = {
  source: { name: "source-accounts.ndjson", fields: { accountId: text, ...IDENTITY }, optional: { email: text, status: STATUS, identities } },
  destination: { name: "destination-accounts.ndjson", fields: IDENTITY, optional: { accountId: text, previousIssuer: text, previousSubject: text, email: text, status: STATUS, identities } },
  skipped: { name: "import-skipped.ndjson", missingAllowed: true, fields: { accountId: text, reason: oneOf("skipped", "refused", "left_out") } },
  decisions: { name: "decisions.ndjson", missingAllowed: true, fields: { accountId: text, ...IDENTITY, decision: oneOf("approve", "reject") } },
  signIns: { name: "sign-in-checks.ndjson", missingAllowed: true, fields: { ...IDENTITY, result: oneOf("succeeded", "failed", "needs_credential", "unknown") } },
  expectedMembers: { name: "expected-memberships.ndjson", missingAllowed: true, fields: { accountId: text, organization: text, member: flag }, optional: { role: text } },
  observedMembers: { name: "observed-memberships.ndjson", missingAllowed: true, fields: { ...IDENTITY, organization: text, member: flag }, optional: { role: text } },
  expectedAccess: { name: "expected-access.ndjson", missingAllowed: true, fields: { accountId: text, organization: text, resource: text, action: text, result: oneOf("allow", "deny") } },
  observedAccess: { name: "observed-access.ndjson", missingAllowed: true, fields: { ...IDENTITY, organization: text, resource: text, action: text, result: RESULT } },
};

/** A problem with an input file, worded without quoting any value from it. */
export class InputError extends Error {}

function parseRecords(content, { name, fields, optional = {} }) {
  const records = [];
  for (const [index, line] of content.split("\n").entries()) {
    if (line.trim() === "") continue;
    const where = `${name} line ${index + 1}`;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new InputError(`${where} is not valid JSON.`);
    }
    if (record === null || typeof record !== "object" || Array.isArray(record)) throw new InputError(`${where} is not a JSON object.`);
    for (const [field, valid] of Object.entries(fields)) if (!Object.hasOwn(record, field) || !valid(record[field])) throw new InputError(`${where} has no usable ${field}.`);
    for (const [field, valid] of Object.entries(optional)) {
      if (record[field] === null) delete record[field];
      else if (record[field] !== undefined && !valid(record[field])) throw new InputError(`${where} has an unusable ${field}.`);
    }
    if (Object.keys(record).some((field) => !Object.hasOwn(fields, field) && !Object.hasOwn(optional, field))) {
      throw new InputError(`${where} has a field this format doesn't have. Its fields are ${[...Object.keys(fields), ...Object.keys(optional)].join(", ")}.`);
    }
    if ((record.previousIssuer === undefined) !== (record.previousSubject === undefined)) throw new InputError(`${where} needs both previousIssuer and previousSubject, or neither.`);
    records.push(record);
  }
  return records;
}

/** Reads every file in `folder`; a file that may be missing reads as undefined. */
export function readFolder(folder) {
  return Object.fromEntries(
    Object.entries(FILES).map(([key, file]) => {
      let content;
      try {
        content = fs.readFileSync(path.join(folder, file.name), "utf8");
      } catch (error) {
        if (error.code === "ENOENT" && file.missingAllowed) return [key, undefined];
        throw new InputError(error.code === "ENOENT" ? `${file.name} is missing.` : `${file.name} could not be read.`);
      }
      return [key, parseRecords(content, file)];
    }),
  );
}

/** True when `destination` carries an identifier that names someone other than `account`. */
function namesSomeoneElse(account, destination) {
  return (
    (destination.accountId !== undefined && destination.accountId !== account.accountId) ||
    (destination.previousIssuer !== undefined && keyOf(destination.previousIssuer, destination.previousSubject) !== identityKey(account))
  );
}

const keyOf = (...parts) => JSON.stringify(parts);
const identityKey = ({ issuer, subject }) => keyOf(issuer, subject);

function groupBy(records, key) {
  return Map.groupBy(records, key);
}

function repeated(groups) {
  return new Set([...groups].filter(([, records]) => records.length > 1).map(([key]) => key));
}

/** The destination records each stable identifier points at. Email is left out: two people can share one, and it can change hands. */
function indexDestinations(destinations) {
  const index = new Map();
  const add = (key, basis, destination) => {
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ basis, destination });
  };
  for (const destination of destinations) {
    if (destination.accountId !== undefined) add(keyOf("account", destination.accountId), "application_id", destination);
    if (destination.previousIssuer !== undefined) add(keyOf("previous", destination.previousIssuer, destination.previousSubject), "previous_identity", destination);
    for (const { provider, subject } of destination.identities ?? []) add(keyOf("linked", provider, subject), "linked_identity", destination);
  }
  return index;
}

function candidatesFor(account, index) {
  const keys = [keyOf("account", account.accountId), keyOf("previous", account.issuer, account.subject), ...(account.identities ?? []).map(({ provider, subject }) => keyOf("linked", provider, subject))];
  const found = new Map();
  for (const { basis, destination } of keys.flatMap((key) => index.get(key) ?? [])) {
    const key = identityKey(destination);
    if (!found.has(key)) found.set(key, { destination, basis: new Set() });
    found.get(key).basis.add(basis);
  }
  return [...found.values()];
}

/**
 * Matches each source account to at most one destination account. A match rests
 * on the application's own ID, the previous issuer and subject, or a linked
 * identity, and counts only once `decisions` approves that exact pair. An
 * approval for a pair no identifier supports is a match you made yourself,
 * recorded as `reviewer`. An approval never overrides an identifier that names
 * someone else.
 */
function matchAccounts({ source, destination, skipped = [], decisions = [], signIns = [] }) {
  const accountsById = groupBy(source, (account) => account.accountId);
  const repeatedSourceIdentities = repeated(groupBy(source, identityKey));
  const destinationsByIdentity = groupBy(destination, identityKey);
  const repeatedDestinations = repeated(destinationsByIdentity);
  const byEmail = groupBy(destination.filter((record) => record.email), (record) => record.email.trim().toLowerCase());
  const index = indexDestinations(destination);
  const skippedById = groupBy(skipped, (record) => record.accountId);
  const decisionsById = groupBy(decisions, (record) => record.accountId);

  const people = [];
  for (const [accountId, records] of accountsById) {
    const [account] = records;
    const person = { accountId, old: { issuer: account.issuer, subject: account.subject }, sourceStatus: account.status };
    people.push(person);
    if (records.length > 1 || repeatedSourceIdentities.has(identityKey(account))) {
      person.state = "duplicate_source";
      continue;
    }
    const mine = decisionsById.get(accountId) ?? [];
    const rejected = new Set(mine.filter(({ decision }) => decision === "reject").map(identityKey));
    const approved = new Set(mine.filter(({ decision }) => decision === "approve").map(identityKey));
    const contradicted = [...approved].some((key) => rejected.has(key));
    const all = candidatesFor(account, index);
    const candidates = all.filter(({ destination: record }) => !rejected.has(identityKey(record)));
    person.candidates = all.map(({ destination: record, basis }) => ({ issuer: record.issuer, subject: record.subject, basis: [...basis].sort() }));

    if (contradicted || approved.size > 1) {
      person.state = "conflicting_decisions";
      continue;
    }
    const [choice] = approved;
    if (choice !== undefined) {
      if (!destinationsByIdentity.has(choice)) {
        person.state = "approval_out_of_date";
        continue;
      }
      if (repeatedDestinations.has(choice)) {
        person.state = "duplicate_destination";
        continue;
      }
      const chosen = candidates.find(({ destination: record }) => identityKey(record) === choice);
      person.destination = destinationsByIdentity.get(choice)[0];
      person.basis = chosen ? [...chosen.basis].sort() : ["reviewer"];
      const left = skippedById.get(accountId)?.some(({ reason }) => reason !== "skipped");
      person.state = namesSomeoneElse(account, person.destination) ? "identifiers_disagree" : left ? "matched_but_not_imported" : "mapped";
      continue;
    }
    if (candidates.length > 1) {
      person.state = "ambiguous";
    } else if (candidates.length === 1) {
      const [{ destination: record, basis }] = candidates;
      person.state = repeatedDestinations.has(identityKey(record)) ? "duplicate_destination" : namesSomeoneElse(account, record) ? "identifiers_disagree" : "needs_review";
      person.destination = record;
      person.basis = [...basis].sort();
    } else if (all.length > 0) {
      person.state = "match_rejected";
    } else if (skippedById.has(accountId)) {
      const reasons = new Set(skippedById.get(accountId).map(({ reason }) => reason));
      person.state = reasons.size > 1 ? "import_reasons_conflict" : `import_${[...reasons][0]}`;
    } else {
      const sameEmail = account.email === undefined ? [] : (byEmail.get(account.email.trim().toLowerCase()) ?? []);
      person.state = sameEmail.length > 0 ? "same_email_only" : "missing";
      if (sameEmail.length > 0) person.sameEmail = sameEmail.map(({ issuer, subject }) => ({ issuer, subject }));
    }
  }

  const claims = groupBy(people.filter((person) => person.state === "mapped" || person.state === "needs_review"), (person) => identityKey(person.destination));
  for (const claimants of claims.values()) if (claimants.length > 1) for (const person of claimants) person.state = "destination_shared";
  const claimed = new Set(people.flatMap((person) => (person.destination ? [person.destination] : person.state === "ambiguous" ? person.candidates : [])).map(identityKey));
  const unclaimed = destination.filter((record) => !claimed.has(identityKey(record)));
  const strays = [
    ...[...decisions, ...skipped].filter((record) => !accountsById.has(record.accountId)).map(({ accountId }) => ({ accountId })),
    ...signIns.filter((record) => !destinationsByIdentity.has(identityKey(record))).map(({ issuer, subject }) => ({ new: { issuer, subject } })),
  ];
  return { people, unclaimed, strays };
}

/**
 * What the evidence says about one mapped person's sign-in. `confirmed` needs
 * a sign-in you saw succeed; a status alone never shows that one works.
 */
function signInState(person, checks) {
  const results = new Set(checks.map(({ result }) => result).filter((result) => result !== "unknown"));
  const status = person.destination.status ?? "unknown";
  if (results.size > 1) return "conflicting_checks";
  const [result] = results;
  if (status === "suspended") return result === "succeeded" ? "signed_in_while_suspended" : "suspended";
  if (person.sourceStatus === "suspended" && (status === "active" || result === "succeeded")) return "restored_by_the_move";
  if (result === "succeeded") return person.sourceStatus === "active" ? "confirmed" : "unknown_before";
  if (result === "failed") return "failed";
  if (result === "needs_credential") return "needs_credential";
  return status === "unknown" ? "unknown_status" : "not_checked";
}

/** Folds repeated answers to one question into one: the answer they share, or undefined with `conflict` when they differ. */
function settle(records, answer) {
  const answers = new Set(records.map(answer));
  return answers.size === 1 ? { value: [...answers][0] } : { conflict: true };
}

/**
 * Compares expected answers with observed ones, both keyed by application
 * account and question. An observed "yes" to a question with no expected
 * answer is access gained; an observed "no" to one, and an expected answer
 * nobody checked, are unresolved.
 */
function compare({ expected, observed, question, answer, isYes, mapped, accountOf }) {
  const differences = [];
  const add = (outcome, reason, accountId, record) => differences.push({ outcome, reason, accountId, ...question(record) });
  const keyFor = (accountId, record) => keyOf(accountId, ...Object.values(question(record)));

  const seen = new Map();
  for (const record of observed) {
    const accountId = accountOf.get(identityKey(record));
    if (accountId === undefined) {
      differences.push({ outcome: "unresolved", reason: "observed_for_unmapped_identity", issuer: record.issuer, subject: record.subject, ...question(record) });
      continue;
    }
    const key = keyFor(accountId, record);
    if (!seen.has(key)) seen.set(key, { accountId, records: [] });
    seen.get(key).records.push(record);
  }

  const asked = groupBy(expected, (record) => keyFor(record.accountId, record));
  for (const [key, records] of asked) {
    const [record] = records;
    const { accountId } = record;
    const want = settle(records, answer);
    const results = seen.get(key)?.records;
    seen.delete(key);
    if (want.conflict) add("unresolved", "expected_answers_conflict", accountId, record);
    else if (!mapped.has(accountId)) add("unresolved", "account_not_mapped", accountId, record);
    else if (results === undefined) add("unresolved", "result_missing", accountId, record);
    else {
      const got = settle(results, answer);
      if (got.conflict) add("unresolved", "results_conflict", accountId, record);
      else if (got.value === "unknown") add("unresolved", "result_unknown", accountId, record);
      else if (got.value === want.value) add("same", "as_expected", accountId, record);
      else if (isYes(want.value) && isYes(got.value)) add("changed", "role_changed", accountId, record);
      else if (isYes(want.value)) add("lost", "expected_but_refused", accountId, record);
      else add("gained", "refusal_expected", accountId, record);
    }
  }
  for (const { accountId, records } of seen.values()) {
    const got = settle(records, answer);
    if (got.conflict) add("unresolved", "results_conflict", accountId, records[0]);
    else if (got.value === "unknown") add("unresolved", "result_unknown", accountId, records[0]);
    else if (isYes(got.value)) add("gained", "nothing_expected", accountId, records[0]);
    else add("unresolved", "refused_without_expectation", accountId, records[0]);
  }
  return differences;
}

/**
 * Reconciles the records `readFolder` returned. Pure and repeatable: the same
 * records give the same result, and a corrected record clears its difference.
 * Returns `{ people, unclaimed, strays, unasked, memberships, access }`, where
 * `memberships` and `access` are undefined when there is nothing to compare, and
 * `unasked` are the mapped people no expectation is about.
 */
export function reconcile(records) {
  const { people, unclaimed, strays } = matchAccounts(records);
  const mapped = people.filter((person) => person.state === "mapped");
  const checks = groupBy(records.signIns ?? [], identityKey);
  for (const person of mapped) person.signIn = signInState(person, checks.get(identityKey(person.destination)) ?? []);

  const known = { mapped: new Set(mapped.map(({ accountId }) => accountId)), accountOf: new Map(mapped.map((person) => [identityKey(person.destination), person.accountId])) };
  const asked = new Set([...(records.expectedMembers ?? []), ...(records.expectedAccess ?? [])].map(({ accountId }) => accountId));
  const supplied = (...files) => files.some((file) => file?.length > 0);
  return {
    people,
    unclaimed,
    strays,
    unasked: mapped.filter(({ accountId }) => !asked.has(accountId)),
    memberships: supplied(records.expectedMembers, records.observedMembers)
      ? compare({
          expected: records.expectedMembers ?? [],
          observed: records.observedMembers ?? [],
          question: ({ organization }) => ({ organization }),
          answer: ({ member, role }) => (member ? `member:${role ?? ""}` : "none"),
          isYes: (value) => value !== "none",
          ...known,
        })
      : undefined,
    access: supplied(records.expectedAccess, records.observedAccess)
      ? compare({
          expected: records.expectedAccess ?? [],
          observed: records.observedAccess ?? [],
          question: ({ organization, resource, action }) => ({ organization, resource, action }),
          answer: ({ result }) => result,
          isYes: (value) => value === "allow",
          ...known,
        })
      : undefined,
  };
}

const MATCH_REASONS = {
  mapped: "Matched, and you approved the match",
  needs_review: "Matched, waiting for your approval",
  ambiguous: "More than one possible match",
  identifiers_disagree: "The new account carries an ID or old identity that belongs to someone else",
  matched_but_not_imported: "Matched, though you listed it as refused or left out of the import",
  destination_shared: "Two application accounts match one new account",
  duplicate_source: "The account ID or old identity appears more than once in the source file",
  duplicate_destination: "The new identity appears more than once in the destination file",
  conflicting_decisions: "Your decisions disagree",
  approval_out_of_date: "You approved a new account that isn't in the destination file",
  match_rejected: "You rejected every possible match",
  same_email_only: "Only an email address matches, which is not enough",
  import_reasons_conflict: "Not imported, with reasons that disagree",
  import_skipped: "The import skipped it",
  import_refused: "The import refused it",
  import_left_out: "You left it out of the import",
  missing: "No new account found",
};

const SIGN_IN_REASONS = {
  confirmed: "A sign-in succeeded",
  needs_credential: "Needs a new credential first",
  failed: "A sign-in failed",
  suspended: "Suspended",
  signed_in_while_suspended: "A sign-in succeeded although the account is listed as suspended",
  restored_by_the_move: "Suspended before the move, and not suspended now",
  unknown_before: "A sign-in succeeded, but the account's status before the move is unknown",
  conflicting_checks: "Sign-in checks disagree",
  unknown_status: "No check, and the account's status is unknown",
  not_checked: "No check, though the account is active",
};

const OUTCOMES = { lost: "Access lost", gained: "Access gained", changed: "Role changed", unresolved: "Unresolved", same: "As expected" };
const COMPARE_REASONS = {
  expected_but_refused: "you expected yes, and the answer is no",
  refusal_expected: "you expected no, and the answer is yes",
  nothing_expected: "the answer is yes, and you listed no expectation",
  role_changed: "still a member, with another role",
  refused_without_expectation: "the answer is no, and you listed no expectation",
  account_not_mapped: "the account has no approved match",
  result_missing: "no result supplied",
  result_unknown: "the result is unknown",
  results_conflict: "results disagree",
  expected_answers_conflict: "expectations disagree",
  observed_for_unmapped_identity: "a result for an identity with no approved match",
  as_expected: "",
};

/** Sign-in states that leave nothing to do: the person gets in, or is kept out as before the move. */
const isSettledSignIn = (person) => person.signIn === "confirmed" || (person.signIn === "suspended" && person.sourceStatus === "suspended");

/** An account is settled when its approved match signs in as before, or when you chose to leave it behind. */
const isSettledAccount = (person) => person.state === "import_left_out" || (person.state === "mapped" && isSettledSignIn(person));

/** True when the files show no difference and leave nothing unresolved. */
export function isClear({ people, unclaimed, strays, memberships, access }) {
  return (
    people.length > 0 &&
    people.every(isSettledAccount) &&
    unclaimed.length === 0 &&
    strays.length === 0 &&
    memberships !== undefined &&
    access !== undefined &&
    [...memberships, ...access].every(({ outcome }) => outcome === "same")
  );
}

function tally(records, key, order) {
  const groups = groupBy(records, key);
  return Object.keys(order).filter((name) => groups.has(name)).map((name) => [name, groups.get(name).length]);
}

function comparisonLines(title, differences, file) {
  if (differences === undefined) return ["", `## ${title}`, "", `Not compared: list what you expect in ${file}.`];
  const lines = ["", `## ${title}`, ""];
  for (const [outcome, label] of Object.entries(OUTCOMES)) {
    for (const [reason, number] of tally(differences.filter((difference) => difference.outcome === outcome), (difference) => difference.reason, COMPARE_REASONS)) {
      lines.push(`- ${label}${COMPARE_REASONS[reason] ? `, ${COMPARE_REASONS[reason]}` : ""}: ${number}`);
    }
  }
  return lines;
}

/** The summary to share, as Markdown: counts and reasons, with no name, ID, address or organization. */
export function formatSummary(result) {
  const { people, unclaimed, strays, unasked, memberships, access } = result;
  const mapped = people.filter((person) => person.state === "mapped");
  const lines = [
    "# Migration reconciliation",
    "",
    isClear(result)
      ? "The files show no difference and leave nothing unresolved. That covers only the accounts and checks in them."
      : "The files show differences or leave something unresolved. Settle each before you move these people.",
    "",
    `## Accounts: ${people.length}`,
    "",
    ...tally(people, (person) => person.state, MATCH_REASONS).map(([state, number]) => `- ${MATCH_REASONS[state]}: ${number}`),
  ];
  if (unclaimed.length > 0) lines.push(`- New accounts that match no application account: ${unclaimed.length}`);
  if (strays.length > 0) lines.push(`- Decisions, import results or sign-in checks about an account that isn't in the account files: ${strays.length}`);
  if (unasked.length > 0) lines.push(`- Matched, and you listed no expected membership or access: ${unasked.length}`);
  lines.push("", `## Sign-in, for ${mapped.length} approved ${mapped.length === 1 ? "match" : "matches"}`, "");
  if (mapped.length === 0) lines.push("Nothing to check yet: approve a match first.");
  lines.push(...tally(mapped, (person) => person.signIn, SIGN_IN_REASONS).map(([state, number]) => `- ${SIGN_IN_REASONS[state]}: ${number}`));
  lines.push(...comparisonLines("Organization membership", memberships, FILES.expectedMembers.name));
  lines.push(...comparisonLines("Access to data", access, FILES.expectedAccess.name));
  return `${lines.join("\n")}\n`;
}

/** The lines of the details file: who and what each count in the summary is about. */
export function* detailRecords({ people, unclaimed, strays, unasked, memberships, access }) {
  for (const { accountId, old, destination, basis, state, signIn, candidates, sameEmail } of people) {
    yield {
      type: "account",
      accountId,
      state,
      old,
      ...(destination ? { new: { issuer: destination.issuer, subject: destination.subject }, basis } : {}),
      ...(signIn ? { signIn } : {}),
      ...(!destination && candidates?.length > 0 ? { candidates } : {}),
      ...(sameEmail ? { sameEmail } : {}),
    };
  }
  for (const { issuer, subject } of unclaimed) yield { type: "unclaimed_account", new: { issuer, subject } };
  for (const stray of strays) yield { type: "unknown_account", ...stray };
  for (const { accountId } of unasked) yield { type: "no_expectation", accountId };
  for (const [type, differences] of [["membership", memberships], ["access", access]]) for (const difference of differences ?? []) if (difference.outcome !== "same") yield { type, ...difference };
}

/** Runs the command with `args`; resolves with the exit code. */
export async function main(args) {
  let options;
  try {
    options = parseArgs({ args, allowPositionals: true, options: { "write-details": { type: "string" } } });
  } catch {
    console.error(USAGE);
    return 2;
  }
  const details = options.values["write-details"];
  if (options.positionals.length !== 1 || details === "") {
    console.error(USAGE);
    return 2;
  }
  try {
    return await withInterrupts(async (signal) => {
      const result = reconcile(readFolder(options.positionals[0]));
      if (details !== undefined) {
        const count = await writePrivateNdjson(detailRecords(result), details, signal);
        console.error(`Wrote ${count} records that identify people to the details file (mode 0600). Delete it when you are done.`);
      }
      process.stdout.write(formatSummary(result));
      return isClear(result) ? 0 : DIFFERENCES_EXIT_CODE;
    }, () => console.error("Interrupted; no details file was written."));
  } catch (error) {
    if (error instanceof InputError) console.error(error.message);
    else if (error.code === "EEXIST") console.error("The details file already exists; delete it or choose a new path.");
    else console.error("The comparison stopped on an unexpected error. Nothing was written.");
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
