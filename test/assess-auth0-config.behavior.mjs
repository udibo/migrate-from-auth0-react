import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { assessConfig } from "../scripts/auth0-config-checks.mjs";
import { readConfigFile, safeText, safeUrl } from "../scripts/auth0-config-file.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/assess-auth0-config.mjs", import.meta.url));
const SIMPLE = fileURLToPath(new URL("./fixtures/auth0-config/simple/tenant.yaml", import.meta.url));
const B2B = fileURLToPath(new URL("./fixtures/auth0-config/b2b/tenant.yaml", import.meta.url));

const PERMISSION = process.allowedNodeEnvironmentFlags.has("--permission") ? "--permission" : "--experimental-permission";
const NO_NETWORK = `data:text/javascript,${encodeURIComponent('import net from "node:net"; net.Socket.prototype.connect = () => { process.stderr.write("network used"); process.exit(9); };')}`;

/** Runs the command with an empty environment, no write or child-process permission, and an exit code of 9 if it opens a connection. */
function run(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [PERMISSION, "--allow-fs-read=*", "--no-warnings", "--import", NO_NETWORK, SCRIPT, ...args], { encoding: "utf8", env: {} });
  return { status, stdout, stderr };
}

const assess = (file, options = { deployCliVersion: "9.6.0" }) => assessConfig(readConfigFile(file), options);

function entry(report, label) {
  const found = report.groups.flatMap(({ entries }) => entries).find((candidate) => candidate.label === label);
  assert.ok(found, `the report has no entry ${label}`);
  return found;
}

const reasons = (report, label, status) => entry(report, label).checks.filter((check) => status === undefined || check.status === status).map(({ reason }) => reason).join("\n");

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "auth0-config-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function write(content) {
  const file = join(dir, "tenant.yaml");
  fs.writeFileSync(file, content);
  return file;
}

