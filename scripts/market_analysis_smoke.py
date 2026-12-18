"""Check the scheduled watchlist page using disposable services and Chromium."""
import argparse
from pathlib import Path
import os
import sys
from scripts.history_smoke import verify

if __name__ == '__main__':
    if '--composer' in sys.argv[1:]:
        parser = argparse.ArgumentParser(description='Verify one chat composer action across screen sizes.')
        parser.add_argument('--composer', action='store_true')
        parser.add_argument('--frontend', type=Path)
        args = parser.parse_args()
        os.environ['ARBITRADE_COMPOSER_SMOKE'] = '1'
        verify(Path('/tmp/arbitrade-composer-smoke'), 'scripts.market_analysis_fixture:app',
               'scripts/market_analysis_smoke.mjs', 'Controlled Desk Assistant and Market Analysis chat',
               ports=(18619, 15619), timeout=110, frontend=args.frontend.resolve() if args.frontend else None)
    elif '--image-retention' in sys.argv[1:]:
        parser = argparse.ArgumentParser(description='Verify the five-day report image deadline.')
        parser.add_argument('--image-retention', action='store_true')
        parser.add_argument('--frontend', type=Path)
        parser.add_argument('--api-root', type=Path, default=Path.cwd())
        parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-report-image-expiry'))
        args = parser.parse_args()
        verify(args.output.resolve(), 'scripts.market_analysis_fixture:app', 'scripts/report_image_retention_smoke.mjs',
               'Five-day expiry with frozen report time and automatic SQLite cleanup', ports=(18469, 15469),
               timeout=110, frontend=args.frontend.resolve() if args.frontend else None, api_root=args.api_root.resolve())
    elif '--book-entries' in sys.argv[1:]:
        parser = argparse.ArgumentParser(description='Read an eligible retest and a failed entry in the report.')
        parser.add_argument('--book-entries', action='store_true')
        parser.add_argument('--frontend', type=Path)
        parser.add_argument('--api-root', type=Path, default=Path.cwd())
        parser.add_argument('--output', type=Path, default=Path('/tmp/arbitrade-book-entries'))
        args = parser.parse_args()
        verify(args.output.resolve(), 'scripts.market_analysis_fixture:app',
               'scripts/book_entry_report_smoke.mjs', 'Controlled eligible and wait row expansion',
               ports=(18462, 15462), frontend=args.frontend.resolve() if args.frontend else None,
               api_root=args.api_root.resolve())
    elif {'--page-motion', '--mobile-layout', '--weekly-caption', '--daily-caption', '--ticker-order', '--daily-runs'}.intersection(sys.argv[1:]):
        parser = argparse.ArgumentParser(description='Verify Market Analysis with a controlled report.')
        mode = parser.add_mutually_exclusive_group(required=True)
        mode.add_argument('--page-motion', action='store_true')
        mode.add_argument('--mobile-layout', action='store_true')
        mode.add_argument('--daily-caption', '--weekly-caption', action='store_true')
        mode.add_argument('--ticker-order', action='store_true')
        mode.add_argument('--daily-runs', action='store_true')
        parser.add_argument('--frontend', type=Path)
        args = parser.parse_args()
        frontend = args.frontend.resolve() if args.frontend else None
        if args.daily_runs:
            os.environ['ARBITRADE_SCHEDULE_SMOKE'] = '1'
            os.environ['PYTHON_DOTENV_DISABLED'] = '1'
            verify(Path('/tmp/arbitrade-daily-runs-smoke'), 'scripts.market_analysis_fixture:app',
                   'scripts/market_analysis_settings_smoke.mjs', 'Saved daily run switch and manual report',
                   ports=(18662, 15662), frontend=frontend)
        elif args.ticker_order:
            verify(Path('/tmp/arbitrade-ticker-order-smoke'), 'scripts.market_analysis_fixture:app',
                   'scripts/market_analysis_settings_smoke.mjs', 'Alphabetical ticker settings',
                   ports=(18613, 15613), frontend=frontend)
        elif args.daily_caption:
            verify(Path('/tmp/arbitrade-weekly-caption-smoke'), 'scripts.market_analysis_fixture:app',
                   'scripts/weekly_caption_smoke.mjs', 'Saved daily chart date on phone and desktop',
                   ports=(18608, 15608), frontend=frontend)
        elif args.mobile_layout:
            verify(Path('/tmp/arbitrade-mobile-analysis-smoke'), 'scripts.market_analysis_fixture:app',
                   'scripts/mobile_analysis_smoke.mjs', 'Pinned mobile report band, scroll and dock',
                   ports=(18576, 15576), frontend=frontend)
        else:
            verify(Path('/tmp/arbitrade-page-motion-smoke'), 'scripts.market_analysis_fixture:app',
                   'scripts/page_motion_smoke.mjs', 'Page slide directions and visible destinations',
                   ports=(18464, 15464), frontend=frontend)
    elif '--preview' in sys.argv[1:]:
        parser = argparse.ArgumentParser(description='Verify the Market Analysis preview and chart navigation.')
        parser.add_argument('--preview', action='store_true')
        parser.add_argument('--frontend', type=Path)
        args = parser.parse_args()
        verify(Path('/tmp/arbitrade-market-summary-preview-smoke'), 'scripts.market_analysis_fixture:app',
               'scripts/market_summary_preview_smoke.mjs', 'Controlled saved-report preview states',
               ports=(18463, 15463), timeout=110, frontend=args.frontend.resolve() if args.frontend else None)
    else:
        output = 'arbitrade-report-voice-smoke' if os.environ.get('ARBITRADE_REPORT_VOICE_SMOKE') else 'arbitrade-market-analysis-smoke'
        verify(Path('/tmp') / output, 'scripts.market_analysis_fixture:app',
               'scripts/market_analysis_smoke.mjs', 'Constructed stock, sector and market bars with controlled Decisions and Responses',
               ports=(18462,15462), timeout=110)
