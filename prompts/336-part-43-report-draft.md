## Part 4.3 — AI-Assisted Automated Trading and Interaction

**Outcome:** an integrated AI-assisted trading bot with text, vision, and live audio.

- **Decision API.** Build an application endpoint that asks an AI model for a trading decision, such as buy, sell, or hold. Supply relevant market observations, indicators, and simulated-account context. Explain the information sent, the response received, and the application checks applied before the response can cause a simulated action.
- **Automated trading bot.** Connect the decision API to the trading simulation so that the application can act on checked decisions automatically. Explain how the SMA crossover and AI decision work together. Show the decision, its explanation, the action taken or skipped, and the resulting account state.
- **AI-assisted interaction.** Include a chatbot grounded in the workstation’s data and simulated activity, a vision-language model that receives and interprets chart imagery, and two-way real-time speech through a live API. These capabilities are required; students may choose whether they share a provider or model. Explain the context each receives and how its response helps the user understand the workstation.

Demonstrate the complete path from market data and indicators to a checked model decision and simulated outcome. Test invalid model responses, unavailable services, and audio-session failure; distinguish mocked checks from live-provider observations. Demonstrate the live model and audio integrations. Update the project documents, verify a clean checkout, and record the demonstration and process screencast. All trading must remain simulated.

## Submission

Upload only `report.md` to Canvas for Assignment 4, Part 3. The report must include:

- **Report.** Summarize what was completed, key design decisions, verification results, and remaining limitations. Include links to supporting documents and evidence.
- **GitHub repository.** Include the repository URL and the commit identifying the submitted version.
- **Short video.** Include an accessible link to one video lasting **30 seconds to 1 minute**, demonstrating the working application features required for that part.

**Do not upload source-code files or ZIP archives to Canvas.** Keep source code in the linked GitHub repository. Ensure that the instructor can access both the repository and the video.

For Part 4.3, this short video also serves as the combined demonstration and process screencast. Include the detailed process account in the report and evidence log; no separate process recording is required.

Follow the requirements in the [Assignment 4 overview](https://psu.instructure.com/courses/2484533/pages/assignment-4-overview-live-market-workstation), Section 6: Submission.

This part is worth 100 points. Assignment 4 has four equally weighted components: three submissions and one live in-class presentation.

---

We need to write the report for part 4.3. I've provided the assignment requirements again.

I need you to draft the report using my exact words and phrasing, identify gaps in what I'm including, and ask follow up questions as needed to get more information about my thought process. Verification results should refer to the verification log. Clean up the grammar and punctuation, and formatting for the report.

what was completed

- Inspired by Weinstein's book, I added a watch list that, provides an update on the market, on individual sectors broken down into tickers, benchmark ETFs and starred tickers which can be, favorited on the chart itself.
- I added a market analysis that uses the decision API to evaluate each of the tickers that have been selected, and rank them, and provide a overall summary of the state of the market.
- I completed a full mobile version of the app, which uses a mobile-friendly UI with separate tabs for the watchlist chart, AI tools, and backtesting. It also allows for notifications for individual tickers. Such as if I want a push notification, for when NVDA goes closes above or below a certain value, or crosses a moving average, for a given time frame.
- I added the zigzag drawing tool and extended hours shading, and the smart money concepts indicator that demarcates BOS swing points, fair value gaps, and CHoCH.
- I added a variety of small usability improvements such as keyboard shortcuts like hitting the slash to enter and replace the active ticker on desktop, and the ability to slide between pages on mobile.
- Instead of restarting the server every time, I began hosting the desktop version on Omarchy (my always-on server) as well.
- I fixed a few performance issues, such as implementing Professor Billah's recommended memory structure, and loading older candlesticks when scrolling left on the chart.

key design decisions

- For the notifications on the phone, I ran into a problem where, I would set a notification, but then not be able to see that one was active because it was, the chart was showing a different time frame, such as daily chart instead of the hourly chart. So I added, the selector for. The time frame inside of the notification pop up, and added a dot for any time frame that had a notification set, so that I could easily see which notifications were already in place, without having to look through each chart.
- I wanted the mobile version to feel like it was built for mobile, and be easily accessible, easily usable, from mobile. There were a few design decisions that I put in place specifically for that version, such as the ability to slide between different time frames instead of just tapping them. I also found that the. Light, top banner used in, the desktop version, didn't look as nice on mobile, and, I was missing the elevated, emerald green color, of the, left panel on desktop, so I inverted the colors, for the header in the mobile version.
- After thinking about it a lot, I decided to use the light blue color from the diamond on the AI tools page for both desktop and mobile. it makes sense to have light blue as an accent color in the intelligence layer of the application, since that is what the diamond represents anyway. I felt that this made the overall design feel more cohesive.
- I also made a dedicated spinning diamond asset for the AI tools sections. I felt that this made the application feel more dynamic and alive.
- I originally had the market analysis, on the watch list tab at the top, but since it is an AI feature, I thought it made more sense to, put it in the AI tab. I'm considering whether I want to add a link on the watch list to be able to, get there more quickly. But I think it might not be necessary.

verification results

remaining limitations

- I'm still waiting on access for the developer API for Charles Schwab. So real trading is not currently supported yet.
- I want to add a dedicated page for showing all of the active trades and their performance.
- I want to move the trade panel into a single row in the top, like the application shown in class. This feels a lot cleaner and takes up a lot less space compared to the full right panel that slides in and out.
- I'm considering how I can add a notifications view where I can see all of the currently active notifications without adding a full settings menu that is not needed. At this point, you can only see the notifications that are enabled for the active chart at a given time.

---

The version that I submitted for assignment 4.2 is this commit ([041a1d8426). What else has changed since that version that I can talk about in this report?

## Follow-up replies

> If I'm understanding you correctly, I wanted the bot to wait and see if the the expected behavior, was confirmed, or if there was some kind of liquidity sweep or false breakout.

> By screen craft, do you mean the video recording? I will record that myself.

> skip for now. ill give it to you once i have it
