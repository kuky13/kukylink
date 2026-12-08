@echo off
chcp 65001 >nul
cd /d "%~dp0"
where pyw >nul 2>nul && (start "" pyw -3 drippy.py & exit /b 0)
if exist "%LOCALAPPDATA%\Programs\Python\Launcher\pyw.exe" (start "" "%LOCALAPPDATA%\Programs\Python\Launcher\pyw.exe" -3 drippy.py & exit /b 0)
where pythonw >nul 2>nul && (start "" pythonw drippy.py & exit /b 0)
echo O Drippy precisa do Python 3. Instalando agora (uma vez so)...
where winget >nul 2>nul || goto manual
winget install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements
if exist "%LOCALAPPDATA%\Programs\Python\Launcher\pyw.exe" (start "" "%LOCALAPPDATA%\Programs\Python\Launcher\pyw.exe" -3 drippy.py & exit /b 0)
if exist "%LOCALAPPDATA%\Programs\Python\Python312\pythonw.exe" (start "" "%LOCALAPPDATA%\Programs\Python\Python312\pythonw.exe" drippy.py & exit /b 0)
:manual
echo.
echo Instale o Python 3 em https://www.python.org/downloads/ (marque "Add Python to PATH")
echo e depois abra este INICIAR.bat de novo.
start https://www.python.org/downloads/
pause
