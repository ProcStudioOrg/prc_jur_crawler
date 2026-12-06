# 2026-12-06 — TJRO: o WAF mudou o gate (UA → cabeçalho inteiro) e levou o desafio do F5 para a API

## A falha da sentinela

Assinatura FFD **277** — `tjro|desconhecido|desconhecido|resposta nao-json em /search/varios_parametros/: <!doctype html>`.
3 ocorrências, 0 regressões, todas na sentinela de 05/12/2026 ~09:08 Z, versão 1.5.9.
O corpo que chegou no relato:

```
<!DOCTYPE html>\r\n<html><head>\r\n<meta http-equiv="Pragma" content="no-cache"/>\r\n
<meta http-equiv="Expires" content="-1"/>\r\n<meta http-equiv="CacheControl" content="no-cache"/>\r\n...
```

Não é a página do STIC (a única que o Navigator conhecia): é a assinatura do **desafio JS do
F5/BIG-IP (TSPD)** — e o mapeamento de 09/08/2026 registrava o TSPD como barreira **só da
tela**, com o backend livre dele (ressalva 2 do `CLAUDE-TJRO.md`).

## Como reproduzi

A busca do caso volta a funcionar hoje, do IP desta máquina (debian2):

```
$ node tests/sentinela.js tjro
ok    tjro         periodoJulgamento     2s
ok    tjro         juizados            160s
ok    tjro         numero                2s
3 rodados · 3 ok · 0 falhas
```

Ou seja: o site **não mudou de contrato** — nenhum campo, nenhum filtro, nenhuma rota. Então
fui medir o que separa a resposta JSON da página HTML. Do mesmo IP, no mesmo minuto, seis
pedidos alternados espaçados de 3 s, `curl`, payload idêntico ao do crawler:

| Cabeçalho enviado | Resposta |
|---|---|
| UA de Chrome + `Accept`/`Origin`/`Referer` (o que o crawler mandava) | HTTP 200 `text/html` — "STIC - Página Bloqueada", **3/3** |
| o mesmo + `Accept-Language` + `Sec-Fetch-*` + `sec-ch-ua*` | HTTP 200 `application/json`, **3/3** |

Determinístico nas duas direções. O portal (`juris.tjro.jus.br`) também devolveu "Página
Bloqueada" para o pedido mínimo, com cookie `TS6f70f3a3027=` — o TSPD do F5.

## A causa: **o site nos bloqueou, e o gate do bloqueio mudou**

Duas coisas, uma de causa e uma de leitura:

1. **O STIC deixou de olhar só o `User-Agent` e passou a pontuar o CONJUNTO de cabeçalhos.**
   A ressalva 1 ("resolve com UA de Chrome real") era verdadeira em 09/08/2026 e virou
   insuficiente: o pedido do crawler, que manda UA de Chrome, é barrado 3/3; o mesmo pedido
   com os cabeçalhos que a própria SPA do portal envia passa 3/3.
2. **O desafio do F5 apareceu na frente da API**, que o mapeamento media como livre dele.
   Bloqueio por IP/egresso não tem conserto no crawler — tem nome, cooldown e, se persistir,
   egresso diferente. O que tinha conserto era o crawler **não saber dizer isso**: ele
   relatava `Resposta não-JSON em /search/varios_parametros/: <!DOCTYPE html>`, que o Kaizen
   classifica como `desconhecido` — a classe que não é retentada e que, no painel, pede
   conserto de crawler quando o que faltava era esperar.

Não é queda do portal (`portal_fora`): o servidor respondeu em milissegundos, com HTTP 200.
Não é mudança de contrato: o mesmo payload responde JSON quando o cabeçalho passa pelo gate.

## O que mudou no código

- `src/TJRONavigator.js`
  - `CABECALHOS_SPA` (novo): o cabeçalho que a SPA do portal manda —
    `Accept-Language`, `Sec-Fetch-Dest/Mode/Site`, `sec-ch-ua`, `sec-ch-ua-mobile`,
    `sec-ch-ua-platform`, além do que já ia. É o pedido oficial do portal reproduzido, não
    contorno de desafio: não resolvemos JS, não forjamos cookie, não trocamos impressão
    digital. ⚠️ **Sem `Accept-Encoding`** — o Node não descomprime sozinho e a resposta
    viraria lixo binário no lugar do JSON (anotado no código para não "limparem" depois).
  - `_bloqueioNoCorpo(txt, status)` (novo) substitui o teste por assinatura de página. A
    regra é a inversão do contrato: **esta API só responde JSON**, logo corpo HTML com HTTP
    200 é, por definição, outra coisa respondendo no lugar dela. Nomeia os dois interstícios
    conhecidos (STIC e F5/TSPD) e ainda cobre um terceiro que apareça. HTML com **status de
    erro** não entra aqui: 502/503 com página de erro é o servidor dele falhando, e segue
    pelo caminho do `HTTP <status>`.
  - As mensagens de bloqueio passam a carregar a frase **"bloqueio por IP"**.
- `servidor/kaizen/classificar.js`: `BLOQUEIO_IP` passa a reconhecer essa frase. Existe WAF
  que bloqueia com HTTP **200** e corpo HTML (o STIC aqui, o F5 Shape do TCE-PA) ou com HTTP
  malformado — nesses não há 403 nenhum na mensagem para o padrão antigo pegar, e o bloqueio
  do nosso egresso caía em `desconhecido`. É a mesma convenção que `portal_fora` já usa com
  "fora do ar": o Navigator escreve a frase de propósito.
- `tests/tjro-bloqueio.test.js` (novo, sem rede): trava o corpo real do STIC, o corpo do
  desafio do F5 como chegou na falha 277, o HTML desconhecido com 200, o HTML com 502/503
  (que **não** é bloqueio), o JSON legítimo e o conjunto de cabeçalhos — inclusive a ausência
  de `Accept-Encoding`.
- `CLAUDE-TJRO.md`: ressalvas 1 e 2 reescritas com a medição de hoje e a tabela acima.

**O que deliberadamente não fiz:** retentar o bloqueio. O rate limit por IP do TJRO dura
dezenas de minutos e piora com insistência (ressalva 3); `BloqueioTJROError` continua subindo
na primeira vez. E não mudei o esperado do caso da sentinela para ele "passar": o caso é o
mesmo, com o mesmo mínimo.

## Evidência de que voltou

```
$ ./bin/jur tjro -q "usucapião" -m 1 --json
{"success":true,"count":19,"totalResults":12656,…}

$ ./bin/jur tjro -n "7009829-15.2024.8.22.0014" --json
{"success":true,"valido":true,"doTribunal":true,"encontrado":true,…}
```

E a leitura da falha, que é o entregável do conserto: o mesmo corpo HTML que gerou a falha 277
agora produz mensagem nomeada e classe `bloqueio_ip` (teste `tests/tjro-bloqueio.test.js`), em
vez de `desconhecido`.

## Prints

Nada visual mudou: o TJRO é acesso HTTP direto (sem navegador) e o portal mapeado em
`human-codegen/TJRO/` continua com a mesma tela, os mesmos combos e o mesmo payload de busca.
A mudança foi no gate do WAF, que não tem tela. `INDEX.md` do TJRO sem pendência nova.
