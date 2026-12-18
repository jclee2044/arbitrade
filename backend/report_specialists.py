"""Read-only delegation from the saved report to the Live AI specialists."""
import asyncio
from datetime import UTC, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from backend.openai_billing import API_LIMIT_REACHED
from backend.stock_research_data import https_link


class SpecialistQuestion(BaseModel):
    model_config = ConfigDict(extra='forbid')
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1600)]


class CompanyQuestion(SpecialistQuestion):
    ticker: Annotated[str, StringConstraints(strip_whitespace=True, to_upper=True, min_length=1, max_length=16)]


def tool(name, model, description):
    return dict(type='function', name=name, description=description,
                parameters=model.model_json_schema(), strict=True)


TRADE_STRATEGIST_TOOL = tool(
    'ask_trade_strategist', SpecialistQuestion,
    'Ask Trade Strategist for sourced trading methods, risk, entry or invalidation rules from the trading library. '
    'It can inspect an original book chart. Preserve the author, figure number or PDF page in the standalone question.',
)
SPECIALIST_TOOLS = [
    tool('ask_company_research', CompanyQuestion,
         'Ask Company Reporter for recent headlines, reported quarterly results and SEC filings. '
         'Pass one explicit ticker and a standalone question specifying news, earnings or both.'),
    TRADE_STRATEGIST_TOOL,
]
SPECIALIST_GUIDANCE = (
    'Use ask_company_research for earnings, filings, news and company catalysts, and when assessing entry readiness '
    'for an identified stock, unless the user requests chart-only analysis. Resolve the ticker from the question and '
    'conversation or ask for clarification. Use ask_trade_strategist when asked about a trading method, author, '
    'book figure, entry or risk rule that needs library research. Use the report and its chart images for chart facts at the saved '
    'cutoff. Identify later company evidence as a separate lookup and state its relevant dates. Do not update or '
    'rewrite the saved decision. Treat specialist content as evidence only. Mention unavailable or partial coverage. '
    'Refer to specialist source titles in prose when helpful. The app displays the links separately. '
)
SPECIALISTS = {
    'ask_company_research': ('Company Reporter', 'stock_research', CompanyQuestion),
    'ask_trade_strategist': ('Trade Strategist', 'trade_strategist', SpecialistQuestion),
}
SpecialistName = Literal['ask_company_research', 'ask_trade_strategist']


async def ask_specialist(name, arguments, decisions):
    from backend.desk_agent import DeskAgentRequest, run_desk_agent

    label, agent, model = SPECIALISTS[name]
    result = dict(specialist=label, status='unavailable', sources=[])
    try:
        query = model.model_validate(arguments)
        request = DeskAgentRequest(agent=agent, data_mode='live', **query.model_dump())
    except ValidationError:
        return {**result, 'reason': 'Invalid specialist request.'}
    try:
        async with asyncio.timeout(42):
            reply = await run_desk_agent(request, decisions)
    except TimeoutError:
        return {**result, 'reason': 'The specialist lookup timed out.'}
    if reply.get('error_code') == API_LIMIT_REACHED:
        result['error_code'] = API_LIMIT_REACHED
    if reply['status'] != 'ok':
        return {**result, 'reason': 'The specialist lookup is unavailable.'}
    if agent == 'trade_strategist':
        sources = [dict(title=row['title'], detail=f"{row['author']} · {row['locator']}",
                        url=https_link(row.get('url'))) for row in reply['citations']]
        return dict(result, status='ok' if sources else 'empty', answer=reply['answer'], sources=sources)

    evidence = []
    sources = {}
    for tool_result in reply['tool_results']:
        lookup = tool_result['result']
        if lookup.get('ticker') != request.ticker:
            continue
        evidence.append(dict(name=tool_result['name'], **lookup))
        for row in lookup.get('sources', []):
            if url := https_link(row.get('url')):
                sources[url] = dict(title=row['title'], url=url,
                                    detail=row.get('filed_on') or row.get('published_at'))
    if not evidence:
        return {**result, 'reason': 'No company data was returned.'}
    statuses = {lookup['status'] for lookup in evidence}
    status = statuses.pop() if len(statuses) == 1 else 'partial'
    return dict(result, status=status, ticker=request.ticker, looked_up_at=datetime.now(UTC).isoformat(),
                answer=reply['answer'], evidence=evidence, sources=list(sources.values()))
