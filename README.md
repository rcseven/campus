<p align="center">
	<img src="assets/banner.svg" alt="Campus, the app behind my engineering course. Seven pages: Today, Calendar, Cards, Quizzes, Labs, Grades and Rules" width="100%">
</p>

<p align="center">
	<a href="#the-big-picture">Big picture</a> ·
	<a href="#start-it">Start it</a> ·
	<a href="#what-i-can-do-in-it">Pages</a> ·
	<a href="#how-it-works">How it works</a> ·
	<a href="#where-the-code-is">Code</a> ·
	<a href="#what-can-go-wrong-and-what-stops-it">Decisions</a> ·
	<a href="#safe-on-the-network">Security</a>
</p>

Campus keeps my timetable, review cards, quizzes, labs and grades. It has one user and one MongoDB database. It has no AI in it and calls no other service.

## The big picture

There are two ways in, a command line and a web app. Both call the same services, so no rule exists twice.

```mermaid
flowchart TB
    Me(("Me"))
    Me -->|"type a command"| CLI["./study<br/>command line"]
    Me -->|"open a page"| Web["Web app<br/>localhost:4321"]
    CLI --> S["Services<br/>one function for each thing I can do"]
    Web --> S
    S -->|"work it out"| R["Rules<br/>dates, scores, grades"]
    S -->|"read and save"| D["Database code"]
    D --> M[("MongoDB<br/>port 27027")]

    classDef person fill:#7c3aed,stroke:#5b21b6,color:#ffffff
    classDef app fill:#2563eb,stroke:#1e40af,color:#ffffff
    classDef data fill:#15803d,stroke:#166534,color:#ffffff
    class Me person
    class CLI,Web,S,R,D app
    class M data
```

The colours mean the same in every diagram with boxes:

| 🟣 Purple | 🔵 Blue | 🟢 Green | 🟠 Orange | ⚫ Dark grey |
| :---: | :---: | :---: | :---: | :---: |
| Me | The app | Saved data | A check that can say no | Outside the app |

## Start it

### The first time

1. In this folder, install the packages and make the settings file:

	```bash
	nvm install             # Node 26, from .nvmrc
	npm ci
	cp .env.example .env
	```

2. Download MongoDB into the course folder, one level up. [DEPLOY.md](../DEPLOY.md), step 1.1, has the commands.

3. In the course folder, start the database and fill it:

	```bash
	./study db start
	./study setup           # a new course with its topics
	./study schedule 1      # the timetable of term 1
	```

	To put a backup back instead, run `./study restore --replace` in place of the last two.

### Every day

Run these in the course folder. `./study` always picks Node 26, whatever the default is.

| I want to | Command |
| --- | --- |
| Open the web app. It also starts the database | `./study web --open` |
| Stop the web app | `./study web stop` |
| See where I am in the course | `./study status` |
| Make a tested backup | `./study backup` |
| Run all tests, about 10 seconds. The database must be running | `./study test` |
| Check the types, because Node runs TypeScript without checking it | `./study typecheck` |
| See every command | `./study help` |

[DEPLOY.md](../DEPLOY.md) also explains backups and moving to another server.

## What I can do in it

| Page | What it's for | In the terminal |
| --- | --- | --- |
| **Today** | Today's classes, what is due in 14 days, a question for my professor | `./study today`<br>`./study due` |
| **Calendar** | The timetable, and marking days when I can't attend | `./study busy` |
| **Cards** | The review cards that are due | `./study card due` |
| **Quizzes** | Quizzes and exams, with a timer | `./study start`<br>`./study submit` |
| **Labs** | Labs and assignments, with a button that checks my work | `./study check`<br>`./study submit` |
| **Grades** | The report card, with the reason for every lost point | `./study report` |
| **Rules** | What to do and not to do when I'm busy, sick, away, ahead or late, with a search. Below it, the course's `handbook.md` as it is now | |

## How it works

### A quiz, from sealed test to grade

```mermaid
flowchart TB
    F["Sealed test file"] -->|"publish"| Q[("Questions")]
    F -->|"publish"| K[("Answer key<br/>and its fingerprint")]
    Q --> T(("I take<br/>the quiz"))
    T -->|"hand in"| C{"Is the key<br/>unchanged?"}
    K --> C
    C -->|"no"| X["Nothing is scored"]
    C -->|"yes"| S["A script scores<br/>all it can check"]
    S -->|"no open answers"| G[("Grade")]
    S -->|"open answers"| H["Two graders"]
    H --> G

    classDef person fill:#7c3aed,stroke:#5b21b6,color:#ffffff
    classDef app fill:#2563eb,stroke:#1e40af,color:#ffffff
    classDef data fill:#15803d,stroke:#166534,color:#ffffff
    classDef check fill:#c2410c,stroke:#9a3412,color:#ffffff
    classDef outside fill:#475569,stroke:#334155,color:#ffffff
    class T person
    class S,X app
    class Q,K,G data
    class C check
    class F,H outside
```

- **Before:** the questions and the key are stored apart, and no page shows an answer before I hand in.
- **At the hand-in:** my answers are locked. The fingerprint is a SHA-256, so if one letter of the key has changed, it no longer matches.
- **After:** if the two graders are more than 10 points of 100 apart, a third one joins and the middle score counts.

### A busy day, from preview to save

