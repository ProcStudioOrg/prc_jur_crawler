# TJPA — a busca cancelada no backend deles voltava a chegar como bug nosso

Agente fixer, rodada de 16/12/2026. Falha **298** do FFD, `acao: consertar`, 6 ocorrências
(15/12 07:03Z e 16/12 07:03Z, duas sentinelas seguidas), versão 1.7.4, revisão `06b6243`.

## A falha da sentinela

Os casos de busca e o de consulta por número caíram na mesma janela, nos dois dias:

```
POST /bff/api/decisoes/buscar                     query=dano moral, pub 01–31/05/2026
POST /bff/api/decisoes/buscar-por-numero-processo numero=0800462-53.2022.8.14.0044

HTTP 400 for https://jurisprudencia.tjpa.jus.br/bff/api/decisoes/buscar:
{"message":"Falha ao buscar decisões. Erro: Falha ao buscar decisões:
  Request execution cancelled","data":null}
```

Classe no painel: **`desconhecido`** — a única que a sentinela **não** retenta. É a falha 260
de 03/12 de novo: a moldura do erro é a mesma (`Falha ao buscar decisões. Erro: …`), mas a
mensagem interna é outra, e a lista `FALHA_INTERNA` da 1.5.7 só conhecia a de então (`Index
${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found`). Mensagem nova, nenhuma
regra casando, queda do tribunal entrando com cara de crawler quebrado.

## Como reproduzi, e o que a medição separou

Reproduzido antes de editar qualquer linha (HARD-GATE da `jur-fixer`):

| medição (16/12/2026) | resultado |
|---|---|
| `./bin/jur tjpa -q "dano moral" -dpi 01/05/2026 -dpf 31/05/2026 -m 1 --json` | o mesmo HTTP 400 da sentinela |
| `./bin/jur tjpa -q "dano moral" -m 1 --json` (sem filtro de data) | idem — **não é o filtro** |
| `./bin/jur tjpa -n "0800462-53.2022.8.14.0044" --json` | idem, na outra rota |
| `curl -X POST …/buscar -d '{"query":"dano moral"}'` | HTTP 400, mesma mensagem, **0,43 s** |
| `curl … -d '{}'` (payload vazio) | HTTP 400, mesma mensagem |
| `curl …` com o payload **exato** que a tela manda (`origem`/`tipo` minúsculos, `size:25`) | HTTP 400, mesma mensagem |
| `curl … -d '{"query":"a","sortBy":"zzz"}'` e com data inválida | HTTP 400, mesma mensagem |
| a **própria tela** do portal, em Chromium: "dano moral" + Pesquisar | `POST /buscar` → 400 com esta mensagem; a página fica **vazia, sem avisar o usuário** |
| `GET /bff/api/decisoes/filtros` na mesma hora | HTTP 200, 97.408 bytes |
| layout da tela × prints de `human-codegen/TJPA/` | idêntico (cabeçalho, Pesquisa Livre, operadores, Origem, botões) |

Nenhum payload chega a uma busca que funcione — inclusive o da própria tela. **Não é o site
que mudou**, **não é bloqueio** (sem 403, captcha ou login) e **não é o nosso filtro**.

## A causa: é o backend deles

`Request execution cancelled` é a exceção de **cancelamento** do cliente de busca do backend:
a consulta é abortada do lado do tribunal antes de responder. Os 0,42 s descartam prazo nosso
(o nosso é 60 s) e descartam lentidão: o 400 volta imediato e determinístico. `/filtros`
responde 200 porque não toca no índice — o serviço está no ar e só a busca perdeu o acervo,
exatamente o quadro de 03/12 com outra causa raiz dentro da mesma caixa.

### O que foi conferido e descartado

