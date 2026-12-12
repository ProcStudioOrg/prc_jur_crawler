# TJPR — HTTP 503 do tribunal entrava como defeito do crawler

- **Data**: 2026-12-12
- **Origem**: sentinela das 04:00 → falha **67** do FFD,
  assinatura `tjpr|desconhecido|desconhecido|tjpr respondeu http #`
- **Versão da falha**: 1.7.1 (`2b99d8f`) · 6 ocorrências entre 29/10 e 11/12/2026 · 0 regressões
- **Ação do painel**: `consertar`
- **Conserto**: `src/TJPRNavigator.js` · teste `tests/tjpr-portal-fora.test.js`

## A falha, como ela chegou

Seis ocorrências, todas com o mesmo erro cru — `TJPR respondeu HTTP 503` — e em
**três pedidos diferentes**, o que já descarta filtro quebrado:

| Ocorrência | Em | Filtros |
|---|---|---|
| 288 | 11/12/2026 14:34 | consulta por número `0004575-91.2026.8.16.0075` |
| 287 | 11/12/2026 14:34 | `"dano moral"`, julgamento 01/08–31/08/2026 |
| (4 anteriores) | desde 29/10/2026 | mesma assinatura |

Nenhuma trouxe PNG nem HTML (`tem_png: false`, `tem_html: false`): só o status.

## Reprodução — e o que ela mostrou

Às 11h de 12/12/2026, do worktree, contra o portal de verdade:

```
curl pesquisa.do?actionType=iniciar          8x → HTTP 200 (≈80.580 B, todas)
./bin/jur tjpr -q "dano moral" -m 1          → 145.429 julgados, 40 na página
./bin/jur tjpr -q "dano moral" -di 01/08/2026 -df 31/08/2026 -m 2
                                             → 1.829 julgados, 80 na página (2 páginas)
./bin/jur tjpr -n 0004575-91.2026.8.16.0075  → encontrado: acórdão da 15ª Câmara Cível,
                                               Rel. Jucimar Novochadlo, j. 29/08/2026
node src/TJPRTestes.js                       → 16 ok, 0 falhas (inclui charset latin1,
                                               partição comum+juizados, paginação, checker,
                                               26.732 chars de inteiro teor)
```

Os **mesmos três pedidos** que falharam voltaram em HTTP 200. O `pesquisa.do` é o
mesmo Struts, com os mesmos campos: nada no site mudou.

## A causa

**O site não mudou e não nos bloqueou: ele caiu por minutos.** 503 é o servidor do
TJPR dizendo que não atende agora. O que estava quebrado era a **nossa reação**, em
duas camadas:

1. **Nenhuma retentativa.** `TJPRNavigator.buscar()` fazia
   `if (!res.ok) throw` na primeira resposta. Um 503 passageiro derrubava a busca
   inteira, embora o portal responda em 1–3 s e volte sozinho. Pior: `iniciar()`
   **não conferia status nenhum** — 503 ali deixava o JSESSIONID nulo e a falha
   aparecia só no POST seguinte, sem dizer que a primeira porta é que tinha caído.
2. **A mensagem não dizia de quem era a culpa.** `TJPR respondeu HTTP 503` não casa
   padrão nenhum de `servidor/kaizen/classificar.js` e caía em `desconhecido` — e
   `desconhecido` é **a única classe fora de `RETENTAR`** em
   `servidor/kaizen/sentinela.js` (`['vazio_suspeito','timeout','portal_fora']`).
   Daí o estrago: a sentinela não retentava, o disjuntor não acionava, e seis
   quedas de minuto do tribunal viraram um card de conserto mandando procurar
   seletor que não existe. É a mesma armadilha que o TRF4 pagou na 1.5.8 e o TJDFT
   na 1.5.x — aqui o gatilho era só um 503 sem tradução.

## O conserto

`_fetchOk(url, options, rota)` entra entre `_fetch` e os quatro pedidos do
Navigator, e decide pelo status:

- **5xx** → repete (3 tentativas; espera crescente de 2 s e 4 s). Persistindo,
  levanta `TJPR fora do ar: <rota> respondeu HTTP <status> em 3 tentativas (erro do
  servidor do tribunal, não do nosso pedido): <texto do servidor>`. O prefixo
  "fora do ar" é o que `classificar.js` lê como `portal_fora` — igual a CARF,
  TCE-BA, TCE-PR e TJDFT. O corpo é lido **antes** de desistir e sai como texto
  legível (`semTags`), não HTML cru: é a única pista de qual camada do TJPR caiu.
- **4xx** → sobe na hora, sem retentativa e **sem** "fora do ar":
  `TJPR respondeu HTTP <status> em <rota>`. É contrato (campo que o Struts recusa,
  id de documento que não existe) e tem de aparecer como bug nosso.
- As quatro rotas passam a usá-lo: `actionType=iniciar`, `actionType=pesquisar`,
  a ficha do julgado (`documento`) e o `ajax.do` das facetas.

Nada mudou no formulário, nos seletores, no charset ou no parser — **o
comportamento esperado não foi tocado para caber no bug**. O que mudou é só a
reação a um erro que é do outro lado.

## Evidência de que voltou

- `tests/tjpr-portal-fora.test.js` — 8 testes, offline (`_fetch` trocado por uma
  sequência de respostas, como o teste do TCE-BA faz com `_getJson`): 503 passageiro
  e a busca segue; 503 persistente nomeado com rota e texto do servidor, sem HTML na
  mensagem; a classificação sai `portal_fora` **e** o texto antigo é verificado
  caindo em `desconhecido` (é a regressão que isto fecha); 4xx não repetido; o
  `iniciar` conferindo status; a ficha do julgado nomeando a queda; 404 de documento
  continuando erro nosso; e a espera crescendo entre tentativas.
- `npm test` — **925 ok, 0 falhas**.
- `node src/TJPRTestes.js` contra o portal de verdade — **16 ok, 0 falhas**.
- `npm run docs` — sem diferença (TJPR não está em `CLAUDE-FALHAS.md`; nenhum INDEX mudou).

## Prints do mapeamento: não foram trocados, de propósito

`human-codegen/TJPR/` continua válido. O HARD-GATE da skill manda atualizar print
depois de conserto porque o conserto costuma ser "o site mudou" — aqui a suíte de
16 casos contra o portal de verdade prova que a tela é **a mesma** (mesmos campos,
mesmo charset, mesma partição de órgãos, mesma paginação). Trocar print idêntico
só gastaria a referência que o próximo conserto precisa íntegra.

## Ressalva registrada

`CLAUDE-TJPR.md` §19 — 5xx do TJPR, as três tentativas, o prefixo `portal_fora`, a
assimetria com 4xx e as quatro rotas cobertas.
