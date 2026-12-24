import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { FILES, detailRecords, isClear, readFolder, reconcile } from "../scripts/reconcile-migration.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/reconcile-migration.mjs", import.meta.url));
const FIRST_RUN = fileURLToPath(new URL("./fixtures/reconcile/first-run", import.meta.url));
const CORRECTED_RUN = fileURLToPath(new URL("./fixtures/reconcile/corrected-run", import.meta.url));

const OLD = "https://tenant.example.test/";
const NEW = "https://login.example.test";
const oldAccount = (id, fields = {}) => ({ accountId: id, issuer: OLD, subject: `auth0|${id}`, status: "active", ...fields });
const newAccount = (subject, fields = {}) => ({ issuer: NEW, subject, status: "active", ...fields });
const decide = (accountId, subject, decision = "approve") => ({ accountId, issuer: NEW, subject, decision });

function run(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: {} });
  return { status, stdout, stderr };
}

const person = (result, accountId) => result.people.find((candidate) => candidate.accountId === accountId);
const differences = (list) => list.filter(({ outcome }) => outcome !== "same").map(({ outcome, reason, accountId, organization }) => [outcome, reason, accountId, organization]);

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "reconcile-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the two-organization exercise", () => {
  test("each changed subject is mapped with the basis of its match", () => {
    const result = reconcile(readFolder(FIRST_RUN));
    assert.deepEqual(
      result.people.filter(({ state }) => state === "mapped").map(({ accountId, old, destination, basis }) => [accountId, old.subject, destination.subject, basis]),
      [
        ["acct-sam", "auth0|sam", "u-101", ["previous_identity"]],
        ["acct-lee", "auth0|lee", "u-102", ["application_id"]],
        ["acct-ana", "google-oauth2|1035", "u-103", ["linked_identity"]],
        ["acct-max", "auth0|max", "u-104", ["application_id"]],
      ],
    );
  });

  test("two people who share an address are not matched by it", () => {
    const kim = person(reconcile(readFolder(FIRST_RUN)), "acct-kim");
    assert.equal(kim.state, "same_email_only");
    assert.equal(kim.destination, undefined);
  });

  test("lost access, and unexpected access in a second organization, are both flagged", () => {
    const { access } = reconcile(readFolder(FIRST_RUN));
    assert.deepEqual(differences(access).filter(([outcome]) => outcome !== "unresolved"), [
      ["lost", "expected_but_refused", "acct-sam", "north"],
      ["gained", "nothing_expected", "acct-lee", "north"],
    ]);
  });

  test("an answer nobody supplied is unresolved, not lost", () => {
    assert.deepEqual(differences(reconcile(readFolder(FIRST_RUN)).memberships), [
      ["unresolved", "account_not_mapped", "acct-kim", "north"],
      ["unresolved", "result_missing", "acct-ana", "south"],
    ]);
  });

  test("the first run exits 3, and the corrected one clears every difference and exits 0", () => {
    assert.equal(run(FIRST_RUN).status, 3);
    const { status, stdout } = run(CORRECTED_RUN);
    assert.equal(status, 0);
    assert.doesNotMatch(stdout, /lost|gained|unresolved,/i);
    assert.match(stdout, /covers only the accounts and checks in them/);
  });

  test("a run leaves its input files as they were and writes nothing else", () => {
    fs.cpSync(FIRST_RUN, dir, { recursive: true });
    const snapshot = () => fs.readdirSync(dir).sort().map((name) => [name, fs.readFileSync(join(dir, name), "utf8")]);
    const before = snapshot();
    run(dir);
    assert.deepEqual(snapshot(), before);
  });
});

