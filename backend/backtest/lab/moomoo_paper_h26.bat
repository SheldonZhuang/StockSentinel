@echo off
rem Hypothesis 26 paper trading (SIMULATE only). Exits at once outside US trading hours or when done for the day. ASCII only.
cd /d D:\sheldonproject\StockSentinel\backend
"C:\Python313\python.exe" -I backtest\lab\moomoo_paper_h26.py run --submit >> backtest\lab\out\h26.log 2>&1
