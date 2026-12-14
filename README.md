# ubc-mcp

An [MCP](https://modelcontextprotocol.io) server for UBC. It lets Claude, Cursor or any other MCP
client read your:

- **[Canvas](https://canvas.ubc.ca)**: courses, assignments, due dates, modules, pages,
  announcements, grades and files.
- **[Workday](https://myworkday.ubc.ca)**: timetable, grades, academic record and progress, account
  balance and statements, saved schedules, registration appointments, holds, notifications and
  to-dos. It can also search every course section with its seats, waitlist, times and rooms.
- **[Exam schedule](https://tools.students.ubc.ca/exam-schedule/)**: final exam dates, rooms and
  alpha splits.

Unofficial and not affiliated with UBC, Instructure or Workday. UBC gives students no API tokens for
Canvas or Workday, so this signs in the way you do: through CWL in a real browser. One sign-in
covers both.

## How it works

`login` opens a browser window with its own profile, separate from your everyday one. You sign in
with CWL and MFA once, and the same window signs in to Canvas and to Workday. After that the server
makes plain HTTPS requests with each site's session cookies, so normal calls don't start a browser.
It uses the Canvas REST API, and for Workday the same JSON the Workday web app loads. Workday pages
come back as text: `label: value` lines, and one JSON line per table row.

When a session expires and you saved your CWL login, the server signs in again in a hidden
browser. Workday sessions expire after an hour without use. The hidden browser fills in your CWL
login, and Duo lets it through without MFA for the 30 days the browser is trusted. Otherwise, or
once Duo wants MFA again, a browser window opens so you can sign in, and the request that triggered
it carries on once you're done.

The server only reads:

- **Canvas:** it sends GET requests only, so it can't submit assignments, post to discussions or
  send messages. File downloads are redirected to Canvas's file storage, and those requests go
  without your cookie.
- **Workday:** it opens pages and never presses a button on them. Some reports ask for parameters
  first, such as View My Grades asking for an academic period. Filling those in means sending the
  report's form, and drops, withdrawals and payments are sent the same way, so the server first
  checks what the page is.
  - It only sends the form of a page that Workday's own search lists as a report, or as a task
    named "View ...".
  - The page's name must have no word like "create", "edit" or "drop". (Workday files Create Saved
    Schedule as a report.)
  - Forms can only go to three kinds of address: a page's form, a prompt's list of choices and a
    course search. Buttons and inbox actions are out of reach.

## Requirements

- macOS, Windows or Linux
- [Bun](https://bun.sh) 1.3 or newer
- Chrome, or Edge on Windows. For Brave, Helium or another Chromium browser, set
  `UBC_MCP_BROWSER` (see Configuration).

## Setup

### 1. Install and log in

```sh
bunx ubc-mcp@latest login
```

1. Sign in with your CWL in the window that opens.
2. When Duo asks whether this is your device, say yes, so it skips MFA here for 30 days.
3. When you're through, the window asks whether to save your CWL login. Say yes, and expired
   sessions are renewed in the background, without a window.

The window then closes and the command prints your name. `login --remember` saves the login
without asking.

The login is kept in your system keychain (Keychain on macOS, Credential Manager on Windows, Secret
Service on Linux) and is only ever typed into `authentication.ubc.ca`.

You can also skip this step: the first time Claude uses Canvas or Workday, the same window opens by
itself.

If CWL ever turns the saved login down, after a password change say, it's deleted rather than
tried again, so it can't lock your account. The window opens, and the login you type there is
saved in its place.

### 2. Connect your client

Most clients take this config. Use the full path to `bunx`, which `which bunx` (`where bunx` on
Windows) prints: desktop apps don't always see your shell's `PATH`.

```json
{
  "mcpServers": {
    "ubc": {
      "command": "/Users/you/.bun/bin/bunx",
      "args": ["ubc-mcp@latest"]
    }
  }
}
```

`@latest` keeps you up to date: restarting the client picks up a new release. Bun checks for one at
most once a day.

If you use a browser other than Chrome, add `"env": { "UBC_MCP_BROWSER": "/path/to/browser" }`
next to `args`. For Claude Code use `-e UBC_MCP_BROWSER=...`; for Codex use `--env`.

<details>
<summary>Claude Code</summary>

```sh
claude mcp add ubc -s user -- "$(which bunx)" ubc-mcp@latest
```

</details>

<details>
<summary>Claude Desktop</summary>

Open Settings > Developer > Edit Config, add the config above to `claude_desktop_config.json` and
restart Claude Desktop.

</details>

<details>
<summary>Cursor</summary>

Add the config above to `~/.cursor/mcp.json`.

</details>

<details>
<summary>Codex</summary>

```sh
codex mcp add ubc -- "$(which bunx)" ubc-mcp@latest
```

</details>

Then ask something like:

- What's due this week, and when are my final exams?
- Which CPSC 310 sections in Term 2 are open on Tuesdays and Thursdays?
- What's my current grade in MATH 300, and which assignments are still missing?
- What do I owe UBC, and when is it due?

## Tools

| Tool | What it does |
|---|---|
| `canvas_get` | Any read-only [Canvas REST API](https://canvas.instructure.com/doc/api/) endpoint, with pagination handled |
| `canvas_read_file` | A Canvas file: PDFs and images as the file itself; text, code, notebooks and Word, PowerPoint and Excel files as text |
| `workday_search` | Workday's search box: finds tasks and reports by name, with the path to open each |
| `workday_get` | Opens a Workday page by task id, path or URL and returns it as text. It fills in a report's prompts, and searches, filters and pages course search |
| `workday_read_file` | A file from Workday, such as a statement PDF in My Reports, sent the same way as Canvas files |
| `ubc_exam_schedule` | Final exam date, room, alpha split and changes for any course, from UBC's public exam schedule (no login) |

### Canvas

`canvas_get` covers the whole API through one general tool. Its description lists the endpoints
that matter most to students, so models rarely need the docs. Responses leave out empty and false
fields and opaque tokens. HTML (assignment descriptions, announcements, the syllabus) comes back as
text with its links kept. Together that roughly halves assignment and to-do lists.

`canvas_read_file` works for files linked from modules, pages and the syllabus, even when a course
hides its Files tab. PDFs reach the model as PDFs, so equations, tables and figures survive. The
server keeps files in memory and never writes them to disk. Your client may keep its own copy of
what a tool returns: Claude Code saves PDFs it receives to its session folder to read them.

### Workday

`workday_get`'s description lists the pages that matter most to students, such as View My Courses,
View My Academic Record, View Account Activity, notifications and My Tasks. Models rarely need to
search.

- **Linked values** (a course, a section, a charge) show their path. Opening that path gives the
  details: a section's page has its seats, meeting room and final exam.
- **Menus** (the Academics and Finances pages, a course's sections) come back as `- label (path)`
  lines. Files show the path `workday_read_file` takes.
- **Prompts:** a page with prompts lists each one with its type and current value, and the choices
  of the ones that pick from a list. Long lists come in categories and sub-lists that the model
  names as a path: `"Future Periods > 2026-27 UBC-V Academic Year > 2026-27 Winter Term 2"`. Dates,
  numbers, text and checkboxes are filled in as well. When Workday rejects a value, the model gets
  Workday's message.
- **Course search** is Find Course Sections. Pick a term and level, then use `search`
  (`"CPSC_V 310"`) and `filters` (`{"Section Status": "Open", "Meeting Days": "Tue Thu"}`). Use
  `offset` to page through the results. Each result has the section's seats, waitlist, meeting
  times, room, reserved seats and drop and withdrawal deadlines.

Pages shrink a lot on the way: View My Courses is about 117 KB of Workday JSON and 9 KB of text.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `UBC_MCP_BROWSER` | Chrome (Edge on Windows) | Path to another Chromium-based browser, e.g. Brave |
| `UBC_MCP_DIR` | see below | Where the browser profile and sessions are kept |
| `CANVAS_URL` | `https://canvas.ubc.ca` | Another Canvas instance that signs in through a browser |
| `WORKDAY_URL` | `https://wd10.myworkday.com/ubc/` | The Workday tenant |

The profile and sessions live in `~/.ubc-mcp`, readable only by you. Anyone who can read that
folder can use your Canvas and Workday sessions, the same as with your browser's own cookies.

`bunx ubc-mcp@latest logout` deletes the profile and sessions, along with the CWL login saved in
the keychain.

## Security

Everything a tool returns goes to the model, and some of it is personal: your student number,
grades and finances. Some of it was written by other people: announcements, discussion posts,
files, hold reasons. Text like that can contain instructions aimed at the model.

This server can't act on such instructions, because it only reads. Other tools in the same client
can, for example one that fetches web pages or sends email, and could send your data elsewhere.
Keep your client asking before it uses tools like those.

## Development

```sh
git clone https://github.com/adriandlam/ubc-mcp
cd ubc-mcp
bun install
bun test           # unit tests against fake servers, plus the server over stdio; no account needed
bun run check      # type check
bun run live       # the real Canvas and Workday, signed in as you: run before a release
```

CI runs the tests and the type check on macOS, Windows and Linux for every pull request.

To release, bump `version` in `package.json` in a pull request. Merging it publishes the package
to npm and creates the GitHub release.

Where things live:

- **Tools:** each tool lives in one file: its description, what it does and how it formats the
  result. A change to a tool usually touches only that file and its test.
  - Canvas: `src/canvas-get.ts`, `src/canvas-read-file.ts`
  - Workday: `src/workday-get.ts`, `src/workday-search.ts`, `src/workday-read-file.ts`
  - Exam schedule: `src/exam-schedule.ts`
- **Clients:** `src/canvas.ts` and `src/workday.ts`. The Workday client handles the session token,
  renewal, loading the rest of a page, search, prompts and downloads.
- **Rendering:** `src/render.ts` turns Workday pages into text.
- **Sign-in:** `src/auth.ts` signs in to both sites through CWL.
- **Server:** `src/mcp.ts` registers the tools with the
  [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk).

Each answer stays under 25,000 characters. A longer one is cut at a line break with a note saying
how to ask for less, and long course searches show fewer results and say which `offset` comes
next.

Report security problems privately through the repository's Security tab ("Report a vulnerability"),
not in a public issue.

## Limitations

- **Read-only by design.** Write tools would let a model submit work, drop courses or register as
  you.
- **Office files come back as text only.** Word, PowerPoint and Excel files have no images,
  charts or speaker notes. Old .doc/.ppt/.xls files can't be read; the model gets their link
  instead.
- **Workday tables stop at 330 rows.**
- **My Tasks items are untested.** My Tasks shows how many action items you have, but the account
  this was built on had none, so the items themselves are untested.
- **Workday's home-page cards aren't read.** The announcements and "awaiting your action" cards use
  a separate API. Notifications and My Tasks cover the same ground.
- **It won't run on a headless server.** When CWL wants you to sign in again, it needs a screen to
  show the window on.