describe("matching accounts", () => {
  const stateOf = (records, accountId = "a") => person(reconcile(records), accountId).state;

  test("a match counts only once you approve that pair", () => {
    const records = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a" })] };
    assert.equal(stateOf(records), "needs_review");
    assert.equal(person(reconcile(records), "a").signIn, undefined);
    assert.equal(stateOf({ ...records, decisions: [decide("a", "1")] }), "mapped");
  });

  test("two possible matches are ambiguous until you choose one", () => {
    const records = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a" }), newAccount("2", { previousIssuer: OLD, previousSubject: "auth0|a" })] };
    assert.equal(stateOf(records), "ambiguous");
    assert.equal(stateOf({ ...records, decisions: [decide("a", "2")] }), "mapped");
  });

  test("two accounts can't map to one new identity, even when both are approved", () => {
    const records = {
      source: [oldAccount("a"), oldAccount("b")],
      destination: [newAccount("1")],
      decisions: [decide("a", "1"), decide("b", "1")],
    };
    assert.deepEqual([stateOf(records, "a"), stateOf(records, "b")], ["destination_shared", "destination_shared"]);
  });

  test("a repeated record on either side is a duplicate", () => {
    assert.equal(stateOf({ source: [oldAccount("a"), oldAccount("a")], destination: [] }), "duplicate_source");
    assert.equal(stateOf({ source: [oldAccount("a"), oldAccount("b", { subject: "auth0|a" })], destination: [] }), "duplicate_source");
    assert.equal(stateOf({ source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a" }), newAccount("1", { accountId: "a" })] }), "duplicate_destination");
  });

  test("an approval for a new account that is gone is out of date", () => {
    assert.equal(stateOf({ source: [oldAccount("a")], destination: [newAccount("2", { accountId: "a" })], decisions: [decide("a", "1")] }), "approval_out_of_date");
  });

  test("a rejected match, conflicting decisions, and a match you made yourself are each recorded as such", () => {
    const records = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a" }), newAccount("9")] };
    assert.equal(stateOf({ ...records, decisions: [decide("a", "1", "reject")] }), "match_rejected");
    assert.equal(stateOf({ ...records, decisions: [decide("a", "1", "reject"), decide("a", "1")] }), "conflicting_decisions");
    assert.deepEqual(person(reconcile({ ...records, decisions: [decide("a", "9")] }), "a").basis, ["reviewer"]);
  });

  test("a missing account is kept apart from one the import skipped, refused or you left out", () => {
    const records = { source: ["a", "b", "c", "d"].map((id) => oldAccount(id)), destination: [], skipped: [{ accountId: "b", reason: "skipped" }, { accountId: "c", reason: "refused" }, { accountId: "d", reason: "left_out" }] };
    assert.deepEqual(reconcile(records).people.map(({ state }) => state), ["missing", "import_skipped", "import_refused", "import_left_out"]);
  });

  test("an identifier that names someone else stops a match, approved or not", () => {
    const wrongAccount = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "someone-else" })], decisions: [decide("a", "1")] };
    assert.equal(stateOf(wrongAccount), "identifiers_disagree");
    const wrongPrevious = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a", previousIssuer: OLD, previousSubject: "auth0|b" })] };
    assert.equal(stateOf(wrongPrevious), "identifiers_disagree");
    assert.equal(stateOf({ ...wrongPrevious, decisions: [decide("a", "1")] }), "identifiers_disagree");
  });

  test("an account can't be both matched and refused by the import, but one the import skipped can match the account it met", () => {
    const records = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a" })], decisions: [decide("a", "1")] };
    assert.equal(stateOf({ ...records, skipped: [{ accountId: "a", reason: "refused" }] }), "matched_but_not_imported");
    assert.equal(stateOf({ ...records, skipped: [{ accountId: "a", reason: "skipped" }] }), "mapped");
  });

  test("reasons for not importing an account that disagree settle nothing", () => {
    assert.equal(stateOf({ source: [oldAccount("a")], destination: [], skipped: [{ accountId: "a", reason: "left_out" }, { accountId: "a", reason: "refused" }] }), "import_reasons_conflict");
  });
});

describe("whether a mapped person can sign in", () => {
  const signIn = ({ after = "active", results = [], ...rest }) =>
    person(
      reconcile({
        source: [oldAccount("a", "before" in rest ? { status: rest.before } : {})],
        destination: [newAccount("1", { accountId: "a", status: after })],
        decisions: [decide("a", "1")],
        signIns: results.map((result) => ({ issuer: NEW, subject: "1", result })),
      }),
      "a",
    ).signIn;

  test("only a sign-in you saw succeed confirms it", () => {
    assert.equal(signIn({ results: ["succeeded"] }), "confirmed");
    assert.equal(signIn({}), "not_checked");
    assert.equal(signIn({ after: "unknown" }), "unknown_status");
    assert.equal(signIn({ results: ["unknown"] }), "not_checked");
  });

  test("a failed check, a missing credential and a suspension are told apart", () => {
    assert.equal(signIn({ results: ["failed"] }), "failed");
    assert.equal(signIn({ results: ["needs_credential"] }), "needs_credential");
    assert.equal(signIn({ after: "suspended" }), "suspended");
  });

  test("someone suspended before the move and active after it is flagged, whether or not they have signed in", () => {
    assert.equal(signIn({ before: "suspended" }), "restored_by_the_move");
    assert.equal(signIn({ before: "suspended", results: ["succeeded"] }), "restored_by_the_move");
  });

  test("a sign-in doesn't confirm someone whose status before the move is unknown", () => {
    assert.equal(signIn({ before: "unknown", results: ["succeeded"] }), "unknown_before");
    assert.equal(signIn({ before: undefined, results: ["succeeded"] }), "unknown_before");
  });

  test("checks that disagree settle nothing", () => {
    assert.equal(signIn({ results: ["succeeded", "failed"] }), "conflicting_checks");
    assert.equal(signIn({ after: "suspended", results: ["succeeded"] }), "signed_in_while_suspended");
  });
});

