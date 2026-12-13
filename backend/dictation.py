"""Transcribe short mobile recordings locally with NVIDIA Parakeet TDT v3."""

import asyncio
from contextlib import asynccontextmanager
from functools import lru_cache
import logging
import os
from pathlib import Path
import subprocess
from threading import Lock

from fastapi import APIRouter, HTTPException, Request, Response

SAMPLE_RATE = 16000
MAX_BYTES = 2 * 1024 * 1024
MAX_SECONDS = 31
FORMATS = {
    'audio/mp4': 'mov', 'video/mp4': 'mov', 'audio/aac': 'aac',
    'audio/webm': 'matroska', 'video/webm': 'matroska', 'audio/ogg': 'ogg',
    'audio/wav': 'wav', 'audio/x-wav': 'wav',
}
MODEL_FILES = ('encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt')
MODEL_DIRECTORY = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'
UNAVAILABLE = 'Dictation is temporarily unavailable.'
inference_lock = Lock()
logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def recognizer():
    import sherpa_onnx

    default = Path(sherpa_onnx.__file__).resolve().parents[1] / MODEL_DIRECTORY
    directory = Path(os.environ.get('ARBITRADE_DICTATION_MODEL_DIR', str(default)))
    encoder, decoder, joiner, tokens = (directory / name for name in MODEL_FILES)
    if not all(path.is_file() for path in (encoder, decoder, joiner, tokens)):
        raise FileNotFoundError('Parakeet model files are unavailable')
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(encoder), decoder=str(decoder), joiner=str(joiner), tokens=str(tokens),
        model_type='nemo_transducer', sample_rate=SAMPLE_RATE, num_threads=2, provider='cpu',
    )


def decode_audio(audio, container):
    try:
        result = subprocess.run([
            'ffmpeg', '-nostdin', '-v', 'error', '-protocol_whitelist', 'pipe', '-f', container,
            '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-t', str(MAX_SECONDS + 1),
            '-ac', '1', '-ar', str(SAMPLE_RATE), '-f', 's16le', 'pipe:1',
        ], input=audio, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=7, check=True)
    except FileNotFoundError as exc:
        raise HTTPException(503, UNAVAILABLE) from exc
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(422, 'Could not read this recording. Try again.') from exc
    pcm = result.stdout
    if len(pcm) > 2 * SAMPLE_RATE * MAX_SECONDS:
        raise HTTPException(413, 'Dictation clips can be up to 30 seconds.')
    if len(pcm) < SAMPLE_RATE // 3:
        raise HTTPException(422, 'The recording was too short. Try again.')
    return pcm


def transcribe(audio, container):
    if not inference_lock.acquire(blocking=False):
        raise HTTPException(429, 'Dictation is busy. Try again in a moment.')
    try:
        import numpy as np

        pcm = decode_audio(audio, container)
        samples = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        if np.sqrt(np.mean(samples * samples)) < .001:
            return ''
        model = recognizer()
        stream = model.create_stream()
        stream.accept_waveform(SAMPLE_RATE, samples)
        model.decode_stream(stream)
        return stream.result.text.strip()
    except HTTPException:
        raise
    except (ImportError, OSError, RuntimeError, ValueError) as error:
        logger.warning('Local dictation failed (%s)', type(error).__name__)
        raise HTTPException(503, UNAVAILABLE) from None
    finally:
        inference_lock.release()


def warm_model():
    try:
        with inference_lock:
            recognizer()
    except (ImportError, OSError, RuntimeError, ValueError) as error:
        logger.info('Local dictation model unavailable (%s)', type(error).__name__)


@asynccontextmanager
async def lifespan(_app):
    preload = asyncio.create_task(asyncio.to_thread(warm_model))
    try:
        yield
    finally:
        await preload


router = APIRouter(prefix='/api/dictation', lifespan=lifespan)


@router.post('')
async def dictate(request: Request, response: Response):
    content_type = request.headers.get('content-type', '').split(';', 1)[0].strip().lower()
    container = FORMATS.get(content_type)
    if container is None:
        raise HTTPException(415, 'This recording format is unsupported.')
    audio = bytearray()
    async for block in request.stream():
        if len(audio) + len(block) > MAX_BYTES:
            raise HTTPException(413, 'This dictation recording is too large.')
        audio.extend(block)
    if not audio:
        raise HTTPException(422, 'No audio was recorded.')
    response.headers['Cache-Control'] = 'no-store'
    return {'text': await asyncio.to_thread(transcribe, audio, container)}
