"""Disposable browser automation reference with SQLite audit and actual restart."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
from shutil import copy2, copytree
import socket
import sqlite3
import subprocess
import tempfile
from scripts.smoke_test import ROOT,stop,wait_ready


def audit(path, *, after_close=False):
    with closing(sqlite3.connect(path)) as c:
        c.row_factory=sqlite3.Row
        account=c.execute("SELECT * FROM paper_accounts WHERE mode='test'").fetchone()
        assert account is not None
        identifier=account['id'];fills=[dict(r) for r in c.execute('''SELECT f.*,a.decision_id,d.proposal FROM paper_fills f
            JOIN automation_attempts a ON a.fill_id=f.id JOIN decisions d ON d.id=a.decision_id
            WHERE a.account_id=? ORDER BY f.id''',(identifier,))]
        shares=c.execute('SELECT COALESCE(SUM(shares),0) FROM paper_positions WHERE account_id=?',(identifier,)).fetchone()[0]
        assert (account['cash'],shares)==(('960',0) if after_close else ('920',4))
        expected_fills=[('buy',4,'20')]+([('close',4,'10')] if after_close else [])
        assert [(f['proposal'],f['quantity'],f['price']) for f in fills]==expected_fills
        assert c.execute('SELECT COUNT(*) FROM paper_orders WHERE account_id=?',(identifier,)).fetchone()[0]==len(expected_fills)
        linked=c.execute('SELECT cash,shares,total FROM paper_pnl_history WHERE fill_id=?',(fills[0]['id'],)).fetchone()
        assert tuple(linked)==('920',4,'0')
        assert c.execute("SELECT cash FROM paper_accounts WHERE id='live'").fetchone()[0]=='948'
        assert c.execute("SELECT shares FROM paper_positions WHERE account_id='live'").fetchone()[0]==4
        captures=c.execute('SELECT snapshot_id,png FROM fixture_captures').fetchall()
        for row in captures:
            saved=c.execute('SELECT i.png FROM decision_images i JOIN decisions d ON d.id=i.decision_id WHERE d.snapshot_id=?',(row[0],)).fetchone()
            assert saved[0]==row[1]
        if after_close:
            assert tuple(c.execute('SELECT cash,shares,total FROM paper_pnl_history WHERE fill_id=?',
                                   (fills[1]['id'],)).fetchone())==('960',0,'-40')
            no_orders=c.execute('''SELECT d.proposal,a.status,a.order_id,a.fill_id,i.comparison FROM automation_attempts a
                JOIN decisions d ON d.id=a.decision_id JOIN decision_images i ON i.decision_id=d.id
                WHERE a.account_id=? AND substr(a.candle_timestamp,15,2) IN ('12','17') ORDER BY a.candle_timestamp''',
                (identifier,)).fetchall()
            assert [tuple(row) for row in no_orders]==[(action,'no_order',None,None,'insufficient') for action in ('hold','wait')]
        return dict(account_id=identifier,cash=account['cash'],shares=shares,fills=fills,captures_match=True)


def verify(output):
    output.mkdir(parents=True,exist_ok=True)
    for port in (18000,15173):
        with socket.socket() as s:s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',port))
    backend=frontend=driver=None;report=dict(result='FAIL',provider_responses='controlled/mocked',market_data='constructed recorded fixture')
    with tempfile.TemporaryDirectory(prefix='arbitrade-automation-') as directory,tempfile.TemporaryFile(mode='w+') as log:
        temp=Path(directory)
        state=temp/'state.sqlite3';market=temp/'market.sqlite3'
        web=temp/'frontend'
        source=ROOT/'frontend'
        copytree(source/'src',web/'src')
        copytree(source/'public',web/'public')
        for name in ('index.html','vite.config.js','package.json'):
            copy2(source/name,web/name)
        (web/'node_modules').symlink_to(source/'node_modules',target_is_directory=True)
        env=dict(os.environ,ARBITRADE_CONFIG_DATABASE=str(state),ARBITRADE_DATABASE=str(market),ARBITRADE_PAPER_ORDER_SIZE='4',
            ARBITRADE_LIVE_FEED='off',ARBITRADE_BACKEND_PORT='18000',ARBITRADE_FRONTEND_PORT='15173',PYTHONPATH=str(ROOT/'backend/.packages'))
        env.pop('OPENAI_API_KEY',None)
        def launch(cmd):return subprocess.Popen(cmd,cwd=ROOT,env=env,stdout=log,stderr=log,start_new_session=True)
        def start_backend():
            return launch(['/usr/bin/python','-m','uvicorn','scripts.automation_fixture:app','--host','127.0.0.1','--port','18000'])
        try:
            backend=start_backend();wait_ready(backend,'http://127.0.0.1:18000/api/health');report['initial_backend_pid']=backend.pid
            frontend=launch(['npm','--prefix',str(web),'run','dev']);wait_ready(frontend,'http://127.0.0.1:15173')
            driver=subprocess.Popen(['node','scripts/automation_smoke.mjs',str(output)],cwd=ROOT,env=env,
                stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=log,text=True,start_new_session=True)
            for line in driver.stdout:
                command=json.loads(line)
                if command['action']=='done':report.update({k:v for k,v in command.items() if k!='action'});break
                if command['action']=='failed':raise AssertionError(command['reason'])
                if command['action']=='audit':report.setdefault('audits',[]).append(audit(state))
                elif command['action']=='restart':
                    stop(backend);backend=start_backend();wait_ready(backend,'http://127.0.0.1:18000/api/health')
                    report['restarted_backend_pid']=backend.pid
                else:raise AssertionError('Unexpected driver command')
                driver.stdin.write('{}\n');driver.stdin.flush()
            driver.wait(timeout=10);assert driver.returncode==0 and 'checks' in report
            report['final_audit']=audit(state,after_close=True)
            with closing(sqlite3.connect(state)) as c:
                c.row_factory=sqlite3.Row
                report['attempts']=[dict(r) for r in c.execute('SELECT * FROM automation_attempts ORDER BY rowid')]
            report['result']='PASS'
        except BaseException as failure:
            report['failure']=str(failure);log.seek(0);(output/'services.log').write_text(log.read());raise
        finally:
            stop(driver);stop(frontend);stop(backend)
            (output/'report.json').write_text(json.dumps(report,indent=2)+'\n')
            print(json.dumps({k:report[k] for k in ('result','checks','failure') if k in report},indent=2))
            print('Stopped automation test services/browser; removed disposable databases.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path,default=Path('/tmp/arbitrade-automation-results'))
    verify(parser.parse_args().output.resolve())
