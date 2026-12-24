# Check accounts and access after a move

An import count and one successful sign-in don't show that everyone reaches
the right data. `npm run reconcile` compares records you supply from before
and after the move, and answers three questions:

1. Which new account belongs to each of your application's accounts?
2. Can that person sign in?
3. Do they reach the organizations and data you expect, and nothing more?

It reads files on your machine and opens no network connection. It links no
account, changes no membership or role, and never touches your application's
data. Use it in a rehearsal, fix what it finds, and run it again.

## Try it on made-up people

```sh
npm ci
npm run reconcile -- test/fixtures/reconcile/first-run
npm run reconcile -- test/fixtures/reconcile/corrected-run
```

Five people belong to two organizations, `north` and `south`. In the first run
one person lost access, one can read a second organization's project, and one
has only an email address in common with a new account. The corrected run
clears each difference, and lists the refusal the first run had left out.

## Prepare the files

Put the files in one folder that git ignores, such as `migration/accounts/`.
Each has one JSON object per line. An unknown field is refused, so a misspelled
one can't go unnoticed.

`accountId` is always **your application's own ID** for the account: the one
your projects, purchases and other data refer to. It isn't an ID from Auth0 or
Udibo.

### Accounts

`source-accounts.ndjson`, required, has one line per account before the move:

```json
{"accountId":"acct-sam","issuer":"https://tenant.example.test/","subject":"auth0|sam","email":"sam@example.test","status":"active"}
```

`destination-accounts.ndjson`, required, has one line per account after it:

```json
{"issuer":"https://login.example.test","subject":"u-101","previousIssuer":"https://tenant.example.test/","previousSubject":"auth0|sam","email":"sam@example.test","status":"active"}
```

| Field | In | Holds |
| --- | --- | --- |
| `accountId` | source; optional in destination | Your application's ID |
| `issuer`, `subject` | both | The `iss` and `sub` that provider puts in its tokens |
| `previousIssuer`, `previousSubject` | destination, optional | The old `iss` and `sub`, when you carried them across |
| `identities` | both, optional | Linked social accounts, `[{"provider":"google","subject":"1035"}]`, with the same provider name in both files |
| `status` | both, optional | `active`, `suspended` or `unknown`. A user blocked in Auth0 is `suspended`. Leaving it out means `unknown` |
| `email` | both, optional | Used only to say that a match by email isn't enough |

For Auth0, `issuer` ends with a slash and `subject` is the `user_id`. For
Udibo, build the file from the tenant's
[directory export](https://www.udibo.com/docs/identity/export): `issuer` is
the tenant's issuer, `subject` is the user record's `id`, and `identities` come
from the `user_identity` records with that `userId`. Leave out a user you
deleted. One with `disabledAt` or `deletedAt` set can't sign in, so write
`suspended`.

A password user has no linked sign-in to match on. Either put your
`accountId` in each import record's `metadata` before the import, which the
directory export then returns, or match those people yourself in
`decisions.ndjson`. Metadata stays in Udibo until you remove it.

`import-skipped.ndjson`, optional, lists the accounts that weren't imported.
`reason` is `skipped`, `refused` or `left_out` (you chose not to import it):

```json
{"accountId":"acct-old","reason":"left_out"}
```

### Your decisions

A match counts only after you approve it. `decisions.ndjson` has one line per
decision, `approve` or `reject`, naming the exact pair:

```json
{"accountId":"acct-sam","issuer":"https://login.example.test","subject":"u-101","decision":"approve"}
```

Run the command without this file first, and read the
[details file](#see-who-each-count-is-about) for the matches to approve. Each
says what it rests on:

| Basis | Means |
| --- | --- |
| `application_id` | Both records have your `accountId` |
| `previous_identity` | The new record has the old issuer and subject |
| `linked_identity` | Both have the same social account |
| `reviewer` | You approved a pair that no identifier supports |

An approval can't override an identifier. If the new record carries another
account's `accountId` or old identity, the summary says so and the match doesn't
count until you correct the record.

**An email address never makes a match.** Two people can share one, and an
address can pass to someone else.

### Sign-in checks

`sign-in-checks.ndjson` has what happened when each person, or a test user of
the same kind, signed in. `result` is `succeeded`, `failed`,
`needs_credential` (they must set a password or use an emailed code first) or
`unknown`:

```json
{"issuer":"https://login.example.test","subject":"u-101","result":"succeeded"}
```

An active account isn't proof that its owner can sign in, so without a check
the summary says that there was none.

### Organizations and data

Write down what should be true before the move, by `accountId`. Afterwards,
record what your application answers, by the new `issuer` and `subject`.

| File | A line |
| --- | --- |
| `expected-memberships.ndjson` | `{"accountId":"acct-sam","organization":"north","member":true,"role":"admin"}` |
| `observed-memberships.ndjson` | `{"issuer":"…","subject":"u-101","organization":"north","member":true,"role":"admin"}` |
| `expected-access.ndjson` | `{"accountId":"acct-sam","organization":"south","resource":"project-2","action":"read","result":"deny"}` |
| `observed-access.ndjson` | `{"issuer":"…","subject":"u-101","organization":"south","resource":"project-2","action":"read","result":"deny"}` |

- **Expect refusals too.** Give each person something they must not reach in
  another organization, and include someone who belongs to two.
- **Ask your application, not its role table.** The observed `result` is the
  answer to a real request: `allow`, `deny`, or `unknown` after a timeout or an
  error.
- **Use one name for each organization** in all four files, even if its ID
  changed.

## Read the summary

The summary has counts and reasons only: no name, ID, address or organization.
You can share it.

- **Access lost:** you expected yes, and the answer is no.
- **Access gained:** the answer is yes where you expected no, or where you
  listed nothing.
- **Unresolved:** an answer is missing, unknown or contradictory, or it is no
  where you listed nothing. That isn't a failure, and it isn't a pass.
- **You listed no expected membership or access:** how many matched people
  nobody asked about. It doesn't stop a clear result, so check that you meant
  to leave them out.

The exit code is 0 when every account is settled and every answer is as
expected; 3 when something differs or is unresolved; 1 when a file can't be
used, with its name and line but none of its text; and 2 for a wrong command.
An account is settled when it was active before the move and its approved match
signed in, when it was suspended before and still is, or when you left it out of
the import. A run with no expected memberships, or no expected access, never
exits 0.

A 0 covers only the accounts and questions in your files.

## See who each count is about

```sh
npm run reconcile -- migration/accounts --write-details=migration/details.ndjson
```

This also writes a file with one line per account and per difference: the old
identity, your `accountId`, the new identity and the basis of the match. It is
the mapping to review, and to use in your own migration of stored identities.
Nothing is written without the option.

**Treat it as personal data**, like the files you made:

- Only your user can read it (mode 0600), and an existing file is never
  replaced.
- Keep it out of email, issues, chat and AI assistants.
- Keep it until your rollback period ends if you need the mapping to go back.
  Then delete the whole folder, with any copies and backups: `rm -r migration`.