describe("comparing access", () => {
  const base = { source: [oldAccount("a")], destination: [newAccount("1", { accountId: "a" })], decisions: [decide("a", "1")] };
  const question = { organization: "north", resource: "project-1", action: "read" };
  const access = (expected, observed) =>
    differences(
      reconcile({
        ...base,
        expectedAccess: expected.map((result) => ({ accountId: "a", ...question, result })),
        observedAccess: observed.map((result) => ({ issuer: NEW, subject: "1", ...question, result })),
      }).access,
    ).map(([outcome, reason]) => [outcome, reason]);

  test("an allow where you expected a refusal is access gained", () => {
    assert.deepEqual(access(["deny"], ["allow"]), [["gained", "refusal_expected"]]);
  });

  test("unknown, conflicting and missing answers are unresolved", () => {
    assert.deepEqual(access(["allow"], ["unknown"]), [["unresolved", "result_unknown"]]);
    assert.deepEqual(access(["allow"], ["allow", "deny"]), [["unresolved", "results_conflict"]]);
    assert.deepEqual(access(["allow", "deny"], ["allow"]), [["unresolved", "expected_answers_conflict"]]);
    assert.deepEqual(access(["allow"], []), [["unresolved", "result_missing"]]);
    assert.deepEqual(access([], ["unknown"]), [["unresolved", "result_unknown"]]);
    assert.deepEqual(access([], ["allow", "deny"]), [["unresolved", "results_conflict"]]);
  });

  test("a refusal you listed no expectation for is unresolved, since it may be access lost", () => {
    assert.deepEqual(access([], ["deny"]), [["unresolved", "refused_without_expectation"]]);
  });

  test("a result for an identity with no approved match is unresolved", () => {
    const result = reconcile({ ...base, decisions: [], observedAccess: [{ issuer: NEW, subject: "1", ...question, result: "allow" }] });
    assert.deepEqual(differences(result.access), [["unresolved", "observed_for_unmapped_identity", undefined, "north"]]);
  });

  test("a member whose role changed is reported as changed", () => {
    const result = reconcile({
      ...base,
      expectedMembers: [{ accountId: "a", organization: "north", member: true, role: "admin" }],
      observedMembers: [{ issuer: NEW, subject: "1", organization: "north", member: true, role: "member" }],
    });
    assert.deepEqual(differences(result.memberships), [["changed", "role_changed", "a", "north"]]);
  });

  test("a run with no access or membership files says they weren't compared, and doesn't clear", () => {
    for (const { name } of [FILES.source, FILES.destination, FILES.decisions, FILES.signIns]) fs.copyFileSync(join(CORRECTED_RUN, name), join(dir, name));
    const { status, stdout } = run(dir);
    assert.equal(status, 3);
    assert.equal(stdout.match(/Not compared: list what you expect/g).length, 2);
  });
});

