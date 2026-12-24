/**
 * Assesses an Auth0 tenant's configuration before a move to Udibo, from the
 * `tenant.yaml` the Deploy CLI writes. It reads that file and the code files
 * beside it, and nothing else: no network, no credentials, no change to either
 * tenant, and no code from the export is run.
 *
 *   npm run assess:auth0 -- [--json] [--deploy-cli-version=<version>] <tenant.yaml>
 *
 * The report goes to stdout. It names applications, APIs, roles, Actions and
 * callback addresses, and gives everything else by its line in the file. An
 * exit code of 0 means the report was written, not that the tenant can move.
 */

import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { CAPABILITIES_CHECKED, STATUSES, assessConfig } from "./auth0-config-checks.mjs";
import { ConfigFileError, SUPPORTED_DEPLOY_CLI_MAJOR, readConfigFile, safeText } from "./auth0-config-file.mjs";

const USAGE = "Usage: npm run assess:auth0 -- [--json] [--deploy-cli-version=<version>] <tenant.yaml>";

const STATUS_LABELS = {
  blocks: "Blocks the move",
  unknown: "Can't be assessed",
  decide: "Needs a decision",
  maps: "Maps directly",
};

const VERDICT =
  "This report can't show that the tenant is ready to move. It covers configuration only: the export has no users, credentials, memberships or consent.";

/** The report as Markdown. */
export function formatReport({ groups, totals }) {
  const lines = [
    "# Auth0 configuration assessment",
    "",
    VERDICT,
    "",
    `Format: Auth0 Deploy CLI ${SUPPORTED_DEPLOY_CLI_MAJOR}, YAML. Udibo's side was checked on ${CAPABILITIES_CHECKED}.`,
    "",
    ...STATUSES.map((status) => `- ${STATUS_LABELS[status]}: ${totals[status]}`),
  ];
  for (const { title, entries } of groups) {
    lines.push("", `## ${title}`);
    for (const { label, line, status, checks } of entries) {
      lines.push("", `### ${label}${line === undefined ? "" : ` (line ${line})`}: ${STATUS_LABELS[status].toLowerCase()}`, "");
      for (const check of checks) {
        lines.push(`- **${STATUS_LABELS[check.status]}${check.udibo ? ` (${check.udibo} at Udibo)` : ""}.** ${check.reason}`);
        if (check.next) lines.push(`  Next: ${check.next}`);
        if (check.guide) lines.push(`  Guide: ${check.guide}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Runs the command with `args`; returns the exit code. */
export function main(args) {
  let options;
  try {
    options = parseArgs({ args, allowPositionals: true, options: { json: { type: "boolean" }, "deploy-cli-version": { type: "string" } } });
  } catch {
    console.error(USAGE);
    return 2;
  }
  const { values, positionals } = options;
  if (positionals.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  try {
    const report = assessConfig(readConfigFile(positionals[0]), { deployCliVersion: values["deploy-cli-version"] });
    const output = values.json
      ? `${JSON.stringify({ format: "auth0-config-assessment.v1", readiness: "not assessed", note: VERDICT, udiboCheckedOn: CAPABILITIES_CHECKED, ...report }, null, 2)}\n`
      : formatReport(report);
    process.stdout.write(output);
    return 0;
  } catch (error) {
    // Any other error's message could quote the export.
    console.error(error instanceof ConfigFileError ? error.message : `The assessment stopped on an unexpected error (${safeText(error?.name ?? "unknown")}). No report was written.`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
