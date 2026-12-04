# Langflow flows

The app uses AI in eight places. Each one is a separate Langflow flow. The app calls a flow, gets JSON back,
and draws the result itself. Until a flow is connected, that feature runs on a built-in demo stand-in that
returns the same JSON shape, so every page works without Langflow.

## The rule: AI reads, writes, sorts and summarises. It never decides numbers.

| Done by the app (fixed rules, always the same answer) | Done by AI (where it adds real value) |
|---|---|
| Prices, package totals, discounts, promo codes | Answering questions from our documents, in the customer's words |
| System size, yield, payback (PVGIS + `data/*.json`) | Reading an electricity bill photo or PDF |
| Product compatibility, stock, the catalogue | Looking at a photo of an error, damage or a roof |
| Survey slots, bookings, orders, invoices | Sorting support tickets and writing the first reply |
| Which buttons/cards exist (a fixed list) | Summarising a chat for the person who takes it over |
| Sending anything to a customer (staff click Send) | Drafting replies and missing help articles for staff to check |

So the assistant can say *"a battery fits you"* and show the **Vault 5** card, but the price on that card,
the quote total and the survey dates come from the app, never from the model.

## How the app calls a flow

```
POST {SOLAR_LANGFLOW_URL}/api/v1/run/{flow_id}
x-api-key: {SOLAR_LANGFLOW_API_KEY}
{ "input_value": "<the input JSON below, as a string>", "input_type": "chat", "output_type": "chat",
  "session_id": "<chat session, assistant only>" }
```

