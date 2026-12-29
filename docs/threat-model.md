# Threat model

This document says what todou defends, against whom, and what it leaves to others. A security
finding is judged against it: whether the finding is a vulnerability, and how severe it is.

A promise below is what todou is built to hold, and a way to break one is a vulnerability. A promise
states what a finding is judged against. It does not claim that the code has no bug.

## Scope

The model covers the running system: the server, the web client and the `todou` CLI, deployed as
[deploy.md](deploy.md) describes, with `auth.mode` set to `oidc` or `forward`.

- **`single` mode is a demo.** It signs anyone in as the built-in administrator without
  credentials, on purpose, and nothing about that is a finding. State that `single` mode leaves
  behind in a deployment later moved to `oidc` or `forward` is covered, except for the credentials
  named under [Non-goals](#non-goals).
- **Accounts belong to people the operator knows**: a small team, a company, a group of friends. A
  deployment where anyone can register, such as a public identity provider with no admission
  settings, is not a supported posture. A finding that only matters there is rated as if the
  attacker were a known member.
- **Projects are isolated from each other all the same.** People who know each other still hold
  projects the others must not read.

These are outside this document:

- compromised dependencies, and a compromised build or release pipeline;
- how the code is written and reviewed;
- private data entering the repository, which AGENTS.md covers under "Sanitization".

## Who is trusted

These parties are trusted completely. What they do, and what follows when one of them is
compromised, is outside the model:

- **The operator**: the host's shell, the configuration file, the database files and the backups.
- **The reverse proxies** listed in `http.trusted_proxies`.
- **The configured identity providers.**
- **GitHub's release page and the CI that builds the releases.** `todou upgrade` accepts bytes from
  no other source without asking.
- **The certificate authorities the CLI accepts for the server's certificate**: Mozilla's list, the
  ones a person names with `NODE_EXTRA_CA_CERTS`, `DENO_CERT` or `SSL_CERT_FILE`, and on macOS and
  Windows the ones installed in the system, by the person or by whoever administers the machine.
  Whoever holds the key of one of these can stand in for a server and read the token sent to it, as
  with a browser.

These roles are trusted within limits:

- **An instance admin** is trusted with everything todou stores. They read and change every project,
  act as any agent, and can rebind any account's sign-in. They are not the operator: an instance
  admin who runs code on the host, reads or writes a file outside the storage directory, reads a
  secret from the configuration, or obtains another account's token or session in plaintext has
  found a vulnerability. The trust ends when the role is revoked. From then on they are an ordinary
  account holder, and it is a vulnerability if they or an agent of theirs still reach anything
  beyond the project memberships they hold.
- **A project admin** is trusted with everything inside their project, and is an adversary outside
  it.

## Adversaries

- **The anonymous visitor**, who holds no credential. todou is defended against this adversary
  first.
- **An account holder outside the project.**
- **A project member below the role an action needs.** The lowest role, guest, reaches only the
  cards it opened.
- **A compromised agent**: whoever holds exactly one agent's machine token, whether the token
  leaked or the agent follows instructions in text it read.
- **Content**: markdown, mermaid, file names, display names and attachments, written by anyone who
  may write and shown in another person's browser or terminal.
- **Another website** open in a signed-in person's browser, including one on a sibling host of the
  same site, such as `other.corp.example` beside `todou.corp.example`.
- **Around the CLI**: a checked-out directory, the responses of a server, a server a person was led
  to log in to, other Unix users on the machine, and an anonymous party who wants a CLI login
  approved.

## Promises

### The anonymous surface

Without a credential, a visitor reaches the entries in this table and nothing else:

| Entry | What it gives |
|---|---|
| `/api/auth/*` | The sign-in method and the provider labels; starting and completing a sign-in; creating a CLI login request and polling it. The same poll redeems the one-time code of a browser login. A browser whose own sign-in was refused for want of an account is told, for an hour, the subject the provider gave for it. |
| `/api/version` | The version, the addresses the deployment declares as its own (`http.public_origin` and `http.usercontent_origin`), the origins in `external_content.trusted_origins`, and whether the image proxy is on |
| `/api/branding/{image}` | The logo an instance admin gave the instance, as a PNG; 404 while there is none |
| `/api/cli`, `/api/cli/{name}` | The CLI downloads, where `http.cli_dist_dir` is set |
| `/api/openapi.json` | The API document |
| `/api/invites/preview` | For an invite link that still works: the project's name, the display name of the person who made the link, and the role it gives. The token in the link is the credential. Every link that does not work gets the 404 of one that never existed. |
| `/api/batch` | Several of the entries above in one request; each one is authenticated separately |
| Static files | The web client's shell and assets. The shell carries the name an instance admin gave the instance and the addresses of its logos, where there are any. Its Content-Security-Policy names the addresses the client loads from: those above, the image proxy's origin, and the storage bucket where browsers fetch files from it directly |
| The user content domain, where `http.usercontent_origin` is set | For a host name that todou signed: a page that links to the card the name belongs to, and a redirect from a file's address to todou. Neither looks the card up, and the name itself already carries the project and the card number. A file's content needs the domain's own session. |
| The image proxy's host, where `external_content.image_proxy.origin` is set | For an address that todou signed, until it expires: the one image the address names, fetched from its own host. Nothing else. The signature is the credential, and todou gives it only to a reader of a text that contains the image. |

- Any other endpoint that answers an anonymous caller is a vulnerability. In `forward` mode a
  caller that reaches the backend port without passing a trusted proxy is anonymous too.
- An anonymous visitor learns nothing about this instance beyond its version, the addresses named in
  the table above, how to sign in, and the name and logos an instance admin gave it. They cannot
  learn whether an account, a project or a card exists, or how many accounts there are. Whoever
  holds an invite link that still works also learns what the table says of it.
- An anonymous visitor changes no lasting state. What they can leave behind is a CLI login request,
  which expires in 15 minutes and is rate-limited per address, and the temporary state of a sign-in
  in progress.
- The sign-in flow cannot be misused. It does not sign a browser in to an attacker's account, it
  does not deliver an authorization code to another host, and it does not redirect off the site
  afterwards.
- What the login page and Settings → Sign-in state about a person or a provider is what the server
  knows. The subject shown to somebody who was refused is the one their own sign-in in that browser
  has just brought back, and a provider is called by the name the configuration gives it. The address
  of the page chooses which of todou's own sentences is shown, and puts no words of its own in one.
- Every anonymous request has a bounded cost; see [Availability](#availability).

### Confidentiality

- A non-member reads nothing of a project and cannot tell whether a named project, card, account or
  attachment exists. The answer is the one that a name which does not exist gets.
- A member reads what the capability table in `projects/shared/src/permissions.ts` gives their
  role, and no more. A guest reads the cards it opened. It does not see the member list, or any
  figure that covers the whole project.
- An account's login, display name and avatar are visible to the accounts that share a project with
  it, to its owner when it is an agent, and to instance admins. Its email address is not part of
  what other accounts see.
- A project admin adds an account to their project by its exact login, without asking it, and from
  then on the two share a project. The answer tells them whether that login exists. By id they add
  only an account they can already see, and any other id is answered like one that nobody has.
- A person who joins by an invite link does so by hand, signed in, on todou's own page. From then on
  they share a project with its members. Opening the link tells nobody and uses nothing up.
- An account's inbox, read marks, mutes, preferences and token list are its own. No other member
  reads them.
- A leak is anything a caller can tell apart from response bodies and status codes.

### Integrity and attribution

- A role does what the capability table gives it, and no more.
- The author shown on a card, a comment, an answer or a verdict is the account that was
  authenticated when it was created. Nobody below instance admin can make it show another account.
- Editing another person's text is allowed where the role allows it, and it leaves a record. Each
  edit keeps the text it replaced and the account that replaced it. Deleting, restoring and moving
  a card each leave an event that names who did it. Nobody below instance admin can remove these
  records.
- Timestamps come from the server. A client cannot choose the time of its own write.
- Removing a member, or lowering their role, takes effect from that account's next request, and on
  the event streams it already has open.
- The harness, model and session shown beside a write are reported by the client and are not
  verified. Whether the author is a person or an agent comes from the account, and no report
  changes it.

### Agents

An agent is a machine account owned by a person. These hold for whoever has exactly an agent's own
token:

- The agent is in a project only while its owner is a member there, and its role allows nothing that
  the role of its owner's membership does not. The order of the roles does not settle this: a guest
  opens cards and a reader does not, so a reader's agent is never a guest. An owner who is an
  instance admin is no exception: what they reach as one does not count.
- It cannot create credentials. It cannot issue a token, create an agent, approve a CLI login, make
  or revoke an invite link, or change a sign-in. It cannot join a project by an invite link either.
- It stops when its token is revoked, when it is deactivated, and when its owner is
  deactivated.
- Its writes show the agent as their author, never a person.

No action is reserved for people. An agent whose role allows it may answer a question, give a
verdict on a spec or close a card. The defence is that the write shows the agent as its author.

Where an agent can read its owner's token, the server cannot tell the two apart and they are one
principal. This is the case when both run as the same Unix user, and when a CLI profile acts as the
agent with the owner's token.

### What an agent or a terminal is shown

The CLI hands the text of a card to agents and terminals. todou is responsible for showing where
that text came from:

- Each piece of text is tied to one login. The output shows whether the author is a person or an
  agent, and marks an author who is a guest.
- Text on a card cannot pass for the CLI's own lines: an author line, an event line, or a hint the
  CLI prints for agents.
- The terminal does not execute control sequences found in the text.

### The browser

- No content runs script in todou's own origin, whatever the entry: markdown, mermaid, a file name,
  an SVG or an attachment.
- A page shown in the attachment sandbox reads neither todou's cookies, DOM and API, nor the files
  of another card.
- **A file that says it is a PDF runs nothing as a page, whatever is in it.** A PDF is the one
  attachment todou frames without a `sandbox` on the element, because Chromium's PDF viewer does not
  load in one. The element is an `<iframe>`, or an `<embed>` on an iPhone or an iPad, where an
  `<iframe>` shows only the first page.
  - What holds it is the type the file is answered with. The `type` on an `<embed>` holds nothing: a
    browser that is answered `text/html` runs the page whatever the element says. todou draws a file
    this way only when the file's type is `application/pdf`. `/view` then answers with that type,
    with `nosniff`, and under a `sandbox` policy without `allow-same-origin`. The storage bucket,
    where browsers fetch from it directly, answers from an origin of its own with the type that the
    signed address names. A file that has not been sent yet, or a part of a mail, is at an object
    URL whose type todou set.
  - Chromium and Firefox ask `object-src` about an `<embed>` or an `<object>`, not `frame-src`. On
    todou's own pages `object-src` names todou, object URLs and the storage bucket, and nothing that
    `frame-src` does not name.
  - Safari does not ask `object-src` about one whose `type` is `application/pdf` (measured with 27.0
    on a Mac, and 26.4 and 27.3 on iOS), and 27.3 on iOS does not ask `default-src` either. Only a
    `sandbox` stops it there. A `sandbox` does not stop an `<iframe>`, which `default-src` does. So
    a page that somebody else wrote has both while its network is off: an attachment, a file
    previewed before it is sent, a mail, and everything on the user content domain.
  - todou's own pages have no `sandbox`, so in Safari a PDF in an `<embed>` there may come from any
    host. Nobody else can put one there: an `<embed>` or an `<object>` written in a card or a comment
    is shown as text.
- Another website cannot write through a signed-in browser, and cannot frame todou's pages.
- **Opening a card sends no request to a host its authors chose, until the reader allows it.** This
  covers markdown images, the HTML, XML and SVG attachments embedded in the text, and anything else
  that loads by itself. An embedded page still runs when the card opens; it runs without network
  access. Allowing is the reader's decision for their own browser, or the operator's for the whole
  instance; an author or a project admin cannot allow it for the reader, and the page cannot allow
  it for itself, whatever address it takes or goes to. Where a browser offers no way to close a
  channel, that channel is listed by name under [Non-goals](#non-goals); any channel not listed there
  is a vulnerability.
- **Previewing a file that has not been sent yet keeps the same promise, on the same terms.** The
  file a reader picks in a composer may have been written by somebody else, and it is held to this in
  the viewer and in a new tab. An HTML, XML or SVG file runs there without network access, and the
  preview has no control that allows it. The picture a composer draws of a file, and the file's
  Download link, run no script and reach no host when opened by themselves.
- **Opening a mail, an HTML page attached to one, or a picture in either by itself, runs no script
  and reaches no host the sender chose, not even to connect to it.** No control allows any of this.
- **The server sends no request to an address a user supplied**, with one exception that is off by
  default: the image proxy. Its other outbound requests go to the identity providers and the storage
  backend named in the configuration.
- Where the operator turns the image proxy on, these hold:
  - It reaches public addresses only. Loopback, private and link-local addresses, this machine and
    todou's own hosts are refused, and every redirect and every resolved address is checked again. A
    host in `allow_private_hosts` is exempt, and the consequences are the operator's.
  - It passes on images only, with a limit on their size and on the time each takes.
  - It gives the image's host nothing of the reader's: no cookie, address, browser or referrer.
  - It is not a general proxy. It fetches only addresses that todou signed, and todou signs an
    address only for a reader of a stored text that contains it.

### Availability

These hold against anyone below instance admin, the anonymous visitor included:

- One request does not stop other people's requests for more than 10 seconds, crash the process or
  exhaust its memory. A `/api/batch` call counts as one request.
- One tenant's ordinary use does not make another project's requests fail, and does not damage its
  data.
- Creating projects does not exhaust the server's memory.
- On an endpoint an anonymous visitor reaches, one connection holds a bounded amount of the
  server's resources.

### Credentials

- No usable credential can be read back. The database, the backups, the logs and the API responses
  hold no token or session in plaintext, apart from the response that creates one. A stored
  credential that is useless without a secret from the configuration file, such as an identity
  provider's refresh token, is not usable on its own.
- A stolen token does not outlive its revocation. A token without the `auth` scope, and every
  agent's token, cannot create a credential. A web session can, because a session is the person.
- Revocation is immediate. Revoking a token, signing out, disabling an agent and disabling an
  account take effect from the next request, and end the event streams already open.
- An account is matched to a sign-in by provider and subject. A matching username or email address
  never joins two accounts.
- todou stores no passwords.

#### Invite links

- A link gives one thing: membership of one project, in a role below admin, to a signed-in person
  who presses Join. It signs nobody in and creates no account. The admission settings and
  `auto_create` hold for whoever carries one as they do for anybody else.
- It is shown once, to the person who made it. What is stored is its hash and its first six
  characters, by which a project's admins tell its links apart.
- It expires within 30 days. Any admin of the project can revoke it, and that holds from the next
  request.
- A link for one person lets one person in, however many try at the same time.
- It works only while the person who made it is an active account that is an admin of the project or
  of the instance.
- An account removed from a project cannot come back by a link that was there when it was removed.
- It never changes the role of an account that is already in the project.
- `single` mode makes no links, so a deployment that leaves it has none from that time.

### Network and configuration

- Encrypting the connection is the reverse proxy's job, and an eavesdropper on the path is outside
  the model. todou does not weaken a TLS deployment: where `http.public_origin` is `https`, a
  session cookie without `Secure` is a vulnerability.
- A page on a sibling host of the same site is an adversary. It cannot write through the reader's
  browser, and it cannot set or replace todou's session cookie.
- The server refuses to start with a configuration that cannot be safe. With a configuration that
  is risky and has a legitimate use, it starts with a warning, [deploy.md](deploy.md) describes the
  risk, and the consequences are the operator's. A dangerous configuration that deploy.md does not
  warn about is a defect in todou.

### The CLI

- A checked-out directory cannot take a credential or run code. Its configuration file chooses a
  project and a server and nothing else about the requests a command sends, and a token is never
  sent to a server that only such a file names. The server it chooses is the server of that
  directory. Logging in to it does not make it the server of any other directory: `todou login`
  sets the default server only where none is set, and says which server the default still is when
  that is another one.
- A server's response cannot make the CLI run code, write a file outside the directory it was told
  to write to, or send this server's token to another host, by a redirect or any other way.
- A command the CLI suggests can be pasted as it is printed. Every value in it is quoted for the
  shell, wherever the value came from: a checked-out directory, a server, the text of a card, or the
  person's own configuration and command line. Pasting it runs `todou` and nothing else.
- A token from a browser login reaches only the server whose page approved it. The page tells the CLI
  its own address, and the CLI sends neither the code nor a token to the server it was asked to log
  in to unless that address is the server's own, or the person's configuration or command line names
  it as the same server. The address a server declares for itself is not followed on its word alone,
  and neither is wherever its page sends the browser.
- No token exists until the CLI has made that check. The page hands the CLI a one-time code, which
  the issuing server redeems once, within two minutes, and only together with a secret that the CLI
  keeps to itself until then. A server with this check gives no token through the browser to a CLI
  without it.
- `todou upgrade` installs only bytes whose checksum GitHub's release publishes, unless a person
  explicitly chooses otherwise. They choose by answering the question it asks, which shows the
  server's address and the directory's configuration file where such a file chose it, or by passing
  `--yes`. `--yes` does not extend to a server that only such a file names.
- Other Unix users on the machine cannot read the stored token, and cannot receive what the browser
  delivers to a login that is waiting for it. What they can see of that login, its process arguments
  and its port, does not let them deliver to it themselves or make it give up the port.
- Other Unix users on the machine cannot choose the agent session the CLI takes itself to be in, and
  with it the profile a command uses and where a watch sends what it reads. The CLI reads a session
  record, and the agent extensions write one, only where nobody else can write.
- A CLI login is approved by a signed-in person, by hand, on todou's own page. The page shows
  truthfully who is asking and which account the token will belong to. An approval cannot be
  triggered from another site or inside a frame. A `--no-browser` login is approved only after the
  person types the code their terminal printed; a link cannot fill it in. The page names the site it
  is on, to be compared with the link the terminal printed.

## Non-goals

A finding that amounts to one of these is not a vulnerability.

Agents:

- What an agent does after reading text whose author is shown correctly.
- An agent that can read its owner's token acting as its owner.
- A decision made by an agent where a person was expected.
- A false harness, model or session beside a write.
- The channel a harness uses to deliver messages into an agent's session.

Confidentiality:

- Sizes that sequential numbers reveal. A card's number shows roughly how many cards its project
  holds, and project and account ids show the same about the instance.
- Timing differences, unless what they reveal is a secret value: a token, a session, or the state
  of a sign-in.
- The version, which anonymous visitors can read.
- What someone took while they had access: files already downloaded, and presigned storage links and
  signed image addresses until they expire.
- A person with read access copying content elsewhere.
- Erasure. An edit keeps the replaced text in the card's history, and a trashed card stays in the
  database. Removing text for good is done by the operator, in the database.
- An old project slug claimed by someone else after a rename.
- A removed member's own macros still naming the project. A personal macro kept for one project
  carries that project's id, current slug and current name in its owner's macro list, whether or not
  the owner can still read the project, until the owner deletes it or keeps it for another project.
  Nothing else of the project is shown there.

Integrity and attribution:

- What a project's shared macro sends. Any writer can change one, and the change leaves no record.
  Whoever presses it is the author of the comment, the commands and the verdict it sends, and
  answers for them: the writers of a project trust each other that far.

The browser:

- A sandboxed page drawing a sign-in form, opening `prompt` dialogs, or starting a download, with or
  without a click. What it collects cannot leave until the reader allows network access.
- What remote content and a sandboxed page do once the reader has allowed them, including sending
  requests anywhere and learning the reader's address.
- An HTML, XML or SVG page, embedded or previewed before it is sent, reaching its author with network
  access off, by one of the channels the reader's browser has no way to close. Each tells the author
  when the page was opened:
  - `preconnect`, and with it the reader's address: Firefox, and Chromium before 152;
  - WebRTC, and with it the reader's address: Firefox, and Chromium before 152;
  - DNS prefetch, and with it the reader's DNS server: Chromium before 152;
  - sending a frame, or itself, to another host, which connects before it is refused, and with it the
    reader's address: Chromium before 152.

  Safari has not been tested for these four.
- An image's host learning that somebody opened the card, and when, from the image proxy's request
  after a reader allowed it.
- A link that leads to a malicious site.
- On a user content domain: a page setting cookies that the pages of other cards can read, and a
  card's storage staying in the browser after its attachment is deleted.

Availability:

- Request floods whose cost grows in step with the number of requests, anonymous ones included.
  Limiting rates and connections is the reverse proxy's job.
- An account filling the disk or the database with requests that each stay within the limits. The
  remedies are admission at the identity provider, the project limit, and disabling the account.

Credentials and accounts:

- Expiry. A token without an expiry date stays valid, and a web session has no absolute lifetime.
- A removal at the identity provider reaching todou by itself. An instance admin deactivates
  the account.
- What a stolen credential does before it is revoked.
- The first person to sign in to a new deployment becoming instance admin.
- A token issued in `single` mode staying valid after the deployment leaves it, and a session too
  where it left on v0.6.8 or earlier. Later versions end every session on the first start outside
  `single` mode. The rest is the operator's to end, with the command that
  [deploy.md](deploy.md#tokens-issued-in-single-mode) describes.
- Who joins by a link that still works. A link lets in whoever holds it: passed on, leaked or sent
  to the wrong person, it works, and shows the names it shows, until it is used up, expires or is
  revoked. Someone who was removed and comes back with another account is the same case.
- An invite link in a browser's history and in the reverse proxy's access log. Its token is part of
  the address of its page.

The CLI:

- Another process of the same Unix user reading the CLI's token.
- Another Unix user keeping a person's omp or Pi extension from working, by making its directory in
  the shared temporary directory first. They read nothing and choose nothing by it, and setting
  `XDG_RUNTIME_DIR` avoids it.
- A person persuaded to approve a CLI login they did not start. Typing into the approval page a code
  that came from anywhere but their own terminal is such a login. So is a `--no-browser` request that
  another server opened here, handing its code to the person's own terminal; the link in that
  terminal does not lead to this site.
- A person who tells the CLI, in their configuration or with `--same-as`, that two addresses are one
  server.
- A token pasted by hand into `todou login --manual` for a server that did not issue it.
- A browser login approved on a server older than the check above. Its page does not name itself, and
  over https the CLI has nothing else to go by.
- A compromised server directing agents through the text of cards. The server is where authorship
  comes from.

## Severity

A level comes from who can carry the finding out, and what it crosses.

| What is crossed | Anonymous | Needs an account |
|---|---|---|
| Reaching the host; a credential in plaintext or a configuration secret; taking over another account | Critical | High |
| Reading or writing across a boundary: another project, beyond a role, an agent beyond its owner, script in todou's origin | Critical | High |
| Forged records: a write shown as another account, a removed edit record, a chosen timestamp | Critical | High |
| Impersonation in what is shown: text passing for the CLI's own lines or for another author, control of the terminal | High | Medium |
| Stopping the instance with few requests; breaking another tenant's requests or data | High | Medium |
| Telling whether something exists; exposing a reader's address and reading time | Medium | Low |
| Hardening: the finding needs a configuration mistake first, or control of a sibling host | Low | Low |

Adjustments:

- A finding that needs its victim to take a deliberate step, such as allowing, running or
  approving, drops one level. Opening a card is not such a step, and neither is running `todou`
  inside a directory that somebody else wrote. Running `todou login` for the server such a directory
  names is one, and so is pasting a command the CLI suggests.
- A finding only an instance admin can carry out counts only where it reaches the host, a
  configuration secret or a credential in plaintext, and is Medium.
- What is left over from an instance admin role since revoked is rated in the "Needs an account"
  column, whoever arranged it and when.
- A finding against the preview of a file that has not been sent yet is rated in the "Needs an
  account" column, whoever wrote the file.
- A finding that only matters where anyone can register is rated in the "Needs an account" column.
- For a finding against the CLI, the host in the first row is the machine the CLI runs on. A finding
  that only the server's operator, or whoever has compromised the server, can carry out is rated in
  the "Needs an account" column.
- A finding that takes over an account only once an instance admin has bound a sign-in to it by hand
  is Low, whoever starts it. It waits for a step by the account's owner and another by the admin, in a
  deployment where a provider does not create accounts.
- A finding against the CLI that needs another account on the machine it runs on is rated in the
  "Needs an account" column.

## Changes that start here

A change of one of these kinds updates this document first:

- a new endpoint that an anonymous visitor reaches;
- a new path by which the server requests an address a user supplied;
- a new role, or a change to what a role or a capability reaches;
- a new way of rendering content that loads or runs something by itself;
- a new kind of credential, or a new trusted party.

A finding the model does not cover is still reported, marked as not covered. Once it is ruled on,
the ruling is added here.
