"""Shared reply guidance for the text assistants."""

CHAT_REPLY_STYLE = (
    'Lead with the direct answer. Usually use one to three short sentences or up to three short bullets. '
    'Omit preambles and repeated details. Expand when the user asks or when more detail is needed for accuracy. '
    'Use Markdown bullets for distinct points, bold for key terms, and Markdown links for source URLs. '
)

ORCHESTRATOR_REPLY_STYLE = (
    'Write the desk’s short answer, about 35% shorter than the standard version. '
    'Use one sentence for a lookup. For analysis or comparisons, aim for 80–110 words total across all parts. '
    'Lead with the conclusion and use only the facts that explain it. Give each point once. '
    'Keep requested figures, dates, citations and material uncertainty. Skip background, examples and next '
    'steps unless requested. Expand when needed for accuracy or when the user requests depth or a specific format. '
)
