# Assess an Auth0 tenant before a move

`npm run assess:auth0` reads an export of your Auth0 tenant's configuration and
reports what maps to Udibo, what needs a decision, what blocks the move and
what it can't tell. Run it before you schedule anything.

It works on your machine, from files. It opens no network connection, asks for
no credentials, changes neither tenant, and never runs the code in the export.

## Try it on a made-up tenant

```sh
npm ci
npm run assess:auth0 -- --deploy-cli-version=9.6.0 test/fixtures/auth0-config/b2b/tenant.yaml
```

`test/fixtures/auth0-config/` has two invented tenants: `simple`, with one
app and one API, and `b2b`, with customers who sign in through their own
companies, a SAML application and login code.

## Export your configuration

The one supported format is the YAML export of Auth0's
[Deploy CLI](https://auth0.com/docs/deploy-monitor/deploy-cli-tool), version 9.
Its directory format, its other versions and exports from other tools are not
supported.

Follow Auth0's instructions to give the Deploy CLI an application with read
access, then export into a folder git ignores:

```sh
npx auth0-deploy-cli@9.6.0 export --format=yaml --output_folder=migration/auth0
npm run assess:auth0 -- --deploy-cli-version=9.6.0 migration/auth0/tenant.yaml
```

- **Give the version you exported with.** The file doesn't record it. Without
  `--deploy-cli-version` the report says that the version is unchecked.
- **Keep the code files where the export put them.** The report reads each
  Action's and Rule's file as text, only inside the export's folder.
- **Leave out exclusions and keyword preservation.** What the export omits
  can't be assessed, and the report says so.

An export can hold secrets, such as a connection's client secret. Keep it on
your machine, and delete the folder when you have finished with it.

## Read the report

Each application, API, role, connection, organization, login customization and
tenant setting gets the most serious of these results:

| Result | Meaning |
| --- | --- |
| Blocks the move | People or an application would stop working. Settle it first |
| Can't be assessed | The export doesn't say, or the check doesn't know the setting |
| Needs a decision | There is a way to do it at Udibo, and it differs from Auth0's |
| Maps directly | Udibo has the same setting |

Each finding gives its reason. Most have a next step, and a link to the guide
to read. "Not offered at Udibo" marks something Udibo doesn't have. "Awaiting
rollout at Udibo" marks something planned that you can't use yet. The report's
first lines say when Udibo's side was last checked, so read the linked guide
for anything you depend on.

**The report never says a tenant is ready.** The export has no users,
passwords, second factors, memberships or consent. After a rehearsal import,
[compare accounts and access](reconcile-accounts.md).

### Login code

An Action, Rule or Hook can do one of two very different jobs:

- **Tell another system about a sign-in.** A Udibo
  [webhook](https://www.udibo.com/docs/identity/webhooks) can take that over.
- **Refuse a sign-in.** A webhook can't: it arrives after the decision. Your
  application's backend has to refuse instead.

The report searches the code for calls that refuse, and marks code that has
one as blocking. A text search can miss a refusal, so code without one still
needs a person to read it. The report doesn't translate code or include it.

## Share the report

The report names applications, APIs, permissions, roles, Actions and Rules, and
callback addresses. It gives connections and organizations by their line in
the export, because their names are often your customers'. It leaves out
secrets, code, and the query of a callback address, and removes email addresses,
long numbers and common forms of token from names. Read it before you share it: a name you
chose can still say something private.

`--json` writes the same report as JSON. The same export always gives the same
output, so you can compare two runs after you change something at Auth0.

The exit code is 0 when the report was written, whatever it found; 1 when the
file can't be read, with a message that doesn't quote it; and 2 for a wrong
command.
