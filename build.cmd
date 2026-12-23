@echo off
cd /d %~dp0
call npm --prefix frontend run build || (echo FRONTEND BUILD FAILED & exit /b 1)
go build -trimpath -ldflags "-s -w -H windowsgui" -o bin\omnibench.exe . || (echo GO BUILD FAILED & exit /b 1)
echo OK: bin\omnibench.exe
