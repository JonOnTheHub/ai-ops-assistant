# Warrant

An AI operations assistant that doesn't act without earning the right to.

**Try it without a password:** https://warrant.byjon.xyz/demo

Most "AI agent" demos let the model freestyle: call any tool, chain any action, execute without guardrails. Warrant is the opposite bet. It is a constrained agent where every tool sits behind a permission tier, every decision leaves a trace, and anything that leaves the system (like an email to a real person) waits for human approval. That approval then reports back honestly, not optimistically.

**Live:** https://warrant.byjon.xyz

The demo data is a fictional client, Solmara Studio, a Lagos hospitality and events design studio.

---

# The Problem

Businesses want to delegate real operational work to AI, but they can't if doing so means losing visibility into what the system did or control over what it's allowed to do unsupervised.

Warrant is built around a simple principle:

> The model proposes. The permission layer decides whether the action is allowed. Every step is logged whether it executes or not, and the system tells the truth about what actually happened.

Instead of trusting the model, Warrant trusts explicit permissions and verified outcomes. It never fabricates success, never invents an answer when the knowledge base doesn't cover the question, and says so when it can't do something.

---

# Architecture

```text
User Message
      │
      ▼
Planner (Groq • tool calling)
      │
      ▼
Permission Layer
      ├── auto            → execute immediately
      ├── log-and-run     → execute + flag in trace
      └── needs-approval  → halt, enter the approval queue
      │
      ▼
Tool Execution
      │
      ▼
Result Validator (rejects malformed tool output)
      │
      ▼
Memory Update (rolling summary + long-term facts)
      │
      ▼
Streamed Response (SSE)
      │
      ▼
Trace Batch → Live Trace Viewer
```

The orchestration is a bounded tool loop (at most 4 steps per turn). A needs-approval tool always halts the loop. Every stage writes to an append-only trace correlated by a `trace_id` for that turn, and the finished trace streams into a live side panel, so the audit trail is something you can watch happen, not just a table.

Each trace records the prompt, planning decision, permission check, tool execution, tool result, latency and final response.

---

# Permission Model

| Tool                  | Tier             | What it does                                    |
| --------------------- | ---------------- | ----------------------------------------------- |
| `searchKnowledgeBase` | `auto`           | Hybrid search over internal policy documents    |
| `getCustomer`         | `auto`           | CRM lookup                                      |
| `resolveAudience`     | `auto`           | Turns "all of catering" into a recipient list   |
| `createTask`          | `log-and-run`    | Creates a task, flagged in the trace            |
| `createLead`          | `log-and-run`    | Creates a lead, with duplicate protection       |
| `sendEmail`           | `needs-approval` | Drafts one email; sending waits for a person    |
| `sendBroadcast`       | `needs-approval` | Drafts a multi-recipient send; same gate        |

Read-only tools run automatically. Internal mutations run immediately but are highlighted in the audit trail. External actions never run automatically, and once approved the system checks the real result before reporting success to the person who approved it. The tier model is fixed: a new tool needs an explicit tier decision.

---

# Features

- 🔎 **Hybrid knowledge search.** pgvector cosine similarity plus Postgres full-text, fused with reciprocal rank fusion in TypeScript. Each result card shows a solid or hollow dot: solid means the system is confident the chunk answers the question, hollow means treat it with care. The model is told when the evidence is weak and answers "the knowledge base doesn't cover that" instead of guessing.
- 🧭 **Routed errors.** Failures are sorted into three kinds: *misunderstood* (gray), *tool failure* (red) and *partial success* (yellow outline), each with its own recovery. Retry only appears where re-running cannot repeat a side effect. A broadcast that partly failed gets "Retry failed (N)", which always goes back through a fresh approval.
- 🧠 **Memory.** A rolling conversation summary that compresses incrementally once the live window grows (it folds the old summary in instead of re-summarizing everything), plus long-term embedded memory. A banner shows when the earlier conversation was compressed, with a peek at the summary.
- ✉️ **Safe email drafting.** Drafts are stripped to plain text before the approval card exists, so what is approved is exactly what is sent. A `sendEmail` address must be a known employee, customer or lead, or one the person typed, so a model-invented address never reaches an approval card. Sandbox mode reroutes every send to a dev inbox and the completion message says so.
- ✏️ **Inline editing.** Subject and body are editable on the approval card with an explicit Save. Recipients are never editable. Highlighting body text offers five fixed rewrites (improve, shorten, grammar, formal, friendly) as a before/after preview. Nothing is applied automatically, and a changed number, amount, day or address shows a "Check this" warning.
- 📜 **Execution tracing.** Planner decisions, permission checks, tool calls, validation, latency, human edits (with before/after text) and the final response, all append-only.
- 🖥️ **Live trace viewer.** A slide-over panel that renders the full decision chain for each turn, expandable to raw input and output payloads, color-coded by outcome.
- ⚡ **Real streaming.** Server-Sent Events, token by token.

---

# How Approval Reports Back

Approving a draft first claims it atomically (`pending` to `approved`) before anything is sent, so a double click, a second tab or a replay can't send twice. The loser gets HTTP 409.

Then the result decides what happens to the draft:

| Outcome                                                         | Draft becomes | Why                                                  |
| --------------------------------------------------------------- | ------------- | ---------------------------------------------------- |
| Sent                                                            | `approved`    | Done, trace event `sent`                             |
| The email service refused the request (a 4xx)                   | `pending`     | Definitely not delivered, so it is safe to try again |
| Unknown outcome (network error, 5xx, a throw during dispatch)   | `approved`    | Delivery is unknown, so Warrant won't offer a resend |
| Broadcast where some recipients got it                          | `approved`    | Recovery is "Retry failed", through a fresh approval |

A refused send keeps the card live with the real error, so the person can edit the draft and approve again. The trace records `drafted`, `approved`, `failed` and `released` as separate events. For an unknown outcome, check delivery before creating another action.

---

# Design Language

Black and wasp yellow, brutalist geometry, utilitarian restraint: sharp corners, thick functional borders, monospace uppercase labels, no soft shadows or gradients. The one deliberate flourish, a diagonal black and yellow hazard stripe, appears only in approval states: the approval card and any trace step marked `pending_approval`. The stripe isn't decoration. It is the visual expression of the one place in the system where crossing a line has a real cost.

---

# Tech Stack

- **Frontend:** Next.js 16, React 19, Tailwind CSS v4, Framer Motion, Phosphor Icons
- **AI:** Groq, `openai/gpt-oss-120b`, tool calling, streaming
- **Embeddings:** Voyage AI, `voyage-3-lite`, 512 dimensions
- **Database:** Supabase (PostgreSQL, pgvector). SQL migrations for hybrid search are in `supabase/migrations`.
- **Email:** Resend

Environment variables (names only): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GROQ_API_KEY`, `VOYAGE_API_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_DEV_EMAIL`, `EMAIL_SANDBOX_MODE`, `AUTH_PASSWORD`, `AUTH_SECRET`.

---

# Database Schema

Nine core tables: `customers`, `leads`, `tasks`, `employees`, `kb_documents`, `long_term_memory`, `conversation_summaries`, `pending_actions`, `trace_logs`.

Retrieval uses vector and full-text candidates from Postgres, fused in application code. Fusion lives in TypeScript on purpose: SQL edits in a hosted console are untracked, and logic in the repo can be tested.

---

# Testing

```sh
npm ci
npx tsc --noEmit
for f in scripts/test-*.ts; do npx tsx $f || echo "FAILED $f"; done
npm run eval:support
```

The `scripts/test-*.ts` files run offline with in-memory stand-ins for the database and email provider. They cover the classifier, retrieval and its calibration fixtures, memory compression, plain-text cleanup, recipient checks, tool schemas, the edit, refine and retry endpoints, and the draft editor (against a DOM). The client-bundle test guards against a client component importing server-only code.

The public `/demo` page is a static, illustrative walkthrough with no server calls, locked by a Content-Security-Policy, and `scripts/test-demo-route.ts` guards that public path boundary.

The retrieval rule was calibrated on 23 labeled queries (fixtures in `scripts/fixtures`). On 115 scored results the shipped rule was 95% precise at 80% recall. The old rank-based rule was 31% precise. That is a small corpus, so treat the floor values as calibrated, not proven.

These runs do not cover live planning, hosted storage or real email delivery.

---

# Offline Demo: Support Escalation

With Node 22 or newer, from the project root:

```sh
npm ci
npm run demo:support
npm run eval:support
```

The demo shows an internal follow-up and a proposed email for a customer, Rae Vale. Type `approve` to deliver it to an in-memory outbox. Any other answer rejects it. It prints the trace and outbox, and every run starts fresh. Only dependency installation needs network access.

A fixed four-tool sequence runs through the application's real executor, retrieval, customer lookup, task creation, approval handler and email tool. `scripts/support/fixture.mjs` intercepts service requests in-process, so no credentials or database are needed. The planner is not involved, so this checks execution, approval and tracing, not model behavior.

The nine evals cover: success, weak policy evidence (opens a clarification task), CRM failure, rejection, repeated approval, concurrent approval, a refused send that recovers after release, a send with an unknown outcome (stays approved, replay gets 409), and draft queue failure.

---

# Known Limitations (documented, not hidden)

- **No `updateLead` or `getLeads` tool.** During testing the model once claimed a lead update succeeded when no tool existed. Fixed with a system-prompt honesty constraint requiring it to disclose capability gaps. The tool gap itself was left open by design.
- **Single shared password auth.** No individual accounts or roles; anyone with the shared password can approve pending actions, including sending real emails.
- **Unknown delivery is not retried.** If a send fails in a way that leaves delivery unknown, the draft stays `approved` and there is no resend button. Check delivery first.
- **Planner latency.** In one multi-step trace, about 46 of 48 seconds were planner time. Not yet optimized.
- **Free-tier rate limits.** Groq's free tier is roughly 8,000 tokens a minute, and a multi-step turn can hit 429s.
- **Keyword-exact queries.** Terse queries with little semantic content (a part number, say) can show hollow dots even when the answer exists. That is a deliberate precision-over-recall trade-off.
- **Resend sandbox.** Without a verified domain, Resend only delivers to the account owner's address, so live sends are limited to that inbox.

---

# Why "Warrant"

A warrant is permission that has to be earned before an action proceeds. That is exactly how Warrant behaves. The model never decides what it is allowed to do. It proposes, the permission layer decides, and the system reports back honestly about what actually happened.

---

Built as **Project #3** in an AI systems curriculum focused on tool calling, observability, constrained agents, human approval workflows and production-oriented AI system design.