# Discuss charts, reports, saved decisions, stock research or Watchlist stories by voice

In **AI → Desk Assistant**, select the waveform at the right of the empty message box and allow microphone
access. The call uses a numerical snapshot of the current chart. The ticker
and interval appear in chat. To discuss a specific decision, open **Voice** from
its paper record, then select the waveform. The ticker and cutoff identify the
record. Use the context selector between calls to switch to **Current chart**
or choose a different saved decision. Listen and ask a follow-up in the same call. If the browser
blocks autoplay, use the audio Play control in chat. Open **Transcript** to
see captions grouped by speaker.

On desktop, voice captions start without leading spaces. The open transcript
follows the conversation while you are at the bottom. Scroll up to review earlier
captions during a call, and scroll back to the bottom to follow again.

In **Watchlist news**, open a headline and select the waveform inside the empty
message box. The call uses the selected story and its publisher sources.
Select **End voice** to stop the microphone. You can then type a follow-up that
uses the voice captions for context. Leaving the story ends the call.

The separate mobile dictation mic sits just left of the Voice and Send slot.
Tap the mic and then **Stop dictation**. Your phone sends the short recording
to Omarchy over the private HTTPS dashboard. Parakeet runs on Omarchy and puts
the transcript into the editable draft. Dictation and voice chat share access to
the microphone, and either releases it when its session ends.

**The microphone and speakers belong to the computer running the browser.**
A Mac can use its own audio while the code/backend remain on Omarchy. Use the
existing SSH tunnel and open `http://127.0.0.1:5173` in Safari or Chrome on the
Mac. The tunnel carries dashboard/API signaling; WebRTC audio travels directly
between that browser and OpenAI. No SSH audio forwarding or Omarchy microphone
configuration is required. An in-app browser may require additional microphone
permission; a regular Mac browser is an alternative. Use localhost or HTTPS.

Click **End voice** to stop microphone tracks immediately. It sends session.close
when connected, waits for session.closed and closes the peer/audio output, with a
15second cleanup deadline. Startup failure, microphone denial, network disconnect,
decision change or panel removal closes local media/connection resources. Ending
while the permission prompt is pending also stops any tracks granted afterward.
The explicit Microphone active/off indicator reflects local capture, independently
of the connection status.

## Read-only session context

For chart calls, the browser reads the open chart's visible time range and
captures its ticker, timeframe, feed status, visible OHLC range, up to twelve
recent visible candles with available volume, and enabled study readings for
the selected visible candle. The voice model receives these numbers as text.
For Live charts between regular sessions, the server supplies the session status
and whether the visible chart reaches the expected period. The assistant mentions
this only when it matters to the answer.
In Live mode, the voice assistant can request a ticker, interval and indicators. For example, ask for a 30-minute TTWO chart with a 200-day SMA and Mansfield relative strength. The chart service sends the PNG and dated readings back to the model handling the request. In Market Analysis it uses data frozen for the selected report. Restart
voice for a new chart snapshot after switching tickers, panning or changing intervals.

In Market Analysis, voice can also ask **Company Reporter** for company headlines and reported results or **Trade Strategist** for trading methods. Open **Sources** below the transcript for the dated company lookup, filing links, and strategy citations.

For saved-decision calls, the selected paper record provides the context.
The backend reads one consistent SQLite transaction using mode=ro. It loads the
saved snapshot/hash, symbol/interval/cutoff, indicator values, analyst's actual
proposal/named answers, reviewer verdict, Python validation and any linked
application/order/fill/P&L. It also supplies current recorded balances as of the
summary read time, separately from frozen and fill-time balances.

The summary includes the recorded reason when trading evidence is incomplete.
Missing reviews, fills and account fields remain unavailable. End and start
again to refresh the record. Voice answers directly from the supplied context.
In Live AI Tools, Orchestrator voice sends substantive questions to the same routing service as typed chat. It uses the chart selection and snapshot from the start of the call and the current conversation ID. A manually selected specialist can hand off a question outside its specialty. For a clear handoff you might hear “I’ll ask the Company Reporter.” When naming several agents, the speaker says “the” before each name. If more than one agent contributes, the voice assistant receives each name with the answer. If it needs a ticker or chart before anyone can run, it asks for that input directly. The voice panel shows the returned contributors and company or library sources.

Saved-decision and replay calls use their supplied evidence. For Live chart and report calls, the browser relays the delegated chart request to FastAPI and returns the specialist’s finding to the voice conversation.

