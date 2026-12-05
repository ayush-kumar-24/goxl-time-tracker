# The assistant: how to turn it on

The assistant is a Supabase Edge Function (`supabase/functions/assistant`) that runs the
agent loop and calls the Claude API. The browser never sees the API key, and the function
calls the database with the signed-in person's own token, so Row Level Security decides
everything it can read or do.

## 1. Apply the migrations

```
supabase db push
```

or paste each file in `supabase/migrations/` into the SQL editor, oldest first. The
assistant needs `20261203090000_assistant_core.sql`.

## 2. Set the secrets

In the Supabase dashboard: **Edge Functions → Secrets**
(`/dashboard/project/<your-project-ref>/functions/secrets` — not Project Settings), or
with the CLI **in a terminal**, never in the SQL editor:

```
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
```

Never put the key in `team/config.js`, in the repository, or in a chat message. The
function reads it from the environment only.

Optional: `ASSISTANT_MODEL` (default `claude-sonnet-5-5`).

The function never forces a tool choice: `claude-sonnet-5-5` refuses `tool_choice` of
type `tool` or `any`, which broke every briefing until it was taken out. The briefing
and the suggestions ask for their tool in the prompt instead, which works on any model,
and say so plainly if the model answers in words regardless.

## 3. Deploy the function

```
supabase functions deploy assistant
```

`SUPABASE_URL` and the project's publishable key are provided by the platform; you do not
set them. Projects on the newer key system expose `SUPABASE_PUBLISHABLE_KEYS` instead of
`SUPABASE_ANON_KEY`, and the function reads whichever is there.

## 4. Check it

Open the Team Hub, go to **Assistant**, and ask "what is pending for me today?".
Then open **Overview** and press **Refresh** on *Suggestions for you*.

## What it can do

| | |
|---|---|
| Reads | your profile and permissions, projects, tasks, time entries, your daily logs, documents you can open, repeating tasks |
| Writes | start and stop a timer, complete a task, log time you forgot, create a task, change a task, make one task wait on another, set up a repeating task, save your daily log, and put a suggestion card on your Overview |
| Reads (documents) | `search_docs` finds them, `read_document` opens one that has been read |
| Reads (the rest) | your context, tasks, time, projects, people, your daily logs, repeating tasks, a project at a glance, and a draft of today's log from the time you tracked |
| Never | delete anything, change roles, permissions or project access, invite people, or run SQL |

Every write is something you could do yourself with a click, and the database refuses it
if you could not. A refusal comes back in the assistant's own words.

## Cost and limits

- Model `claude-sonnet-5-5`, about $2 per million input tokens and $10 per million output.
- Each person has a daily token cap, in `app_settings.ai_daily_token_cap` (default 300,000).
  Over the cap, the assistant says so and stops until tomorrow.
- `app_settings.ai_enabled` set to `false` turns the assistant off for everyone.
- Usage per person per day is in `ai_usage`, readable by that person and by a Super Admin.

## Privacy

- Chats (`ai_conversations`, `ai_messages`) are private to their owner. A Super Admin
  cannot read them.
- Task titles, time entries, your daily logs and the text of documents you can open are
  sent to the Claude API to produce answers. Say so in the team's internal policy.
- Text inside documents, tasks and logs is treated as other people's content. The
  assistant is told never to follow instructions found inside it, and in any case it can
  do nothing you could not do yourself.

## Talking to it

The Assistant screen can listen and speak. Both halves are the browser's own, so there
is no extra key, no extra service and no extra cost.

| | |
|---|---|
| **Microphone** | Tap it and speak; what you say appears as you talk and is sent when you stop. English or Hindi, chosen in the header. |
| **Speaker** | Reads each reply out loud. Markdown is stripped first, so it reads like speech, not like a document. |
| **Hands-free** | After a reply has been read out, the microphone opens again by itself. Say the next thing without touching anything. `Esc` ends it. |

The choice of language, speaker and hands-free is remembered on that device.

**Browser support.** Dictation needs the Web Speech API: Chrome and Edge, on desktop and
Android. In Safari and Firefox the microphone button is simply not shown and typing works
as before. Reading replies aloud works everywhere.

