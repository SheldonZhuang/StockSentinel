@echo off
rem Hypothesis 24 paper trading runner (SIMULATE only). Fired every 5 minutes overnight Beijing time;
rem the script exits at once outside 09:10-16:40 US Eastern, and only one instance can run. Keep ASCII-only.
cd /d D:\sheldonproject\StockSentinel\backend
"C:\Python313\python.exe" -I backtest\lab\moomoo_paper_h24.py run --submit >> backtest\lab\out\h24.log 2>&1
