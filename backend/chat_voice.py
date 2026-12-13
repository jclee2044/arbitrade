"""Shared caption data and evidence encoding for chats with voice mode."""

import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class VoiceCaption(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    speaker: Literal['You', 'Assistant']
    text: str = Field(min_length=1, max_length=2000)


def voice_evidence_json(evidence):
    return json.dumps(evidence, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
