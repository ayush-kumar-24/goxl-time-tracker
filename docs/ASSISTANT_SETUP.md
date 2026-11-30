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
| Writes | start and stop a timer, complete a task, log time you forgot, create a task, change a task, set up a repeating task, and put a suggestion card on your Overview |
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

**If you want better.** For Hindi accuracy, Safari and Firefox support, or audio that
never leaves services you choose, the dictation half can be swapped for a paid
speech-to-text API (ElevenLabs Scribe, Deepgram, Whisper) called from the Edge Function
with its own key. That is a change to `supabase/functions/assistant` and the mic button,
not to anything else.

## Daily insights

**Refresh** on the Overview sends a week of your own evidence — tasks, time entries, daily
logs, repeating tasks, recent documents — and asks for at most five suggestions. Each is a
card you **Accept** (it creates the task, the repeat, or the time entry) or **Dismiss**.
Accepting a task card creates it assigned to you, in a project you can already see, even if
your role cannot create tasks for other people.

Yesterday's untouched cards are cleared each time, so the list is always today's thinking.

Nothing runs on a schedule yet: the insights are generated when you press Refresh. A nightly
run is Phase 5 in `docs/AI_ASSISTANT_PLAN.md`, and it would notify and draft only.