- **Input:** the flow's Chat Input receives one JSON string. Put it straight into the prompt (for example as `{input}`).
- **Output:** the flow's Chat Output must return **only the JSON object** described for that flow. Code fences
  (```` ```json ````) are fine; the app strips them. If a flow returns plain text instead, the app still works,
  but with less (no cards, no scores).
- **Files** (bill_reader, photo_check): the app first uploads the file to `POST /api/v1/files/upload/{flow_id}`
  and then passes the returned path to the Chat Input as `files`. For that, set `chat_input_id` in
  `data/ai.json` to the Chat Input component's ID (shown in Langflow, for example `ChatInput-a1B2c`). The model
  must be able to see images (a vision model).
- **Errors:** if Langflow is down or slow (`timeout_s`), the page says so and offers a person. Nothing breaks.

Use a model that can follow a JSON format reliably. If your model or Langflow version offers structured
output (a JSON schema on the model or a "Structured Output" component), use it with the shapes below.

## Connecting

1. Build the flow in Langflow; copy its ID from the URL or the API panel.
2. Put the ID in `data/ai.json` under the flow's name (and `chat_input_id` for the two file flows).
   The app picks up the change without a restart.
3. Set `SOLAR_LANGFLOW_URL` and `SOLAR_LANGFLOW_API_KEY` as environment variables (never in git) and restart.
4. Open **Staff dashboard → AI flows**: each flow shows *Langflow* or *demo*, and **Test** sends a sample input
   and shows the raw answer.

---

## Build order

| # | Flow | Where it shows up | Why it matters |
|---|---|---|---|
| 1 | `knowledge_ingest` | Staff → Knowledge base | Fills the vector store. The assistant is only as good as this. |
| 2 | `assistant` | Chat on every page | Answers 80%+ of questions from documents, sells with real products, books surveys. |
| 3 | `support_triage` | New ticket (chat, account page), Staff → Tickets | Urgent problems first, safety advice instantly, first reply without waiting. |
| 4 | `handover_summary` | Chat → "Talk to a person", Staff → Inbox | Staff read 3 lines instead of 20 messages; hot leads get called first. |
| 5 | `bill_reader` | Quote page, chat | Turns a bill photo into the right system size: no typing, fewer wrong quotes. |
| 6 | `photo_check` | Chat, new ticket with photo | Identifies the error code or damage so the right technician goes with the right part. |
| 7 | `reply_draft` | Staff → Inbox → "Draft reply" | Saves staff writing time; they still check and send. |
| 8 | `knowledge_gaps` | Staff → AI insights | Turns "I don't know" answers into new help articles, so the assistant improves every week. |

1–4 give most of the value. 5–6 need a vision model. 7–8 are quick to build once 1 exists.

---

## 1. `knowledge_ingest`: keep the vector store in sync with the knowledge base

**When:** staff add, edit, switch on or switch off a document in Staff → Knowledge base.

**Input**
```json
{ "action": "upsert", "id": "battery-faq", "title": "Battery storage FAQ", "category": "Before you buy",
  "text": "full text of the document ..." }
```
`action` is `upsert` (add or replace) or `delete` (only `id` is sent).

**Output**
```json
{ "status": "indexed", "chunks": 12, "id": "battery-faq" }
```

**Components:** Chat Input → parse JSON → Split Text (about 800 characters, 100 overlap) → Embeddings → your
vector store (Chroma, Qdrant, pgvector, Astra …) in *add* mode → Chat Output.
- Store `id`, `title` and the section number with every chunk as metadata: the assistant cites them.
- For `upsert`, delete the old chunks with that `id` first, so edits don't leave stale text behind.
- No language model needed here.

---

## 2. `assistant`: the chat (the main flow)

**When:** every message a visitor or customer sends in the chat. One `session_id` per chat, so Langflow keeps the
conversation memory.

**Input** (built by the page; everything the model may talk about is in here)
```json
{
  "message": "Do I need a battery?",
  "page": "map",
  "signed_in": false,
  "customer": null,
  "on_screen": { "type": "roof_result", "address": "Katschhof 3, Aachen", "kwp": 5.0, "panels": 12,
                 "yearly_kwh": 5243, "cost": 7000, "first_year_net": 811, "payback_years": 8.8,
                 "verdict": "Good place for solar" },
  "quote": null,
  "catalog": [ { "id": "vault-5", "name": "Vault 5 Battery", "category": "battery", "price": 3490,
                 "unit": "each", "short": "5 kWh home battery" } ],
  "packages": [ { "id": "comfort", "name": "Comfort", "per_kwp": 1400, "fixed": 0, "features": ["..."] } ],
  "promos": ["WELCOME5"],
  "allowed_actions": ["show_products", "show_quote", "compare_packages", "finance", "book_survey",
                      "reschedule", "show_order", "open_ticket", "upload_bill", "upload_photo",
                      "use_roof_result", "apply_promo", "show_documents"]
}
```
For a signed-in customer, `customer` holds their name, address, system, open orders (with the next step) and
open tickets, so *"when is my installation?"* is answered from their own data.

**Output**
```json
{
  "answer": "Yes, for your roof a battery makes sense. You'd use about 35% of your power yourself without one, about 65% with a Vault 5.",
  "sources": [ { "id": "battery-faq", "section": "§2" } ],
  "actions": [ { "type": "show_products", "items": [ { "id": "vault-5", "why": "Right size for ~4,700 kWh a year" } ] },
               { "type": "book_survey" } ],
  "suggestions": ["How much does it add to my quote?", "Can I add it later?"],
  "handover": false
}
```
- `answer`: short, plain language; `**bold**`, lists and line breaks are shown.
- `sources`: the documents used (`id` from the chunk metadata, or `doc` by title). Shown as links under the answer.
- `actions`: up to 4, **only types from `allowed_actions`**. The page draws them: product cards with live prices,
  the quote, a package comparison, a finance slider, survey slots, the customer's order, a ticket form, upload
  buttons. Unknown types and unknown product IDs are ignored. Extra fields: `show_products.items[].id/why`,
  `open_ticket.subject`, `apply_promo.code`.
- `suggestions`: up to 4 follow-up questions shown as buttons.
- `handover: true` when a person should take over (complaint, discount request, legal question, the customer
  asks for one). The page then offers "Talk to a person".

**Components:** Chat Input → Retriever on the same vector store (top 4–6 chunks) → Prompt (system rules + the
input JSON + the retrieved chunks) → model with memory (Message History by `session_id`) → Chat Output.
A Langflow *Agent* is not needed: the page carries out the actions, so the model only has to choose them.

**System prompt rules (the important part)**
- Answer only from the retrieved documents and the input JSON. If they don't cover it, say you don't know and
  set `handover: true`. Never guess. (Those answers feed `knowledge_gaps`.)
- Never state a price, total, saving or date that is not in the input. Never calculate prices. To show prices,
  use `show_products`, `show_quote` or `compare_packages`.
- Never promise discounts. Offer only codes listed in `promos`.
- Recommend only products in `catalog`, at most 3, each with a one-line reason tied to the customer's numbers.
- Safety first: smoke, burning smell, sparks or water near electrics → switch off, keep away, call 112 if fire,
  and `open_ticket`.
- Use the customer's language (the documents can stay in English or German).

---

## 3. `support_triage`: sort every new ticket and write the first reply

**When:** a customer opens a ticket (chat or account page); staff can run it again from Staff → Tickets.

**Input**
```json
{ "subject": "Inverter shows E-31, no production", "text": "Since this morning ...", "topic": "Inverter",
  "customer": { "name": "Sofia Romano", "first_name": "Sofia" },
  "photo_findings": { "what_it_shows": "Inverter display with E-31", "error_code": "E-31", "...": "..." } }
```
`photo_findings` is the `photo_check` output when a photo was attached, otherwise `null`.

**Output**
```json
{ "category": "Inverter error", "urgency": "high", "needs_technician": true,
  "likely_cause": "Insulation fault on a panel string.",
  "self_fix": "Leave the inverter switched off until the technician arrives.",
  "first_reply": "Hi Sofia, sorry about this. E-31 means ...",
  "tags": ["inverter", "e-31"] }
```
- `urgency`: `urgent` (safety), `high` (no production, water, damage), `normal`, `low`. Urgent and high go to the
  top of the staff list.
- `first_reply` is shown to the customer right away, so the customer gets an answer within seconds instead of
  waiting for a person.

**Components:** Chat Input → Retriever (error codes, manuals, warranty terms) → Prompt → model → Chat Output.
**Rules:** safety cases are always `urgent` with switch-off advice; `self_fix` only from the manuals, never
"open the inverter"; never promise a visit date (the app/staff book it).

---

## 4. `handover_summary`: a 3-line brief when the chat goes to a person

**When:** the customer presses "Talk to a person", or the assistant sets `handover: true`.

**Input**
```json
{ "transcript": [ { "from": "customer", "text": "Do I need a battery?" },
                  { "from": "assistant", "text": "Yes ... [showed: Vault 5 Battery, Smart Energy Meter]" } ],
  "customer": null, "on_screen": { "type": "roof_result", "...": "..." },
  "quote": { "package": "Comfort", "kwp": 5.0, "total": 10490, "items": ["..."], "promo": "", "yearly_savings": 1100 },
  "page": "map" }
```

**Output**
```json
{ "summary": "Visitor checked a roof (5 kWp, 8.8 yrs payback), asked about batteries and wants a survey.",
  "intent": "buy", "lead_score": 82, "next_step": "Call today, offer survey Thursday.", "urgency": "high" }
```
`intent`: `buy`, `support` or `info`. `lead_score` 0–100 (the app clamps it). Staff see the summary on top of the
conversation and the score in the inbox list, so hot leads stand out.

**Components:** Chat Input → Prompt → model → Chat Output. No retrieval needed. Give the model a short scoring
guide (checked a roof +, built a quote +, asked about price or survey +, "just looking" −) so scores are consistent.

---

## 5. `bill_reader`: electricity bill → yearly use and price

**When:** "Upload bill" on the quote page or in the chat (photo or PDF, up to 8 MB).

**Input:** `{ "page": "quote" }` plus the file.

**Output**
```json
{ "yearly_kwh": 4200, "price_per_kwh": 0.32, "currency": "EUR", "supplier": "Stadtwerke Aachen",
  "tariff": "Basic household", "period": "2025-11-01 to 2026-10-31", "monthly_fixed_fee": 12.5,
  "confidence": "high", "notes": "" }
```
- The **app** turns `yearly_kwh` into the system size and battery (`SL.sizeFromBill`) and uses `price_per_kwh`
  in the savings. The model only reads the numbers.
- If the bill covers less than a year, scale to 12 months and say so in `notes`. If a number can't be read,
  leave it `null` and set `confidence: "low"`. The page then asks the customer to check it.

**Components:** Chat Input (with files) → vision model (the prompt asks for the JSON above) → Chat Output. Set
`chat_input_id` in `data/ai.json`.

---

## 6. `photo_check`: what does this photo show?

**When:** a customer sends a photo in the chat or attaches one to a ticket.

**Input:** `{ "purpose": "support", "page": "account", "customer_note": "light is red" }` plus the image.
`purpose` is `support` (a problem) or `survey` (a roof photo from a visitor).

**Output**
```json
{ "what_it_shows": "Inverter display showing error E-21", "error_code": "E-21",
  "likely_cause": "Grid voltage briefly too high; the inverter restarts by itself.", "severity": "low",
  "safe_to_use": true, "self_fix": "Wait 10 minutes ...", "needs_technician": false,
  "confidence": "medium", "notes": "" }
```
The result is shown to the customer and passed to `support_triage` as `photo_findings`.
**Rules:** if the photo shows burn marks, melted plastic or water at electrics → `safe_to_use: false`,
`severity: "high"`. Say what it cannot tell from a photo; don't guess error codes that aren't visible.

**Components:** Chat Input (with files) → optional Retriever (error code list) → vision model → Chat Output.

---

## 7. `reply_draft`: a reply for staff to check and send

**When:** staff press "✨ Draft reply" on a conversation in the inbox.

**Input**
```json
{ "type": "Sales", "customer": { "name": "Thomas Krüger", "city": "Cologne" },
  "summary": "...", "next_step": "...", "conversation": [ { "from": "customer", "text": "..." } ],
  "staff_name": "Marie" }
```

**Output**
```json
{ "reply": "Hi Thomas, ...\n\nBest regards,\nMarie",
  "needs_check": ["Check the visit date in the planner before sending."] }
```
`needs_check` lists every fact in the reply that staff must confirm (dates, prices, promises). It is shown in
yellow under the draft. Nothing is sent without a person.

**Components:** Chat Input → Retriever → Prompt → model → Chat Output.

---

## 8. `knowledge_gaps`: turn unanswered questions into new help articles

**When:** staff press "✨ Group and draft answers" in Staff → AI insights.

**Input**
```json
{ "questions": [ { "q": "Do you work in Belgium?", "count": 11 }, { "q": "Can I take the panels with me when I move?", "count": 7 } ],
  "existing_docs": ["Battery storage FAQ", "Price list 2026", "..."] }
```

**Output**
```json
{ "groups": [ { "topic": "Service area", "questions": ["Do you work in Belgium?"], "count": 11,
                "draft_title": "Where we install", "draft_answer": "...", "suggested_category": "Before you buy" } ] }
```
Staff edit the draft and press "Add to knowledge base", which runs `knowledge_ingest`. From then on, the
assistant can answer that question.
**Rule:** where the documents don't support an answer, the draft says `"Draft needed: ..."` instead of making
one up.

**Components:** Chat Input → Retriever (to avoid duplicating existing articles) → Prompt → model → Chat Output.

---

## Where AI is deliberately not used

- **The solar check itself** (size, yield, payback): PVGIS data and fixed formulas. It's exact, explainable,
  and the same every time.
- **Prices and quotes:** from `data/*.json` and the catalogue. A model must never produce a price a customer
  can hold you to.
- **Product search and filters in the shop:** normal filters are faster and clearer than a chat.
- **Bookings, orders, payments, account settings:** normal forms with fixed rules.
- **Sending messages to customers on its own:** apart from the instant first reply to a ticket (which comes
  from the manuals), staff always check and send.
