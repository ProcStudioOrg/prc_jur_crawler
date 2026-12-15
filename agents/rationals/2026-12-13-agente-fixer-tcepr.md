# TCE-PR — resposta que não é a listagem saía como "nenhum julgado"

- **Data**: 2026-12-13
- **Origem**: sentinela das 04:00 → falha **289** do FFD, assinatura `tcepr|vazio_suspeito|desconhecido|`
- **Versão da falha**: 1.7.2 (`43700ae`) · 2 ocorrências em 12/12/2026 · 0 regressões
- **Ação do painel**: `consertar`
- **Conserto**: `src/TCEPRNavigator.js` · testes em `tests/portal-fora.test.js`

## A falha, como ela chegou

As **duas** ocorrências são os **dois** casos do TCE-PR na sentinela, com dois minutos
de diferença — e cada uma já é a segunda tentativa, porque `vazio_suspeito` está em
`RETENTAR` (`servidor/kaizen/sentinela.js`):

| Ocorrência | Em | Caso | Esperado |
|---|---|---|---|
| 289 | 12/12/2026 09:03 | `dano moral`, sessão 01/07–31/07/2026 | ≥ 1 julgado |
| 290 | 12/12/2026 09:05 | consulta por número `784072/2025` | encontrado |

Sem erro (`erro: null`), sem PNG e sem HTML: o crawler disse `success: true` com zero
julgado. Os dois casos foram escolhidos porque **já devolveram julgado** — é a premissa
da sentinela, e é o que torna o zero suspeito.

## Reprodução — e o que ela mostrou

Em 13/12/2026, contra o portal de verdade, os dois casos **voltaram**:

```
./bin/jur tcepr -q "dano moral" -di 01/07/2026 -df 31/07/2026 -m 1 --json
  → {"success":true,"count":20,"totalResults":25,"semInteiroTeor":0}
./bin/jur tcepr -n "784072/2025" --json
  → encontrado: true · total: 1 · acórdão 2034/2026, Tribunal Pleno,
    Rel. FABIO DE SOUZA CAMARGO, j. 03/08/2026
./bin/jur tcepr -q "licitação" -m 1 --json      → 18.156 julgados
```

Nada mudou no ViaJuris: mesmos campos, mesmo POST, mesmos cards. **A falha não é
reproduzível hoje** — e é isso que define o conserto possível.

Em compensação, dava para medir **o que separa uma resposta real de uma casca**, que é
a pergunta que o crawler não sabia responder. Quatro pedidos, todos HTTP 200:

| pedido | bytes | `total de X Registros` | `var totalRegistros` | `0 registros encontrados` | cards |
|---|---|---|---|---|---|
| `licitação` | 433.818 | sim (18.156) | sim (18156) | não | 10 |
| termo inexistente (`zzqqxyw9`) | 610 | não | sim (0) | sim | 0 |
| número inexistente (`9999991`) | 610 | não | sim (0) | sim | 0 |
| página 99999 de `licitação` | 618 | não | sim (18156) | sim | 0 |

**`var totalRegistros` está nas quatro**, inclusive nas de zero. É o marcador que prova
que o que voltou é a listagem.

## A causa

Duas histórias explicam um `vazio_suspeito` aqui, e o código tratava as duas igual:

1. o portal respondeu a listagem e ela estava mesmo vazia naquele minuto;
2. o portal respondeu **outra coisa** com HTTP 200 — corpo vazio de app pool
   reciclando (é IIS 10, e o 5xx dele já está documentado desde 28/11/2026), a **tela
   de login do SSO** (que este portal serve com 200: `/swagger` devolve 8,3 KB de
   login, está medido no `TCEPRNavigator`) ou resposta truncada.

No caso 2 o caminho era mudo: `TCEPRNavigator.total()` devolve `null` quando nenhum dos
marcadores aparece, `TCEPRCrawler.search()` faz `unicos.totalResults = total ?? unicos.length`
e `TCEPRChecker` faz `encontrado: Boolean(total)` com `total ?? 0`. Ou seja: **"não sei"
virava "não existe"**, com `success: true`. No painel isso sai como `vazio_suspeito` —
que manda procurar filtro quebrado — em vez de `portal_fora`, que é o que ele é. É
exatamente a armadilha que o TJAL pagou na 1.5.5 (tela de consulta devolvida no lugar do
resultado, virando "filtro quebrado"), e aqui ela ainda é pior num verificador: dizer
"processo não encontrado" de um acórdão que existe é o erro mais caro do repo.

