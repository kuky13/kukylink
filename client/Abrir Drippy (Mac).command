#!/bin/bash
cd "$(dirname "$0")"
if command -v python3 >/dev/null && python3 -c "import tkinter" 2>/dev/null; then exec python3 drippy.py; fi
echo "O Drippy precisa do Python 3 com interface gráfica."
echo "Instale em https://www.python.org/downloads/macos/ e abra este arquivo de novo."
open https://www.python.org/downloads/macos/
read -n1 -p "Pressione uma tecla para fechar."
