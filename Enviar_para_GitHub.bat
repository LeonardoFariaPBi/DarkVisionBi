@echo off
setlocal EnableExtensions
title Enviar pasta para o GitHub

echo ==========================================
echo       ENVIAR PASTA PARA O GITHUB
echo ==========================================
echo.
echo Este arquivo .bat deve ficar dentro da pasta
echo que voce deseja enviar.
echo.

set /p "REPO_URL=Cole o endereco HTTPS do repositorio GitHub: "
if "%REPO_URL%"=="" (
    echo.
    echo ERRO: nenhum endereco foi informado.
    pause
    exit /b 1
)

cd /d "%~dp0"
echo.
echo Pasta selecionada:
echo %CD%
echo.

where git >nul 2>&1
if errorlevel 1 (
    echo ERRO: Git nao encontrado. Instale o Git para Windows.
    pause
    exit /b 1
)

if not exist ".git" (
    echo [1/5] Inicializando Git...
    git init
    if errorlevel 1 goto :erro
) else (
    echo [1/5] Repositorio Git ja existe.
)

echo.
echo [2/5] Adicionando arquivos...
git add .
if errorlevel 1 goto :erro

echo.
echo [3/5] Criando commit, se houver alteracoes...
git diff --cached --quiet
if errorlevel 1 (
    git commit -m "Atualizacao do projeto"
    if errorlevel 1 goto :erro
) else (
    echo Nenhuma alteracao nova para registrar.
)

echo.
echo [4/5] Configurando branch main...
git branch -M main
if errorlevel 1 goto :erro

echo.
echo [5/5] Configurando repositorio remoto...
git remote get-url origin >nul 2>&1
if errorlevel 1 (
    git remote add origin "%REPO_URL%"
) else (
    git remote set-url origin "%REPO_URL%"
)
if errorlevel 1 goto :erro

echo.
echo Enviando arquivos para o GitHub...
git push -u origin main
if errorlevel 1 (
    echo.
    echo O envio nao foi concluido.
    echo Se o repositorio remoto ja tiver commits, pode ser necessario
    echo sincronizar os historicos antes do primeiro envio.
    pause
    exit /b 1
)

echo.
echo ==========================================
echo ENVIO CONCLUIDO COM SUCESSO!
echo ==========================================
pause
exit /b 0

:erro
echo.
echo Ocorreu um erro. Leia a mensagem acima.
pause
exit /b 1
