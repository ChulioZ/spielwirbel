# Connecting an AI app (MCP)

Spielwirbel is a remote [MCP](https://modelcontextprotocol.io) server. You can
connect an AI app you already use to your account and then ask it about your
games, or have it start a vote or log an evening.

The AI runs in your app, not here: Spielwirbel itself uses no AI and only answers
the app's requests.

- **Address:** `https://spielwirbel.app/mcp` (on your own instance:
  `https://<your-host>/mcp`, see [`configuration.md`](configuration.md))
- **Transport:** Streamable HTTP
- **Sign-in:** OAuth 2.1 with PKCE; apps register themselves, so there is no key
  or client id to copy

You need an account with a password or passkey. A demo account cannot be connected.

## What you can ask

- "Which of our games haven't we played for a while?"
- "Log last night: Ada and Ben played Azul, Ada won."
- "Start a vote for Ada, Ben and me: three games that take an hour at most."
- "Which votes are still open? I'd give Azul a 5 and Brass a 3."
- "We just bought Cascadia, put it on our shelf."

## Adding it to your app

The steps below follow each app's own documentation. Menus and plan limits change,
so if something looks different, go by the app's current help page.

| App | How |
| --- | --- |
| **Claude** (web, desktop) | Settings → Connectors → *Add custom connector*, then enter the address. In a Team or Enterprise plan an owner adds it first. |
| **Claude Code** | Run the command below, then `/mcp` inside a session to sign in. |
| **ChatGPT** (web) | Add a custom MCP server with the address and OAuth as sign-in. Depending on the plan this needs developer mode, may be read-only, or may not be offered. |
| **Cursor** | Add the entry below to `mcp.json`, then sign in when Cursor asks. |

```bash
claude mcp add --transport http spielwirbel https://spielwirbel.app/mcp
```

```json
{
  "mcpServers": {
    "spielwirbel": { "url": "https://spielwirbel.app/mcp" }
  }
}
```

### What has been tested

The server is tested with the official MCP TypeScript client against a local
instance: registering, signing in, and calling the tools. In **Claude**, connecting,
reading and making changes have been tried on spielwirbel.app and work. The other
apps in the table are untested. If one does not work, please
[open an issue](https://github.com/ChulioZ/spielwirbel/issues) naming the app.

## What you allow

The app sends you to Spielwirbel, where you decide:

| Permission | Scope | What it covers |
| --- | --- | --- |
| **See your rounds** | `read` | Games, sessions, ratings and the names of the people in them, for every round your account can open, including rounds shared with you |
| **Add and change things** | `write` | Adding and correcting games, starting votes and sessions, casting your own vote, recording results and logging past sessions. Yours to tick, whatever the app asks for |

What the app's provider does with the data it reads is up to them. The names of
the other people in your rounds are part of it, so decide with them in mind.

## Tools

| Tool | Permission | What it does |
| --- | --- | --- |
| `list_rounds` | `read` | Your rounds, with members, counts and the last game played |
| `get_round` | `read` | One round: members (and which were removed), tags, how many games in which state |
| `list_games` | `read` | A round's games with score, plays, player range and the day each was last played; best score or longest unplayed first |
| `get_game` | `read` | One game in detail, with its most recent sessions |
| `list_sessions` | `read` | A round's sessions, newest first, by day or game if you like |
| `get_session` | `read` | One session: who took part, votes, winners, points. Votes stay hidden while a vote is running |
| `list_open_votes` | `read` | The votes still open in your rounds, who has finished, and which games you have not rated yet. Never how anyone rated |
| `add_game` | `write` | Puts a game on the shelf, by hand or by BoardGameGeek id |
| `update_game` | `write` | Changes title, player range, playing time, tags or the BoardGameGeek link. What it changes is replaced |
| `start_vote` | `write` | Draws games that fit the players and the filters you name, and opens the vote. Everyone rates for themselves |
| `cast_vote` | `write` | Saves your own ratings in an open vote. It can never rate for another member |
| `start_session` | `write` | Starts playing one chosen game now, without a vote; the clock runs |
| `finish_session` | `write` | Ends a running session and records who won or how it ended. A result already recorded can only be corrected in the app |
| `log_past_session` | `write` | Records a game already played: day, people, winners or how it ended. The same game, day and people a second time is refused unless you say it was played again |

An app that may only read is not offered the `write` tools. Tools that name days take
the app's `timeZone` (such as `Europe/Berlin`) and count in UTC without one; a session
logged with only a day comes back without a time.

No tool can delete, retire, share, rate for someone else, close a vote or choose its winner; those stay in the app. If your
AI app wants to sign in to the website for one of them, decline: it would act with
your full account, not with the permissions you chose here. Your role in a round, the instance's
limits and all checks are the same as in the app itself.

**Titles and names are written by people.** Someone in a shared round could put
text in a game title that tries to steer an AI. Keep your app's confirmation for
changes switched on, and allow changes only if you want to use them.

## If something does not work

- **The app cannot connect:** check the address, including `/mcp` at the end. If the
  sign-in page says the request is no longer valid, start again in the app: a request
  expires, and it only works in the browser it was started in.
- **"This connection may only read":** disconnect the app here, connect it again and
  tick *Add and change things*. If the app still does not see the new tools, reload
  its tool list or start a new conversation.
- **The app says it has no tool for something:** closing a vote, deleting and the
  other actions listed above are only possible in Spielwirbel itself.
- **A session shows up under the wrong day:** tell the app your time zone.
- **The app was connected and now asks to sign in again:** your password was changed,
  or the app was not used for 30 days.
- **Still stuck, or something looks like a security problem?** Use the contact form
  on your instance, [open an issue](https://github.com/ChulioZ/spielwirbel/issues), or
  report a vulnerability privately as described in [`SECURITY.md`](../SECURITY.md).

## Disconnecting

**Account → Connected apps** lists every connected app, what it may do and when it
was last used; *Disconnect* ends its access immediately. Changing or resetting
your password disconnects all of them, and an app that has not been used for 30
days has to be connected again.