Que os **dois** casos tenham falhado em 2 minutos, cada um já com retentativa (4 pedidos
ao todo), e que **ambos** voltem no dia seguinte, aponta para o lado do servidor, não
para filtro: filtro quebrado não conserta sozinho de um dia para o outro.

## O conserto

Na **busca** (e só nela), 200 sem `var totalRegistros` deixa de ser zero:

- `_com5xx` virou `_comRetentativa(rota, fn, motivoCasca)`: além de 5xx, retenta a casca
  de 200 (3 tentativas, espera de 10 s e 20 s — a mesma política já existente);
- persistindo, levanta `TCE-PR fora do ar: Busca <motivo> em 3 tentativas (erro do
  servidor do tribunal)`, com o motivo dizendo **o que** veio no lugar:
  `respondeu HTTP 200 com o corpo vazio`,
  `respondeu HTTP 200 com a tela de login do SSO (N bytes)` ou
  `respondeu HTTP 200 sem a pagina de resultados (N bytes, sem "var totalRegistros")`.
  O prefixo "fora do ar" é o que `classificar.js` lê como `portal_fora`;
- **zero declarado continua zero**: `0 registros encontrados` com `var totalRegistros = 0`
  passa direto, sem retentativa e sem erro. O comportamento esperado não foi mexido para
  caber no bug — o que mudou é só o caso em que a resposta **não é** a listagem;
- **detalhe e PDF não passam pela conferência** (`_com5xx` continua existindo como
  atalho): lá não há página de resultados, e o PDF já tem status confiável (404 de id
  inexistente, medido no mapeamento).

Formulário, campos, ordem do POST, parser dos cards e a extração de ementa/citação:
**intocados**.

## Evidência de que voltou

- Contra o portal de verdade, **com o código novo**: os dois casos da sentinela passam
  (25 julgados na janela de julho; `784072/2025` → acórdão 2034/2026).
- `tests/portal-fora.test.js` — 6 testes novos, offline: zero declarado continuando zero
  e **sem** retentativa; corpo vazio virando queda nomeada e classificada `portal_fora`;
  a tela de login nomeada pelo que é; casca passageira retentada com a busca seguindo; a
  **consulta por número** deixando de dizer "não encontrado" na casca (o caso 290); e
  detalhe/PDF fora da conferência. A suíte inteira: **47 ok, 0 falhas**.
- `npm test`, `npm run test:browser` e `npm run aceite -- --rapido` — ver o commit de
  release.
- `node src/TCEPRTestes.js` **não foi rodado**: `CLAUDE.md` proíbe `npm run test:<court>`
  nesta rodada (bate no tribunal). As duas buscas reais acima são a medição que o
  substitui.

## Prints do mapeamento: não foram trocados, e por quê

`human-codegen/TCEPR/01-viajuris/` continua válido — as três buscas reais de hoje provam
que a tela é a mesma (mesmo POST, mesmos cards, mesmas contagens de 2026). O conserto não
é de seletor; é de leitura de resposta.

## Ressalva registrada

`CLAUDE-TCEPR.md` — nova seção "ZERO só é zero se a resposta for a página de resultados",
com a tabela das quatro medições, as três mensagens possíveis e o que **não** muda
(zero declarado, detalhe e PDF).

## Honestidade sobre o limite deste conserto

Se o que aconteceu em 12/12 foi a **história 1** (a listagem veio mesmo vazia por um
minuto), este conserto não impede o `vazio_suspeito` — ele continua sendo o sinal certo,
e a sentinela já o retenta. O que o conserto garante é que a **história 2** nunca mais
passe como "nenhum julgado": ela agora chega nomeada, retentada e classificada, e com o
número de bytes do que veio no lugar — que é a evidência que faltou nestas duas
ocorrências.
