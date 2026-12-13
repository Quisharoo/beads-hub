# Who can do what, where?

A kitchen display needs to show the shopping list. It should have no way to mark
a task done or read the work board. The owner should make that decision once,
even if the display switches from HTTP to MCP.

**Identity X may use tools T in space S.** The hub checks the grant on each
request and stamps the actor itself. There is no delete tool.

- **Identity** means a named person, machine, agent or app. Every sign-in ends
  in an identity.
- **Space** means a separate Beads database, such as work or household.
- **Tools** are the actions a space offers. The display gets just
  `shopping_list` in household.
- **Front doors** are ways to call the hub, including the CLI, MCP and HTTP.
  Adding one should leave the access decision in the hub.

## What works today

The [hub runbook](beads-hub.md) describes separate work and household boards.
Each has its own registry and keys. For the display, give its household key only
`shopping_list`. Check that it can read the list over both HTTP and MCP, that
`done` fails and that the same key cannot read work.

Joining depends on the front door. The CLI installer already lets the owner
approve a matching code. Public MCP uses GitHub owner sign-in and OAuth consent
for one board at a time. Household access is opt-in.

## What changes next

The goal is to install the hub once. Each new client shows a code. The owner
checks it on their phone and chooses the spaces and tools to grant.

1. Extend code approval to every identity, including MCP clients using OAuth.
   Record the same kind of grant whichever way the client signs in.
2. Let the owner create a space and choose its tools without writing another
   board-specific gateway.
3. Send pending approvals to the owner's phone with ntfy. The owner still checks
   the code.
4. If others ask to host a hub, give them one setup command that stops at each
   human-only step and says exactly what to do.
5. If people outside the project adopt it, ship one binary with Tailscale
   embedded via tsnet.

Keep permissions at the space and tool level. Leave enterprise gateways, plugins
and a second storage engine out until a concrete need arises.