describe("what keeps a run from clearing", () => {
  const without = (list, index) => list.filter((_, position) => position !== index);
  const change = (list, index, fields) => list.map((record, position) => (position === index ? { ...record, ...fields } : record));
  const add = (list, record) => [...(list ?? []), record];
  const cases = {
    "an empty source file": (r) => ({ ...r, source: [], destination: [], decisions: [], signIns: [] }),
    "an account with no approval": (r) => ({ ...r, decisions: without(r.decisions, 0) }),
    "a second approval for one account": (r) => ({ ...r, decisions: add(r.decisions, decide("acct-max", "u-101")) }),
    "a repeated new identity": (r) => ({ ...r, destination: add(r.destination, r.destination[3]) }),
    "a new account that matches nobody": (r) => ({ ...r, destination: add(r.destination, newAccount("stranger")) }),
    "a decision about an unknown account": (r) => ({ ...r, decisions: add(r.decisions, decide("nobody", "u-1", "reject")) }),
    "an import result for an unknown account": (r) => ({ ...r, skipped: [{ accountId: "nobody", reason: "refused" }] }),
    "a sign-in check for an unknown identity": (r) => ({ ...r, signIns: add(r.signIns, { issuer: NEW, subject: "stranger", result: "succeeded" }) }),
    "an account the import refused": (r) => ({ ...r, source: add(r.source, oldAccount("extra")), skipped: [{ accountId: "extra", reason: "refused" }] }),
    "an account the import skipped": (r) => ({ ...r, source: add(r.source, oldAccount("extra")), skipped: [{ accountId: "extra", reason: "skipped" }] }),
    "a failed sign-in": (r) => ({ ...r, signIns: change(r.signIns, 0, { result: "failed" }) }),
    "a sign-in nobody checked": (r) => ({ ...r, signIns: without(r.signIns, 0) }),
    "someone newly suspended": (r) => ({ ...r, destination: change(r.destination, 0, { status: "suspended" }), signIns: without(r.signIns, 0) }),
    "a lost membership": (r) => ({ ...r, observedMembers: change(r.observedMembers, 0, { member: false }) }),
    "a gained membership": (r) => ({ ...r, observedMembers: change(r.observedMembers, 1, { member: true }) }),
    "a changed role": (r) => ({ ...r, observedMembers: change(r.observedMembers, 0, { role: "member" }) }),
    "a missing membership result": (r) => ({ ...r, observedMembers: without(r.observedMembers, 0) }),
    "lost access": (r) => ({ ...r, observedAccess: change(r.observedAccess, 0, { result: "deny" }) }),
    "gained access": (r) => ({ ...r, observedAccess: change(r.observedAccess, 1, { result: "allow" }) }),
    "a missing access result": (r) => ({ ...r, observedAccess: without(r.observedAccess, 0) }),
    "empty membership files": (r) => ({ ...r, expectedMembers: [], observedMembers: [] }),
    "empty access files": (r) => ({ ...r, expectedAccess: [], observedAccess: [] }),
    "refusals with no expectations": (r) => ({ ...r, expectedAccess: undefined, observedAccess: r.observedAccess.map((record) => ({ ...record, result: "deny" })) }),
  };

  test("the corrected run clears, with one account left out of the import too", () => {
    const records = readFolder(CORRECTED_RUN);
    assert.equal(isClear(reconcile(records)), true);
    assert.equal(isClear(reconcile({ ...records, source: add(records.source, oldAccount("extra")), skipped: [{ accountId: "extra", reason: "left_out" }] })), true);
  });

  for (const [name, breakIt] of Object.entries(cases)) {
    test(name, () => assert.equal(isClear(reconcile(breakIt(readFolder(CORRECTED_RUN)))), false));
  }

  test("the summary counts matched people no expectation is about", () => {
    assert.match(run(CORRECTED_RUN).stdout, /you listed no expected membership or access: 1/);
  });
});

describe("where identifiers go", () => {
  test("the summary has counts and reasons, with no ID, address or organization from the files", () => {
    const values = new Set();
    const collect = (value, field) => {
      if (Array.isArray(value)) value.forEach((item) => collect(item, field));
      else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) collect(item, key);
      else if (typeof value === "string" && !["status", "result", "decision", "reason", "role", "action", "provider"].includes(field)) values.add(value);
    };
    collect(readFolder(FIRST_RUN));
    const { stdout, stderr } = run(FIRST_RUN);
    assert.equal(stderr, "");
    assert.ok(values.size > 10);
    for (const value of values) assert.ok(!stdout.includes(value), value);
  });

  test("the details file is written only when asked for, readable only by its owner, and never replaced", () => {
    const file = join(dir, "details.ndjson");
    assert.equal(run(FIRST_RUN, `--write-details=${file}`).status, 3);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const content = fs.readFileSync(file, "utf8");
    assert.deepEqual(content.trim().split("\n").map((line) => JSON.parse(line)), JSON.parse(JSON.stringify([...detailRecords(reconcile(readFolder(FIRST_RUN)))])));

    const again = run(CORRECTED_RUN, `--write-details=${file}`);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already exists/);
    assert.equal(fs.readFileSync(file, "utf8"), content);
  });
});

describe("input that can't be used", () => {
  const refused = (name, line, message) => {
    fs.cpSync(FIRST_RUN, dir, { recursive: true });
    fs.writeFileSync(join(dir, name), `\n${line}\n`);
    const { status, stdout, stderr } = run(dir);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /sentinel/i);
  };

  test("a line that isn't JSON is named by file and line, without its text", () => refused("source-accounts.ndjson", "SENTINEL", /^source-accounts\.ndjson line 2 is not valid JSON/));
  test("a missing field is named", () => refused("source-accounts.ndjson", '{"accountId":"SENTINEL"}', /line 2 has no usable issuer/));
  test("an unknown field is refused, without its name", () => refused("decisions.ndjson", '{"accountId":"a","issuer":"i","subject":"s","decision":"approve","SENTINEL":1}', /has a field this format doesn't have/));
  test("half of a previous identity is refused", () => refused("destination-accounts.ndjson", '{"issuer":"i","subject":"SENTINEL","previousIssuer":"p"}', /needs both previousIssuer and previousSubject/));

  test("the two account files are required", () => {
    assert.match(run(dir).stderr, /^source-accounts\.ndjson is missing/);
  });
});