The browser requests audio, adds microphone tracks to RTCPeerConnection, creates
the oai-events data channel before its offer, sets local description and waits
for ICE gathering. It posts the SDP with the selected voice context to FastAPI. Python sends
server-owned `session` and WebRTC `transport` JSON to OpenAI's
`POST /v1/live/sessions` using the backend key. Model gpt-live-1/voice marin,
store=false, voice instructions and provider permissions are configured only on the server. The
browser applies the answer and waits for session.started. It never sends
session.start, a key or client-supplied session instructions.

WebRTC carries both audio directions. The data channel handles lifecycle and
input/output transcript deltas, preserving fragment text/spaces and timing.
Captions are grouped by speaker and are not a claim of finalized conversational
turn boundaries. Application code does not persist microphone recordings or
transcripts. Provider storage is disabled in session configuration. Verification
artifacts explicitly described below are separate test records.

<a id="stock-research-voice"></a>

## Company Reporter voice

In Live AI, choose **Company Reporter** in the chat title and select the waveform. Ask about company news, reported earnings or SEC filings. The ticker shown in the voice panel was captured when the call started. Say another ticker to look it up. **End voice** or switching agents releases the microphone. Source links and captions are available in the voice panel during the call and after End until the next call or agent change.

The research session delegates through the existing Live Responses connection. The browser asks FastAPI to run the approved news or earnings lookup and returns the data to the model. A private call credential expires or is revoked at cleanup. Company Reporter shares the typed provider adapters and their empty, cached and unavailable result statuses. The captions and sources exist for the lifetime of the voice panel. [OpenAI GPT-Live delegation guide](https://developers.openai.com/api/docs/guides/live-delegation)

## API and checks

- `POST /api/voice/chart-inspection` returns a price-and-volume PNG with requested studies for a Live capture or saved report.
- `GET /api/voice/decisions`: latest50 saved decisions with snapshots.
- `GET /api/voice/decisions/{id}`: read-only summary for inspection.
- `POST /api/voice/sessions` accepts an audio SDP offer and exactly one of
  `chart`, `report`, `decision_id` or `research`. It returns the provider session ID, WebRTC answer,
  provider mode and context-specific data, including the research call credential or frozen decision record. Extra fields
  are rejected. Negotiation is read-only and requires an explicit retry after failure.
- `POST /api/voice/research` reads news or earnings using the current research call's credential. `DELETE /api/voice/research` revokes that credential on call cleanup.

The existing private backend/.env key is reused. No SDK or new dependency was
installed. Provider failures use sanitized codes, with no raw body/key logging.
The backend HTTP request has a20second timeout, browser ICE10seconds and startup
35seconds after microphone acquisition. The app remains loopback-bound.

```bash
PYTHONPATH=backend/.packages /usr/bin/python -m unittest backend.test_voice -v
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.voice_smoke --output /tmp/arbitrade-voice-results
/usr/bin/python -m scripts.desktop_voice_smoke
PYTHONPATH=backend/.packages /usr/bin/python -m scripts.desk_chat_smoke --research
```

The repeatable SmokeTest starts isolated services and actual browser WebRTC peers
with synthetic microphone/tone tracks. The provider negotiation and captions are
**mocked**. It verifies media in both directions, two questions in one session,
current chart context on a phone, a response to client delegation, selected
SQL context, native track/peer cleanup on End, denied access, failed
provider, disconnect and late permission. Every SQLite table remains unchanged.
It cleans up its services/browser/disposable databases and makes no live call.

Separately, one actual OpenAI WebRTC session using a synthetic microphone and
application text cues returned real audio and captions matching the selected
wait decision: analyst wait/reviewer accept/valid;1000cash/zero shares/no recorded
trade. End released tracks/peer. This verifies live negotiation/output, **not a
human microphone/speaker conversation**. Captured provider output and captions
are in screenshots/voice-live-provider-2026-11-11. The physical Mac check remains
pending until the student reports what was heard and microphone release.

For that hardware check, select valid wait decision ending3332c9, Start voice,
ask “What did the agents decide for this symbol?” then “What happened to the
paper account?”, listen, End voice and confirm **Microphone: off**. Expected
record: AAPL, analyst wait, reviewer accept, valid; no linked trade, cash1000 and
zero shares. Compare the spoken answer with the on-screen summary, not a new
market quote. See [verification.md](verification.md) for actual observations.

Official sources:
[GPT-Live WebRTC guide](https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=live),
[session creation](https://developers.openai.com/api/reference/resources/live/methods/create),
[session lifecycle/transcripts](https://developers.openai.com/api/docs/guides/live-conversations).