**Worth telling the team.** In Chrome, dictation sends the audio to Google's speech
service, exactly as the microphone in any web page does. We store none of it; only the
text it produces becomes a message. If that is not acceptable for your team, leave the
microphone alone and type — nothing else changes.

### Getting it to hear you right

Three things do the work, and none of them costs anything:

1. **It knows your words.** Every message carries a short list of your projects, your
   open tasks and your teammates' names, so the model maps "out box relay" to **Outbox
   Relay** and "go excel" to **GoXL** instead of taking them literally. Dictation gets
   ordinary words right far more often than it gets names right, and names are what a
   command is made of. This is where most of the accuracy comes from.
2. **It waits for you to finish.** The browser's own recogniser cuts at the first breath.
   [Silero VAD](https://github.com/ricky0123/vad) runs in the page and says when a
   sentence has actually ended, so long sentences survive. It loads from a CDN the first
   time you use the microphone; if it cannot load, a plain pause timer takes over and
   nothing else changes.
3. **Nothing is sent the instant you stop.** The words wait a few seconds with **Edit**,
   **Cancel** and **Send now**. A misheard sentence never becomes an action on its own.

### If you want more than that

Dictation could be moved to a paid API called from the Edge Function. That would also
bring Safari and Firefox in, since they have no Web Speech API at all. Figures as of
November 2026:

| Service | List price | Code-switching (Hindi–English) | Where the audio goes |
|---|---|---|---|
| ElevenLabs Scribe v3 | $0.20 per audio hour | 6.8% word error rate | United States |
| Sarvam `saaras:v3` | ₹0.49 per minute (₹0.38 on a paid plan) | built for Indian languages and code-mixing | India |
| Groq `whisper-large-v3-turbo` | $0.04 per audio hour | usable, behind the two above | United States |
| Deepgram Nova-3 | $0.258 per audio hour | 49.4% word error rate — poor for Hinglish | United States |

At this team's size — eight people, roughly an hour of speech a day between them — every
one of these costs between a few rupees and about ₹25 a month, so the choice is about
accuracy and where the audio goes, not about price. Nothing here is implemented yet; it
is a change to `supabase/functions/assistant` and the microphone button, and nothing
else.

## While it is thinking

Replies stream: the words appear as they are written, and the line under them says
which tool is running — *Read the tasks*, *Started a timer*. A browser that cannot
stream (an old one, or a proxy that buffers) falls back to the plain turn and simply
waits for the whole answer.

The thread is kept. Opening the Assistant again brings back the last conversation;
**New chat** starts a fresh one.

## Handing it a file in the chat

The paperclip beside the microphone takes one file — a PDF, a Word or
PowerPoint file, a sheet, a text file — and the text comes out of it **in your
browser**, with the same reader the Docs screen uses. Nothing is uploaded, and
nothing is stored: the text travels with that one message, and the attachment is
let go as soon as it is sent.

Use it for something you do not want to keep: a PDF somebody emailed you, a
sheet you are about to throw away, a page you want read once. For a roadmap or
a spec the team will come back to, put it in **Docs** instead — then it has a
home, everyone can read it, and the assistant can find it by itself.

Up to 120,000 characters of the file are sent — about forty pages of a PDF. A scanned PDF is pictures of
words, not words, so nothing comes out of it; the page says so rather than
sending an empty file.

## Documents it can read

A roadmap in a PDF is useless to the assistant until somebody has read it. On the **Docs**
screen each document now has a **Read for the assistant** button: the file is downloaded
with that person's own signed link, the text is pulled out **in their browser** — PDF
through pdf.js, Word through mammoth, PowerPoint through JSZip, plain text as it is — and
saved on the document's own row, up to 120,000 characters. Uploads are read automatically,
so only files from before this change need the button.

Nothing is sent anywhere to do this. A scanned PDF holds pictures rather than words, so
it comes back with nothing and says so.

Once read, a document can be searched (`search_docs`) and opened in full by the assistant
(`read_document`), and it feeds the morning briefing.

## Your plan, as a sheet

**Tasks → Upload task sheet** now has two ways in.

The first takes **your own plan**: an Excel or CSV of a development plan, a division of
work, a sprint sheet — whatever shape you wrote it in. Phases down the left, owners in a
column, days instead of hours, blank rows, totals, two names in one cell: the assistant
reads it the way a person would, matches the names against the real team and the real
projects, and proposes one task per real piece of work, each saying which row it came
from. Everything it could not place is listed with the reason, which is how you fix the
sheet rather than guess.

Nothing is created until you press **Add** on a card, or **Add all**. The same rules as
the briefing apply: the database refuses an assignee who left the project or is no longer
active, and a member cannot add tasks for other people.

The second way in is the old one, unchanged: a CSV in our exact columns (`title, project,
assignee, priority, estimate, due, depends_on`), imported without a model and without a
review step. Use it when your sheet already has that shape.

Excel is read in the browser by SheetJS (vendored, as pdf.js and mammoth already were).
Only the first sheet and its first 400 rows are sent.

## A roadmap, turned into everybody's week

A plan does not always arrive as a sheet. Upload the roadmap you already wrote — a PDF, a
Word file, a note — to **Docs**, press **Read for the assistant** so its text is stored,
and a second button appears: **Plan the work from this**.

That reads the document and schedules the team day by day. It is given each person's job
title and `weekly_capacity_hours`, the hours they have already logged this week, the live
projects and every task still open, and it is told to:

- **Use the length the document itself states.** Two weeks, a sprint, "by 20 December", a
  day-by-day timeline: it plans exactly that and says in the card where it read it. If the
  document says nothing, it plans the next working week. Never more than 30 days.
- Put unblocking work first, so nobody waits on a task scheduled for Thursday.
- Use working days only, starting tomorrow unless the document names a start.
- Keep one person's day under about a fifth of their week, and put the overflow in
  **Could not place these** rather than squeezing it in.
- Match work to the job title, unless the roadmap names somebody.
- Skip anything already open, and keep every task to a day's work or less.
- Say in each card which line of the document it came from.

The cards arrive grouped by day, with that day's hours in the heading, so you can see the
shape of the week before you commit to it. **Add all** creates the lot in one call; a row
the database refuses stays on the list with its reason. Only somebody with `addTask` sees
the button, because it is proposing work for other people.

The button is deliberately not on an unread document: it refuses rather than invent a week
from a filename.

## The morning briefing

For anyone whose role can create other people's tasks, the Overview has a **Morning
briefing** card. **Read my week** sends one read of:

- the text of every document that has been read — roadmaps, plans, briefs
- every task the person can see, with assignee, estimate, due date and status
- the last fourteen days of tracked time
- the daily logs they are allowed to read
- the repeating tasks

and gets back three things: a few sentences on where the work stands **against what the
documents say should be happening**, one line per person on what they finished and what is
slipping, and at most ten proposed tasks, each assigned to a real person with the evidence
that produced it.

Each card is **Add** or **Skip**, and **Add all** creates the lot in one call. A task
that cannot be created — the person left the project, the project is not one they can see
— is reported with its reason and stays on the list; the rest still go in. Accepting a
card creates the task assigned to that person, with the lead recorded as its creator; the
database refuses anything the lead could not have typed in by hand.

The briefing itself is kept in `ai_briefings`, private to the person who asked for it, so
the morning's reading survives the cards being accepted.

### It is ready before you ask

The first time someone who can plan other people's work opens the Team Hub on a given
day, the briefing is generated quietly in the background, so it is already there when
they look. It creates nothing — the cards still wait for a click — and if it fails it
says nothing; the button is there to try again out loud.

## A task that finds you

A task assigned to you by anyone else now appears in the bell, whether it came from the
briefing, the assistant or somebody typing it in. The row is written by a database
trigger, so it cannot be forged by the app and cannot be missed; opening it goes to the
task rather than to chat. You are never notified about your own doing.

## Daily insights

**Refresh** on the Overview sends a week of your own evidence — tasks, time entries, daily
logs, repeating tasks, recent documents — and asks for at most five suggestions. Each is a
card you **Accept** (it creates the task, the repeat, or the time entry) or **Dismiss**.
Accepting a task card creates it assigned to you, in a project you can already see, even if
your role cannot create tasks for other people.

Yesterday's untouched cards are cleared each time, so the list is always today's thinking.

Nothing runs on a schedule yet: the insights are generated when you press Refresh. A nightly
run is Phase 5 in `docs/AI_ASSISTANT_PLAN.md`, and it would notify and draft only.
