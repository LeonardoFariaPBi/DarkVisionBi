@echo off
setlocal EnableDelayedExpansion

REM ============================================================
REM  DataVision BI - bootstrap completo (computador novo)
REM
REM  1. Verifica/instala o Node.js (>= 18) via winget
REM  2. Instala as dependencias do projeto (npm ci / npm install)
REM  3. Confere os bundles do DuckDB (public\duckdb)
REM  4. Inicia o servidor de desenvolvimento (http://localhost:1000)
REM
REM  Requisito: internet na primeira execucao.
REM  Use: clique duplo, ou rode a partir de qualquer pasta:
REM       "%~dp0iniciar.bat"
REM ============================================================

cd /d "%~dp0"

echo ============================================
echo  DataVision BI - instalacao e inicializacao
echo ============================================
echo.

REM ---------- 1) Node.js ----------
set "NODE_OK=0"
set "NODE_VER=?"

where node >nul 2>nul
if not errorlevel 1 (
    for /f "tokens=*" %%i in ('node -v') do set "NODE_VER=%%i"
    echo [1/4] Node.js encontrado: !NODE_VER!
    set "NODE_OK=1"
) else (
    echo [1/4] Node.js nao encontrado.
    where winget >nul 2>nul
    if not errorlevel 1 (
        echo        Instalando Node.js LTS via winget...
        winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
        REM winget nao atualiza o PATH da sessao atual; le do registro
        for /f "tokens=2,*" %%a in ('reg query "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment" /v Path 2^>nul') do set "SYS_PATH=%%b"
        for /f "tokens=2,*" %%a in ('reg query "HKCU\Environment" /v Path 2^>nul') do set "USR_PATH=%%b"
        set "PATH=!PATH!;!SYS_PATH!;!USR_PATH!"
        where node >nul 2>nul
        if not errorlevel 1 (
            for /f "tokens=*" %%i in ('node -v') do set "NODE_VER=%%i"
            echo        Node.js instalado: !NODE_VER!
            set "NODE_OK=1"
        )
    )
)

if "!NODE_OK!"=="0" (
    echo.
    echo [ERRO] Node.js indisponivel.
    echo        Baixe e instale manualmente: https://nodejs.org
    echo        Recomendado: versao LTS ^(20 ou superior^).
    echo        Depois rode este arquivo novamente.
    pause
    exit /b 1
)

node -e "process.exit(parseInt(process.versions.node) >= 18 ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
    echo.
    echo [ERRO] Node.js muito antigo. O projeto precisa de 18 ou superior.
    echo        Versao atual: !NODE_VER!
    echo        Atualize em: https://nodejs.org
    pause
    exit /b 1
)

REM ---------- 2) Dependencias ----------
echo.
echo [2/4] Dependencias...
if exist node_modules\ (
    echo        node_modules ja existe; pulando instalacao.
    echo        Para reinstalar do zero, apague a pasta node_modules.
) else (
    echo        Instalando dependencias ^(pode demorar na primeira vez^)...
    if exist package-lock.json (
        call npm ci
        if errorlevel 1 (
            echo        npm ci falhou; tentando npm install...
            call npm install
        )
    ) else (
        call npm install
    )
    if errorlevel 1 (
        echo.
        echo [ERRO] Falha na instalacao das dependencias.
        echo        Verifique a conexao com a internet e rode novamente.
        pause
        exit /b 1
    )
)

REM ---------- 3) Bundles do DuckDB ----------
echo.
echo [3/4] Verificando bundles do DuckDB...
set "DUCKDB_OK=0"
if exist "public\duckdb\duckdb-eh.wasm" if exist "public\duckdb\duckdb-browser-eh.worker.js" set "DUCKDB_OK=1"
if "!DUCKDB_OK!"=="1" (
    echo        OK: public\duckdb presente.
) else (
    echo        [AVISO] public\duckdb ausente ou incompleto.
    echo        O motor DuckDB nao vai iniciar.
    echo        Copie a pasta public\duckdb do projeto original para esta pasta.
)

REM ---------- 4) Servidor ----------
echo.
echo [4/4] Iniciando servidor...
netstat -ano | findstr ":1000" | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
    echo        [AVISO] A porta 1000 ja esta em uso. O Vite deve escolher
    echo        outra porta automaticamente ^(veja a URL impressa abaixo^).
)
echo.
echo        URL:  http://localhost:1000
echo        Para parar: Ctrl+C
echo.
echo ============================================
echo.

call npm run dev

echo.
echo Servidor encerrado.
pause
endlocal
exit /b 0