- **Casing de `origem`/`tipo`:** a tela manda esses valores em minúsculas
  (`"tribunal de justiça do estado do pará"`, `"acórdão"`) e nós mandamos em caixa alta
  (`TJPANavigator.ORIGENS`/`TIPOS`). Levantei a hipótese de um segundo defeito latente e a
  descartei: o catálogo `/filtros` mistura caixas por campo de propósito — `classes` vem sem
  acento e em minúsculas (`"acao anulatoria ato juridico"`), `orgaosJulgadoresColegiados` vem
  em caixa alta e com acento (`"1ª Câmara Cível Isolada"`) —, e os julgados gravados em
  `resultados/results-tjpa.json`, de quando funcionava, trazem `origem: "Tribunal de Justiça do
  Estado do Pará"` e `tipo: "Acórdão"`. A caixa alta buscou normalmente de 04/12 a 14/12. Não
  há defeito medido aqui, e trocar o que não mudou é a primeira linha da tabela
  anti-racionalização da `jur-fixer`.
- **Prints:** não refeitos, pela mesma razão de 03/12 — a tela está idêntica ao mapeamento, e
  fotografar a tela quebrada destruiria a referência de "como era quando funcionava".

## O conserto: chamar a coisa pelo nome, sem abrir a porteira

`FALHA_INTERNA` passa a reconhecer a família de **cancelamento e indisponibilidade** do motor
de busca (`Request execution cancelled`, `TaskCancelledException`, `CancellationException`,
`Task was cancelled`, `listener timeout after waiting for`, `connect timed out`,
`Connection refused`), ao lado do índice ausente que já estava lá. Com isso o erro passa pelo
caminho que já existia desde a 1.5.7: 3 tentativas com backoff (3 s/6 s) e, persistindo,
`TJPA fora do ar: …` → `portal_fora` no Kaizen, que a sentinela retenta e o disjuntor conta.

**Por que não bastou aceitar qualquer 400 da moldura:** o 400 de contrato desta API existe e
tem outra cara. Medido no mesmo dia, `{"numeroprocesso":""}` responde
`… Erro: Falha ao buscar decisões: O número de processo deve seguir o padrão CNJ` — validação
deles sobre pedido nosso, que **tem** de continuar subindo crua como bug nosso. O
discriminador medido: **validação fala português e nomeia o campo; infraestrutura vaza a
exceção do backend em inglês.** Por isso a mudança é uma lista de exceções conhecidas, não uma
regra sobre a moldura. (JSON malformado nem chega lá: o Spring devolve o envelope padrão
`{"timestamp":…,"status":400,"error":"Bad Request","path":…}`.)

Nada mais mudou: payload, filtros, paginação, parser, limite técnico de 10.000 e download do
inteiro teor seguem intocados.

## Evidência

Com o código novo, contra o portal de verdade, os dois casos da sentinela:

```
./bin/jur tjpa -q "dano moral" -dpi 01/05/2026 -dpf 31/05/2026 -m 1 --json
→ {"success":false,"error":"TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 em
   3 tentativas (erro do servidor do tribunal; a tela do portal falha igual): Falha ao buscar
   decisões. Erro: Falha ao buscar decisões: Request execution cancelled"}

./bin/jur tjpa -n "0800462-53.2022.8.14.0044" --json
→ {"success":false,"error":"TJPA fora do ar: /bff/api/decisoes/buscar-por-numero-processo
   respondeu HTTP 400 em 3 tentativas (…): … Request execution cancelled"}
```

`classificar()` → `portal_fora` (antes: `desconhecido`).

3 testes novos em `tests/portal-fora.test.js` (50 ok): o cancelamento virando `TJPA fora do ar`
com 3 tentativas e classificando `portal_fora`, mais a prova de que o erro cru caía em
`desconhecido`; a consulta por número cancelada subindo como erro em vez de "não encontrado";
e a validação real do padrão CNJ seguindo contrato — sem retentativa e sem "fora do ar".
`npm run test:tjpa` não foi rodado: `CLAUDE.md` o proíbe nesta rodada (bate no tribunal).

## Limite declarado

Nada no crawler faz a busca do TJPA voltar. O que este conserto garante é que, enquanto durar,
a queda chegue **nomeada, retentada e classificada** — e que a consulta por número não afirme
ausência de julgado que não mediu. Quando o portal voltar, vale rodar `npm run test:tjpa` para
confirmar que a tela e o contrato continuam os do mapeamento; se não estiverem, o conserto será
outro (seletor/payload), não este.
