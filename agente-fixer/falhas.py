#!/usr/bin/env python3
"""Falhas do jurCrawler no FFD (/api/jur-falhas) para o agente-fixer.

  falhas.py ativas [--horas 48] [--max 3]   lista assinaturas abertas vistas nas últimas N horas (JSON)
  falhas.py uma --id N                      detalhe de uma assinatura (JSON, sem print/HTML)
  falhas.py marcar --id N --status S --nota "texto"   status: novo | em_analise | coberto | ignorado

Login por sessão com FFD_PASSWORD (lido de FFD_ENV, padrão masterFucker/.env). Não imprime segredo.
"""
import argparse, http.cookiejar, json, os, sys, time, urllib.request

FFD = os.environ.get("FFD_URL", "https://ffd.belzinhos.com.br")
ENVF = os.environ.get("FFD_ENV", "/home/brpl/code/masterFucker/.env")
# Classe que o crawler não conserta: o tribunal está fora ou nos bloqueia. O agente só confere e anota.
SO_ANOTAR = {"portal_fora", "bloqueio_ip", "fornecedor_remoto"}


def senha():
    if os.environ.get("FFD_PASSWORD"):
        return os.environ["FFD_PASSWORD"]
    for l in open(ENVF):
        if l.startswith("FFD_PASSWORD="):
            return l.split("=", 1)[1].strip().strip('"').strip("'")
    sys.exit("FFD_PASSWORD ausente")


jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def req(metodo, rota, corpo=None):
    r = urllib.request.Request(FFD + rota, method=metodo,
                               data=json.dumps(corpo).encode() if corpo is not None else None,
                               headers={"Content-Type": "application/json", "Origin": FFD,
                                        "User-Agent": "jur-agente-fixer/1.0"})  # o UA padrão do urllib leva 403
    return json.load(op.open(r, timeout=60))


def login():
    req("POST", "/api/auth/login", {"password": senha()})


def ativas(horas, maximo):
    d = req("GET", "/api/jur-falhas")
    corte = time.time() - horas * 3600
    out = []
    for a in d.get("assinaturas", []):
        if a.get("status") not in ("novo", "em_analise"):
            continue
        ult = float(a.get("ultima_em") or 0)
        ult = ult / 1000 if ult > 1e11 else ult
        if ult < corte:
            continue
        a["acao"] = "anotar" if a.get("classe") in SO_ANOTAR else "consertar"
        out.append(a)
    # consertar antes de anotar; depois a mais frequente
    out.sort(key=lambda a: (a["acao"] != "consertar", -int(a.get("ocorrencias") or 0)))
    return out[:maximo] if maximo else out


def main():
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    a = sp.add_parser("ativas"); a.add_argument("--horas", type=int, default=48); a.add_argument("--max", type=int, default=3)
    u = sp.add_parser("uma"); u.add_argument("--id", required=True)
    m = sp.add_parser("marcar"); m.add_argument("--id", required=True); m.add_argument("--status", required=True); m.add_argument("--nota", default=None)
    x = ap.parse_args()
    login()
    if x.cmd == "ativas":
        r = ativas(x.horas, x.max)
    elif x.cmd == "uma":
        r = req("GET", f"/api/jur-falhas/{x.id}")
        for k in ("html", "print", "screenshot", "tela"):
            r.pop(k, None)
    else:
        corpo = {"status": x.status}
        if x.nota is not None:
            corpo["nota"] = x.nota[:2000]
        r = req("PATCH", f"/api/jur-falhas/{x.id}", corpo)
    json.dump(r, sys.stdout, ensure_ascii=False, indent=1)
    print()


if __name__ == "__main__":
    main()
