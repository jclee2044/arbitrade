"""Measured, user-visible tool activity for one routed Live desk assignment."""
from contextlib import contextmanager
import json
from time import monotonic


def elapsed_ms(start):
    return round((monotonic() - start) * 1000)


class ToolCall:
    def __init__(self, name, ticker=None):
        self.name = name
        self.ticker = ticker
        self.start = monotonic()
        self.duration = None
        self.status = 'interrupted'

    def finish(self, status):
        self.duration = elapsed_ms(self.start)
        self.status = status

    def summary(self):
        result = dict(name=self.name, status=self.status,
                      elapsed_ms=self.duration if self.duration is not None else elapsed_ms(self.start))
        if self.ticker:
            result['ticker'] = self.ticker
        return result


@contextmanager
def measured_lookup(calls, name, ticker=None):
    """Instrument a non-SDK lookup at the point it actually runs."""
    call = ToolCall(name, ticker)
    if calls is not None:
        calls.append(call)
    try:
        yield call
    except Exception:
        call.finish('failed')
        raise


def runner_hooks(calls):
    if calls is None:
        return None
    from agents import RunHooks
    from agents.tool import ToolOutputText

    class ToolHooks(RunHooks):
        def __init__(self):
            self.pending = {}

        async def on_tool_start(self, context, agent, tool):
            call = ToolCall(tool.name)
            calls.append(call)
            self.pending[context.tool_call_id] = call

        async def on_tool_end(self, context, agent, tool, result):
            # Chart tools can return text plus an image. Only read their status.
            if isinstance(result, list):
                result = next((part.text for part in result if isinstance(part, ToolOutputText)), None)
            if isinstance(result, str):
                try:
                    result = json.loads(result)
                except ValueError:
                    result = None
            call = self.pending.pop(context.tool_call_id, None)
            if call is None:
                return
            if isinstance(result, dict):
                chart = result.get('context')
                call.ticker = result.get('ticker') or (chart.get('ticker') if isinstance(chart, dict) else None)
                call.finish(result.get('status') or 'completed')
            else:
                call.finish('completed')

    return ToolHooks()