```mermaid
sequenceDiagram
    actor Me
    participant App as Web app
    participant DB as MongoDB
    Me->>App: I can't attend on Friday
    App->>DB: Read the timetable
    App-->>Me: Preview: these classes would move
    Me->>App: Save it
    App->>DB: Read the timetable again
    alt Nothing has changed since the preview
        App->>DB: Move all classes in one transaction
        App-->>Me: Saved
    else Something has changed
        App-->>Me: Nothing saved. Here is the new preview
    end
```

The preview has a fingerprint too, and the save sends it back. That's how the app knows that I get exactly what I saw.

### A review card

Every right answer makes the wait longer. A wrong answer, at any step, starts again at 1 day.

```mermaid
flowchart LR
    A(["1 day"]) --> B(["3 days"]) --> C(["7 days"]) --> D(["16 days"]) --> E(["35 days"]) --> F(["90 days"])

    classDef app fill:#2563eb,stroke:#1e40af,color:#ffffff
    class A,B,C,D,E,F app
```

After 90 days, a right answer means another 90 days. Cards come up from Monday to Friday, and SQL cards only on Tuesday and Thursday.

### A backup

A backup counts only after it has been restored.

```mermaid
flowchart LR
    L[("Live data")] -->|"copy"| B["Backup file"]
    B -->|"restore"| S[("Scratch database")]
    S --> C{"Same as the<br/>live data?"}
    C -->|"yes"| K["Keep it, and put a<br/>second copy in iCloud Drive"]
    C -->|"no"| X["Throw it away"]

    classDef app fill:#2563eb,stroke:#1e40af,color:#ffffff
    classDef data fill:#15803d,stroke:#166534,color:#ffffff
    classDef check fill:#c2410c,stroke:#9a3412,color:#ffffff
    class B,K,X app
    class L,S data
    class C check
```

The app compares every collection by number and content. It keeps every backup from the last 2 days, then one for each of the last 14 backup days and the last 12 months.

## Where the code is

| Folder | What is in it | What it may use |
| --- | --- | --- |
| `src/cli.ts` | The commands of `./study` | Services and rules, and `src/db/` for backup, restore and move |
| `src/web/` | HTTP server, request checks, pages, browser code | Services and rules. Only `server.ts` opens the database |
| `src/services/` | One function for each thing I can do, such as mark a busy day or hand in a quiz | Rules and the store in `src/db/` |
| `src/rules/` | All rules as plain functions: review days, busy days, scores, grades, timetable. The time is always an argument | Nothing else. No database, no clock, no files |
| `src/db/` | The only code in `src/` that knows MongoDB: queries, migrations, backup, restore, move, start and stop | The driver, the backup tools and rules |
| `migrations/` | Numbered changes of the data. `./study migrate` runs them after a backup | The driver |
| `test/` | One file for each part. Each file gets its own database, so they run side by side | Everything |

To swap MongoDB for PostgreSQL, the rules, services and pages stay the same. The work is mostly in `src/db/` and `migrations/`.

## What can go wrong, and what stops it

| What can go wrong | What the app does |
| --- | --- |
| 74.99 gets rounded up to a pass | **Scores are whole hundredths.** 74.99 is 7499, and every division rounds down |
| The timetable changes between the preview and the save | **Both use the same function.** If the fingerprint is different, nothing is saved and I see the new preview |
| The answer key changes after the test is published | **The key has a SHA-256.** It's checked before every scoring |
| I change the clock in my browser | **The timer runs on the server.** The clock on the page is only a display |
| Two open tabs overwrite each other | **Every attempt has a version number.** A save only works on the version it has read |
| Moving six classes stops halfway | **One action, one transaction.** It either works completely or changes nothing |
| I remove something by mistake | **Nothing is really deleted.** Rows get a date in `deletedAt`, `removedAt` or `undoneAt` |
| The real database gets dropped | **Only scratch databases can be dropped,** or real data with a tested backup from the past hour |
| The browser asks for a dangerous command | **The browser never sends a command.** It names a lab, and the server runs the `check.sh` of that lab |
| Text in a quiz or a card contains HTML | **The `html` template escapes everything it gets** |

The web app is plain HTML, CSS and JavaScript, with no framework and no build step.

## Safe on the network

There is no login, because nobody else can connect. In local mode, the server listens only on 127.0.0.1, so not even a phone in the same Wi-Fi can reach it. A website that I visit could still try to send requests from my own browser, so every request goes through these checks:

```mermaid
flowchart LR
    R["Request from<br/>a browser"] --> H{"Sent to this<br/>app's address?"}
    H -->|"yes"| O{"From this app,<br/>not another site?"}
    O -->|"yes"| J{"If it saves:<br/>JSON, 256 KB<br/>or less?"}
    J -->|"yes"| S["Service"]
    H -->|"no"| X["Refused"]
    O -->|"no"| X
    J -->|"no"| X

    classDef app fill:#2563eb,stroke:#1e40af,color:#ffffff
    classDef check fill:#c2410c,stroke:#9a3412,color:#ffffff
    classDef outside fill:#475569,stroke:#334155,color:#ffffff
    class S,X app
    class H,O,J check
    class R outside
```

The first check reads the `Host` header, and the second reads `Sec-Fetch-Site` and `Origin`. Every answer also carries a strict content policy, so the browser runs only the app's own scripts.

Cloud mode refuses to start, because its login isn't built yet. That is a job for later, and I review it as a security lab.

## Packages

Only the official `mongodb` driver. `typescript` and `@types/node` are for development and never go into the image.
