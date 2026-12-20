#!/usr/bin/env python3
"""Gera TERCEIROS.md: cada biblioteca Rust que entra nos apps, com versão e licença (lidas do cargo metadata).
Rode de novo ao mudar dependências: python3 apps/licencas.py"""
import json, subprocess, pathlib
here = pathlib.Path(__file__).parent
parts = [("Kukylink (núcleo, app Windows/Linux, ponte Android)", "."), ("Agente nativo kukylink-rust", "../agent-rs"),
         ("EasyDex (Android e Windows)", "easydex/rust"), ("Controle da tela (open-skydive)", "controle")]
out = ["# Bibliotecas de terceiros", "", "Gerado por `apps/licencas.py` a partir do `cargo metadata`. Créditos e avisos: [CREDITOS.md](CREDITOS.md).", ""]
for title, rel in parts:
    m = json.loads(subprocess.run(["cargo", "metadata", "--format-version", "1"], cwd=here / rel, capture_output=True, check=True, text=True).stdout)
    own = set(m["workspace_members"])
    rows = sorted({(p["name"], p["version"], p.get("license") or "ver arquivo de licença", p.get("repository") or "") for p in m["packages"] if p["id"] not in own})
    out += [f"## {title}", "", "| Biblioteca | Versão | Licença | Código |", "|---|---|---|---|"]
    out += [f"| {n} | {v} | {l} | {r} |" for n, v, l, r in rows] + [""]
(here / "TERCEIROS.md").write_text("\n".join(out))
print("TERCEIROS.md:", sum(1 for l in out if l.startswith("| ") and not l.startswith("| Biblioteca")), "linhas")
