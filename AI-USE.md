# AI-use record

## December 2026 · Part 4.3 decision and interaction workflow

The student specified the paper outcome display, the linked conversation, and the option to wait for confirmation when a crossover might be a liquidity sweep or false breakout. OpenAI Codex in the desktop app, a GPT-6-based coding agent, worked on the FastAPI and Vue implementation, the browser fixtures, and the report draft. Vite built the frontend, and Playwright drove Chromium to compare visible activity with disposable SQLite records. The report uses the student's supplied draft and follow-up explanation. [Outcome build prompt](prompts/290-build-paper-outcome-and-chat.md) · [Wait policy prompt](prompts/335-implement-wait-policy.md) · [Report prompt](prompts/336-part-43-report-draft.md)

At runtime, the documented OpenAI Decisions adapter uses `gpt-6-luna` for chart readings and the separate analyst and reviewer calls. The Desk Assistant uses the OpenAI Agents SDK for grounded text. The December 3 live chat check requested `gpt-5.6-luna`. The voice path uses `gpt-live-1` with WebRTC to return audio and captions for the selected saved decision. The decision and chat paths persist their structured evidence or text for inspection. Voice receives a fresh read-only summary when a call starts. Controlled fixtures supply known model replies and constructed market data to test exact outcomes and failures. [Decision adapter](backend/decision_provider.py) · [Live chat result](docs/evidence/part-43-paper-outcome/live-chat.json) · [Live speech design](docs/live-speech.md) · [Verification](docs/verification.md#part-43-paper-outcome-and-grounded-chat)

## November 11, 2026 · Indicators and Signals

The student chose the tabbed emerald sidebar, parchment header, six independent SMA/EMA periods and eight chart intervals. Codex adapted the Vue controls, implemented the EMA and exchange-calendar aggregation in Python, and used the existing Chromium suite to exercise recorded and constructed data. The student-facing summary displays a reviewed decision only for its selected candle. A regression check verifies that switching to an earlier candle with insufficient history removes the previous proposal and that Voice selects the saved result. [Prompt](prompts/49-implement-indicators-signals-workspace.md) · [Verification](docs/verification.md#indicators-and-signals-workspace).

## November 11, 2026 · Trading desk redesign

The student selected the ivory chart, parchment summary, emerald navigation, and light-blue diamond. The student requested a top-right Paper trading control, the Indicators label, continued access to existing features, and alignment with the supplied assignment. [Prompt 43](prompts/43-redesign-workstation.md).

OpenAI Codex, a GPT-6-based coding agent in the Codex desktop app, inspected the project, implemented the Vue layout, adapted the browser checks, and prepared the documentation and screenshots. Vite built the frontend. Playwright drove Chromium to inspect the actual application and exercise the simulated workflows. The feature checks used controlled model replies and synthetic microphone input. [Verification and evidence](docs/verification.md#trading-desk-redesign--november-11-2026).

One implementation decision was to keep the chart, proposal, automation, and voice components mounted while a different panel is open. Unmounting them runs cleanup that can discard a frozen chart or end a voice session. The browser checks returned to the same chart capture and active voice session, and followed an automated paper fill while viewing Chart. [Workspace implementation](frontend/src/main.js) · [Browser results](docs/screenshots/workstation-redesign/report.json).
