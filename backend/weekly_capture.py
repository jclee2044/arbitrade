"""Bounded chart-visible readings for the weekly PNG legend."""
from datetime import timedelta
from typing import Annotated
from backend.provider_history import MARKET_ZONE
from backend.weinstein import confirms_volume

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

Price = Annotated[float, Field(gt=0, allow_inf_nan=False, strict=True)]
Amount = Annotated[float, Field(ge=0, allow_inf_nan=False, strict=True)]


class WeeklyBarReading(BaseModel):
    model_config = ConfigDict(extra='forbid')
    timestamp: AwareDatetime
    complete: bool = Field(strict=True)
    high: Price
    low: Price
    close: Price
    volume: Amount | None
    prior_high: Price | None
    prior_low: Price | None
    volume_multiple: Amount | None
    volume_buildup: Amount | None
    volume_buildup_four: Amount | None = None
    volume_increased: bool | None = Field(strict=True)

    @model_validator(mode='after')
    def check_range(self):
        if not self.low <= self.close <= self.high:
            raise ValueError('Close must be within its bar')
        if ((self.prior_high is None) != (self.prior_low is None)
                or self.prior_high is not None and self.prior_high < self.prior_low):
            raise ValueError('Invalid prior range')
        return self

    def participation(self, *, long=True):
        return bool(self.complete and self.volume and confirms_volume(
            self.volume_multiple, self.volume_buildup, self.volume_buildup_four if long else None,
            self.volume_increased))


class VisibleWeek(BaseModel):
    model_config = ConfigDict(extra='forbid')
    timestamp: AwareDatetime
    complete: bool = Field(strict=True)
    high: Price
    low: Price
    close: Price
    volume: Amount | None
    volume_source: str | None = Field(max_length=100)

    @model_validator(mode='after')
    def price_range(self):
        if not self.low <= self.close <= self.high:
            raise ValueError('Weekly close outside its range')
        return self


class WeeklyReadings(BaseModel):
    model_config = ConfigDict(extra='forbid')
    latest: WeeklyBarReading
    previous: WeeklyBarReading | None
    bars: list[VisibleWeek] | None = Field(default=None, min_length=1, max_length=52)

    @model_validator(mode='after')
    def same_view(self):
        if self.bars:
            weeks = [b.timestamp.astimezone(MARKET_ZONE).date().isocalendar()[:2] for b in self.bars]
            if any(a >= b for a, b in zip(weeks, weeks[1:])):
                raise ValueError('Visible weeks must be distinct and chronological')
            anchors = [self.latest, self.previous] if len(self.bars) > 1 else [self.latest]
            pairs = zip(reversed(self.bars), anchors)
            for bar, anchor in pairs:
                if not anchor or any(getattr(bar, k) != getattr(anchor, k) for k in
                                     ('timestamp','complete','high','low','close','volume')):
                    raise ValueError('Weekly readings must describe the same visible bars')
        return self

    def structure(self):
        """Classify the measured price/volume evidence. Trend still comes from the chart."""
        bar, prior = self.latest, self.previous
        if not bar.complete or not bar.prior_high:
            return 'Weekly completion or the prior range is unverified. A weekly entry is unconfirmed.'
        if (prior and prior.complete and bar.timestamp - prior.timestamp <= timedelta(days=9)
                and prior.prior_high and prior.close > prior.prior_high and prior.participation()
                and bar.low <= prior.prior_high <= bar.close <= prior.prior_high * 1.05):
            if (bar.volume_multiple is not None and 0 < bar.volume_multiple < 1 and bar.volume_increased is False
                    and bar.volume is not None and 0 < bar.volume < prior.volume):
                return (f'Quiet long retest: the earlier volume-confirmed break cleared {prior.prior_high:g}. '
                        f'The latest low tested it, the close held at {bar.close:g}, and pullback volume contracted. '
                        'This is a long setup in a supportive visible trend.')
            return 'The original pivot held on the close, but a quiet-volume retest is unconfirmed.'
        if bar.close > bar.prior_high or bar.close < bar.prior_low:
            up = bar.close > bar.prior_high
            pivot = bar.prior_high if up else bar.prior_low
            side = 'long' if up else 'short'
            if bar.close > pivot * 1.05 or bar.close < pivot * .95:
                return f'The close is outside the 5% entry band from {pivot:g}. Wait on this extended break.'
            if bar.participation(long=up):
                length = 'three' if (bar.volume_buildup or 0) >= 2 else 'four'
                basis = ('a weekly volume surge' if bar.volume_multiple >= 2 else
                         f'sustained volume buildup over the prior {length} weeks and a further increase')
                return f'In-range {side} break through {pivot:g} confirmed by {basis}. This qualifies in an aligned visible trend.'
            return ('Price broke the range but volume confirmation is unavailable.' if bar.volume_multiple is None
                    else 'Price broke the range without qualifying expansion or volume buildup.')
        if bar.high > bar.prior_high or bar.low < bar.prior_low:
            return 'Price probed beyond the prior range but the close returned inside. No confirmed directional break.'
        return 'Price closed inside its prior range without a confirmed break or qualifying pivot retest.'