describe("the simple tenant", () => {
  test("nothing blocks it, and its application, API, role and connections are reported", () => {
    const report = assess(SIMPLE);
    assert.equal(report.totals.blocks, 0);
    assert.equal(entry(report, "Application “Notes”").status, "maps");
    assert.match(reasons(report, "Application “Notes”"), /https:\/\/notes\.example\.test\/callback/);
    assert.match(reasons(report, "API “Notes API”"), /notes:read, notes:write/);
    assert.equal(entry(report, "Role “Editor”").status, "maps");
    assert.equal(entry(report, "Connection of type google-oauth2").status, "maps");
  });

  test("a tenant that nothing blocks still gets no readiness claim", () => {
    const { status, stdout } = run("--deploy-cli-version=9.6.0", SIMPLE);
    assert.equal(status, 0);
    assert.match(stdout, /can't show that the tenant is ready to move/);
    for (const label of ["Users", "Passwords, second factors and passkeys", "Organization members and who holds each role", "Consent people gave to applications"]) {
      assert.equal(entry(assess(SIMPLE), label).status, "unknown");
    }
    assert.equal(JSON.parse(run("--json", SIMPLE).stdout).readiness, "not assessed");
  });
});

describe("the B2B tenant", () => {
  test("an entry takes the most serious status among its checks", () => {
    const report = assess(B2B);
    assert.deepEqual(
      ["Application “Legacy portal”", "Application “Tracker”", "API “Tracker API”", "Application “Nightly export”"].map((label) => entry(report, label).status),
      ["blocks", "unknown", "decide", "maps"],
    );
  });

  test("every check gives a reason, and one that doesn't map gives a next step for its entry", () => {
    for (const { entries } of assess(B2B).groups) {
      for (const { label, checks } of entries) {
        for (const { reason } of checks) assert.ok(reason, label);
        if (checks.some(({ status }) => status !== "maps")) assert.ok(checks.some(({ next }) => next), label);
      }
    }
  });

  test("each guide is a page of Udibo's documentation", () => {
    const guides = assess(B2B).groups.flatMap(({ entries }) => entries.flatMap(({ checks }) => checks.map(({ guide }) => guide))).filter(Boolean);
    assert.ok(guides.length > 0);
    for (const guide of guides) assert.match(guide, /^https:\/\/www\.udibo\.com\/docs\/identity\/[a-z0-9-]+(#[a-z0-9-]+)?$/);
  });

  test("login code that refuses is a blocker, and a webhook is ruled out for it", () => {
    for (const label of ["Action “Block suspended accounts”", "Rule “Require verified email”"]) {
      assert.match(reasons(assess(B2B), label, "blocks"), /refuse some requests\. .*webhook arrives after the decision, so it can't replace this/);
    }
  });

  test("login code with no refusal found is still a decision, never a direct map to a webhook", () => {
    const action = entry(assess(B2B), "Action “Notify CRM”");
    assert.equal(action.status, "decide");
    assert.match(reasons(assess(B2B), "Action “Notify CRM”"), /doesn't prove there is none/);
  });

  test("an Action that runs after an account is created can become a webhook receiver", () => {
    assert.match(reasons(assess(B2B), "Action “Welcome email”"), /can't refuse anything\. A signed webhook/);
  });

  test("a customer using SAML is blocked, and one waiting for organization single sign-on is marked as awaiting rollout", () => {
    const report = assess(B2B);
    assert.match(reasons(report, "Organization 1", "blocks"), /SAML/);
    assert.ok(entry(report, "Organization 2").checks.some(({ status, udibo }) => status === "decide" && udibo === "awaiting rollout"));
    assert.ok(entry(report, "Custom domain").checks.some(({ udibo }) => udibo === "awaiting rollout"));
  });

  test("a name that points at nothing in the export stays visible", () => {
    const report = assess(B2B);
    for (const label of ["API access for “Deleted service”", "Connection of type okta", "Organization 2", "Trigger post-login"]) {
      assert.match(reasons(report, label, "unknown"), /not in the export's .* section/, label);
    }
    assert.match(reasons(report, "Action “Missing code”", "unknown"), /code file is missing/);
  });

  test("a setting, section, connection type or keyword the check doesn't know stays visible", () => {
    const report = assess(B2B);
    assert.match(reasons(report, "Application “Tracker”", "unknown"), /brand_new_setting/);
    assert.equal(entry(report, "Section quantumSettings").status, "unknown");
    assert.equal(entry(report, "Section networkACLs").status, "unknown");
    assert.equal(entry(report, "Connection of type quantum-handshake").status, "unknown");
    assert.equal(entry(report, "Keyword placeholders").status, "unknown");
    assert.match(reasons(report, "Missing sections"), /no roles section/);
  });
});

describe("what the report leaves out", () => {
  test("no secret, code, customer name or personal address reaches the output, in either format", () => {
    for (const args of [[B2B], ["--json", B2B]]) {
      const { status, stdout, stderr } = run(...args);
      assert.equal(status, 0);
      assert.equal(stderr, "");
      assert.doesNotMatch(stdout, /sentinel|globalThis|api\.access\.deny/i);
      assert.doesNotMatch(stdout, /[^\s@]+@[^\s@]+/);
    }
  });

  test("code in the export is never run", () => {
    assess(B2B);
    assert.equal(globalThis.exportedCodeRan, undefined);
  });

  test("the same export gives the same report", () => {
    assert.equal(run(B2B).stdout, run(B2B).stdout);
  });

  test("printed text drops addresses, token-like strings and control characters", () => {
    assert.equal(safeText("Ada ada@example.test\u001b[2J"), "Ada [email removed] [2J");
    assert.equal(safeText("key sk1live2abcdefghijklmnopqrstuv"), "key [removed]");
    assert.equal(safeUrl("https://ada:pw@app.example.test/cb?code=1#x"), "https://app.example.test/cb (query or fragment removed)");
  });
});

describe("the export's version", () => {
  test("an export whose Deploy CLI version wasn't given is reported as unchecked", () => {
    assert.equal(entry(assess(SIMPLE, {}), "Deploy CLI version").status, "unknown");
  });

  test("a version other than 9 is reported as unsupported", () => {
    assert.equal(entry(assess(SIMPLE, { deployCliVersion: "8.1.0" }), "Deploy CLI version").status, "unknown");
  });

  test("a supported version adds nothing to the report", () => {
    assert.throws(() => entry(assess(SIMPLE), "Deploy CLI version"));
  });
});

describe("an export that can't be read", () => {
  const refused = (file, message) => {
    const { status, stdout, stderr } = run(file);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /sentinel/i);
  };

  test("invalid YAML is reported by line, without its text", () => refused(write("clients:\n  - name: 'SENTINEL\n"), /^Line \d+ is not valid YAML/));
  test("a file that isn't an export is refused", () => refused(write("SENTINEL"), /does not hold a Deploy CLI export/));
  test("the directory format is refused, with the command that gives the supported one", () => refused(dir, /--format=yaml/));
  test("a missing file is refused without its path", () => refused(join(dir, "sentinel.yaml"), /could not be opened/));

  test("a section of the wrong shape is reported or refused without its text", () => {
    for (const section of ["clients: SENTINEL", "clients: [SENTINEL]", "actions: {SENTINEL: 1}", "organizations: [{connections: SENTINEL}]", "triggers: [SENTINEL]", "connections: [null]"]) {
      const { stdout, stderr } = run(write(`${section}\n`));
      assert.doesNotMatch(stdout + stderr, /sentinel/i, section);
      assert.match(stdout, /can't be assessed/i, section);
    }
  });

  test("a command without exactly one file prints its usage", () => {
    assert.equal(run().status, 2);
    assert.equal(run(SIMPLE, B2B).status, 2);
  });
});

test("a code reference that leaves the export's folder is not read", () => {
  const inside = join(dir, "export");
  fs.mkdirSync(inside);
  fs.writeFileSync(join(dir, "outside.js"), "api.access.deny('no');");
  fs.symlinkSync(join(dir, "outside.js"), join(inside, "link.js"));
  const file = join(inside, "tenant.yaml");
  for (const code of ["../outside.js", "./link.js"]) {
    fs.writeFileSync(file, `actions:\n  - name: Escape\n    code: ${code}\n    supported_triggers:\n      - id: post-login\n        version: v3\n`);
    assert.match(reasons(assess(file), "Action “Escape”", "unknown"), /was not assessed/, code);
  }
});
