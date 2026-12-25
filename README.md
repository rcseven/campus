# campus

The app behind my engineering course: timetable, review cards, quizzes, labs and grades. One user, one MongoDB database, a command line and a web app that share the same rules. It has no AI in it and calls no other service.

## Use it

Run these in the course folder, one level up. `./study` always picks Node 26, whatever the default is.

```bash
./study help          # every command
./study db start      # the study database, port 27027
./study web --open    # the web app, http://localhost:4321
./study test          # all tests, about 10 seconds
./study typecheck     # the types, because Node runs TypeScript without checking it
```

The first time: `npm ci` here, then `cp .env.example .env`. ../DEPLOY.md explains the database, backups and moving to another server.

## How it's built

| Folder | What is in it | What it may use |
| --- | --- | --- |
| `src/rules/` | All rules as plain functions: review days, busy days, scores, grades, timetable. The time is always an argument | Nothing else. No database, no clock, no files |
| `src/db/` | The only code that knows MongoDB: queries, migrations, backup, restore, move, start and stop | The driver and the backup tools |
| `src/services/` | One function for each thing I can do, such as mark a busy day or hand in a quiz | Rules and the store |
| `src/web/` | HTTP server, request checks, pages, browser code | Services |
| `src/cli.ts` | The commands of `./study` | Services |
| `migrations/` | Numbered changes of the data. `./study migrate` runs them after a backup | |
| `test/` | One file for each part. Each file gets its own database, so they run side by side | |

The command line and the web app call the same services, so no rule exists twice. To swap MongoDB for PostgreSQL, only `src/db/` changes.

## Decisions worth knowing

- **Scores are whole hundredths.** 74.99 is 7499, every division rounds down, and nothing can become 75 by rounding.
- **A preview and its save use the same function.** The save sends a fingerprint of the preview. If anything has changed since, nothing is saved and the new preview is shown.
- **Questions and answers are stored apart.** The pages only read questions. The key has a SHA-256 that is checked before every scoring.
- **The timer runs on the server.** The clock in the browser is only a display.
- **Two open tabs can't overwrite each other.** Every attempt has a version number, and a save only works on the version it has read.
- **One action, one transaction.** Moving six classes either works completely or changes nothing.
- **Nothing is really deleted.** Rows get a date in `deletedAt`, `removedAt` or `undoneAt`. Only scratch databases can be dropped, or real data with a tested backup from the past hour.
- **A backup counts only after a test.** It's restored next to the live data, and every collection is compared by number and content.
- **The browser never sends a command.** It names a lab, and the server runs the check.sh of that lab.
- **Plain HTML, CSS and JavaScript.** No framework and no build step. The `html` template escapes everything it gets.

## Safe on the network

In local mode, the server listens only on 127.0.0.1, checks the `Host` and `Origin` of every request, and sends a strict content policy. There is no login, because nobody else can connect.

Cloud mode refuses to start, because its login isn't built yet. That is a job for later, and I review it as a security lab.

## Packages

Only the official `mongodb` driver. `typescript` and `@types/node` are for development and never go into the image.
