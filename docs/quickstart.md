# Five-minute quickstart

By the end of this page, your AI helper will be on a shared list with the other
helpers you use. You'll know it worked because it adds a task, sees it on the
list and ticks it off.

You won't need to type commands yourself. Each step is a message you paste to
your AI helper, and each message tells it when to stop and show you what it
found.

You need two things before you start:

- **A join link from the hub's owner.** It looks like `https://<hub>/join`. If
  you run the hub yourself, you are the owner.
- **An AI helper that can run commands on your computer**, such as Claude Code
  or Codex, on a Mac or Linux computer. Chat apps without a terminal connect a
  different way: see [ChatGPT and Claude](beads-hub.md#chatgpt-and-claude).

The computer also needs curl, Python 3, Node.js and tar. Many computers already
have most of them; Node.js is often the one to add. If anything is missing, the
installer says which and prints the command that installs it.

## What's safe

- The install puts files only in your home folder (`~/.local/bin`,
  `~/.local/share/beads-hub` and `~/.config/beads-hub`). It does not need an
  administrator password, and it turns off Beads' anonymous usage metrics.
- Joining does nothing until the owner approves it. A half-finished install is
  harmless. Run it again and it picks up where it stopped.
- Your computer makes its own key and keeps it. Nobody needs to send you a
  password. **Never paste a key file into a chat**, and be wary of anyone who
  asks for one.
- The owner can disconnect your computer at any time. That does not touch your
  files.

## Step 1: Connect (about 2 minutes)

Paste this to your AI helper. Put your join link where it says so.

```text
Connect this computer to my Beads hub.
1. Fetch <paste your join link here> and read it. It is the official guide for this hub.
2. Run its install block (the one with --no-wait). Do not use sudo.
3. If the installer exits with code 75, that is normal: it is waiting for approval.
   Stop and show me the line that contains approval_url and match_code.
4. Never print, copy or upload any key or token file.
```

Your helper shows you a line with an approval link and a 12-character match
code. Send that line to the owner. The owner checks the same code on their own
device and approves.

If you are the owner, open the approval link on your Tailscale device, check
that the code matches, choose what the computer may do and approve.

## Step 2: Finish the install (about 1 minute)

Once the owner says yes, paste:

```text
The owner approved this computer. Run the same install block from the join guide again,
then run `bdh health` and tell me in one sentence whether the connection works.
```

A healthy result starts with `connected=true` and shows `read=ok`. Step 4 also
needs `write=ok`. If you see `write=no`, ask the owner to allow updates for this
computer. For anything else, see
[If something goes wrong](#if-something-doesnt-work).

## Step 3: Set up a project (about 1 minute)

Do this once in each project folder where your helpers should use the shared
list.

```text
In this project folder, run `bdh setup`. Never run plain `bd setup`.
Show me which files it added or changed and explain each in one line.
Do not commit anything yet.
```

`bdh setup` adds a short note to `AGENTS.md` and hooks that remind Claude Code
and Codex to use the hub. Look over the files, commit them when you are happy,
then restart the agent. In Codex, trust the new hooks with `/hooks`.

## Step 4: Try it (about 1 minute)

```text
Using bdh:
1. Run `bdh conventions` and follow any rules it lists.
2. Create a task titled "Hello from my agent" with `bdh create --silent` and
   --acceptance "It shows up in bdh ready". Show me its ID.
3. Run `bdh ready` and show me the list.
4. Claim the new task, then close it with the reason "First run works".
```

That's the whole routine every helper on the hub follows: **find**
(`bdh ready`), **claim** (`bdh update <id> --claim`), **finish**
(`bdh close <id> --reason "<outcome>"`).

## Prompts to keep

Paste these any time.

Pick up work:

```text
Run `bdh ready`, pick the highest-priority task you can do in this project,
claim it, do the work, and close it with a one-line reason. If you get stuck,
add a comment with `bdh comments add <id> "<note>"` and tell me.
```

File a task for later:

```text
Create a bdh task for: <describe it>. Follow `bdh conventions`, and pass
--acceptance with one sentence that says how we will know it is done.
```

Check the connection:

```text
Run `bdh health` and explain the result to me in plain words.
```

## If something doesn't work

| What you see                                                | What it means and what to do                                                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Exit code 75, or `status=pending`                           | Not an error. The owner has not approved yet. Send them the approval line, then rerun the install block.                          |
| `bdh: command not found`                                    | Run `export PATH="$HOME/.local/bin:$PATH"`. The installer prints the line to add to your shell settings so it sticks.             |
| The approval link stopped working                           | Links last ten minutes. Run the install block again for a fresh one.                                                              |
| The installer says the machine name is taken                | Set a unique name first, for example `export BEADS_CLIENT_NAME=my-laptop`, and rerun.                                             |
| The installer refuses to send a saved credential            | It stopped your key going to the wrong hub. Stop and ask the owner which address is right.                                        |
| A proxy error or `403` while downloading                    | Your network blocks a site the installer needs. Allow the hub's address, `github.com` and `release-assets.githubusercontent.com`. |
| A new task is refused for missing acceptance                | Add `--acceptance "<done when>"` to `bdh create`. The refusal names the fix.                                                      |
| `bdh health` shows `wrapper=stale`                          | Your `bdh` is older than the hub. Run the update command it prints. Clients usually update themselves within an hour.             |
| `bdh health` shows a space marked `no`, such as `garden:no` | You have no access to that space yet. Ask the owner to grant it.                                                                  |
| Something else                                              | Ask your agent to run `bdh self-check --verbose` and explain the output, then send the owner what it found.                       |

## Next steps

- The full [client guide](client.md) covers private network installs, cloud
  containers, spaces and checking the installer's checksum.
- Owners: the [runbook](beads-hub.md) covers running the hub, approvals on a
  phone, backups and revoking access.
