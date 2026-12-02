"""Push the latest visible quote state with bounded per-viewer work."""
import asyncio
from contextlib import suppress
from time import monotonic
from uuid import uuid4

from fastapi import WebSocketDisconnect


SEND_TIMEOUT = 5


class QuoteSubscription:
    def __init__(self, symbols):
        self.symbols = frozenset(symbols)
        self.loop = asyncio.get_running_loop()
        self.event = asyncio.Event()
        self.notified = False

    def notify(self):
        # Serialized by the service lock. Even a burst before the event loop
        # runs can schedule only one callback for this viewer.
        if not self.notified:
            self.notified = True
            self.loop.call_soon_threadsafe(self.event.set)


async def publish(websocket, service, viewer):
    epoch = uuid4().hex
    version = 0
    previous = None
    last_sent = 0
    while True:
        viewer.event.clear()
        state = await asyncio.to_thread(service.get, viewer.symbols, viewer=viewer)
        if previous is None:
            packet = dict(type='snapshot', **state)
        elif state != previous:
            changed = {s: row for s, row in state['quotes'].items() if previous['quotes'][s] != row}
            packet = {**state, 'type': 'delta', 'quotes': changed}
            version += 1
        elif monotonic() - last_sent >= 10:
            packet = dict(type='heartbeat')
        else:
            packet = None
        if packet is not None:
            # The viewer must reconnect for a new authoritative snapshot if
            # it cannot drain one bounded publication within this deadline.
            await asyncio.wait_for(websocket.send_json(dict(epoch=epoch, version=version, **packet)), SEND_TIMEOUT)
            last_sent = monotonic()
        previous = state
        # Re-evaluate market boundaries and source age even on a quiet feed.
        with suppress(TimeoutError):
            await asyncio.wait_for(viewer.event.wait(), 1)


async def stream_quotes(websocket, service, symbols):
    if service is None:
        await websocket.close(code=1013)
        return
    await websocket.accept()
    viewer = QuoteSubscription(symbols)
    service.subscribe(viewer)
    sending = asyncio.create_task(publish(websocket, service, viewer))
    # This is a server-push-only stream. A new view opens a new subscription.
    receiving = asyncio.create_task(websocket.receive())
    try:
        done, _ = await asyncio.wait((sending, receiving), return_when=asyncio.FIRST_COMPLETED)
        if sending in done:
            sending.result()
        if receiving in done and receiving.result()['type'] == 'websocket.receive':
            await websocket.close(code=1008)
    except TimeoutError:
        with suppress(WebSocketDisconnect, OSError, TimeoutError):
            await asyncio.wait_for(websocket.close(code=1013), 1)
    except (WebSocketDisconnect, OSError):
        pass
    finally:
        service.unsubscribe(viewer)
        sending.cancel()
        receiving.cancel()
        await asyncio.gather(sending, receiving, return_exceptions=True)
