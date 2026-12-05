# 2026-12-05 — TCE-BA: 9 dias fora do ar, e o catálogo dizia que estava operacional

## As falhas da sentinela

Duas assinaturas ativas no FFD nesta rodada, as duas de classe `portal_fora`, as duas com
`acao: anotar` — ou seja, nenhuma pedia conserto de crawler:

| ID | Tribunal | Ocorrências | Erro |
|---|---|---|---|
| **218** | `tceba` | 16, desde 27/11/2026 | `TCE-BA fora do ar: obterDecisoes respondeu HTTP 500 em 3 tentativas … AmbienteException: Problemas técnicos impediram a execução da ação solicitada` |
| **267** | `tjpa` | 2, em 03/12/2026 | `TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 … Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found` |

O TJPA **voltou** e foi fechado sem tocar em código (ver o fim deste arquivo). O TCE-BA
continua fora, e é dele que sai o conserto desta rodada.

## Como reproduzi

Primeiro pela CLI, o caminho do usuário:

```
$ ./bin/jur tceba -q "licitacao" -m 1 --json
{"success":false,"error":"TCE-BA fora do ar: obterDecisoes respondeu HTTP 500 em 3 tentativas
 (erro do servidor do tribunal; a tela do portal falha igual): AmbienteException: Problemas
 técnicos impediram a execução da ação solicitada…"}
```

Reproduziu de primeira. Depois **uma chamada por linha, sem retentativa**, para separar o que
falha do que não falha — é o que a rodada de 03/12 não tinha feito (ela mediu só a busca larga):

| Pedido | Resposta |
|---|---|
| `termo=licitacao`, `qtRegistros=5000` | HTTP 500 em **72,6 s** |
| `termo=nepotismo`, `qtRegistros=200` (7 documentos no mapeamento) | HTTP 500 em **48,3 s** |
| só `anoDecisao=2025`, sem termo | HTTP 500 em **1,6 s** |
| só `numeroProtocolo=000405` + `anoProtocolo=2025` | HTTP 500 em **5,8 s** |
| **controle:** nenhum filtro | HTTP 400 `NegocioException` "Pelo menos 1 filtro deve ser informado" em **0,5 s** |

## A causa: **o site caiu** — e dois achados novos

Não é mudança de tela nem bloqueio. É o servidor do tribunal, e as duas últimas linhas da
tabela são o que prova: o pedido **sem filtro** é recusado em 0,5 s com a mensagem de negócio
correta, logo TLS, rota, vhost e a camada de validação do `obterDecisoes` estão todos de pé.
O que quebrou é a **execução** da busca. Os combos (`obterColegiados`, `obterConselheiros`)
seguem 200 e o cliente JS do portal não mudou: o pedido está certo.

Dois achados que a rodada anterior não tinha:

1. **Falha em toda rota, não só na de texto livre.** `anoDecisao` sozinho e
   `numeroProtocolo`+ano sozinhos também dão 500. Então **a consulta por número está fora
   junto**, e o `TCEBAChecker` não verifica julgado nenhum do TCE-BA enquanto isso. Isso
   importa para o `jur-verificador`, e não havia plano B: contas não é Judiciário, não existe
   DataJud nem número CNJ aqui.
2. **Não é sobrecarga.** O termo estreito (`nepotismo`, 7 documentos) falha em 48 s, e o
   filtro de ano falha em 1,6 s. A latência não acompanha o volume de resultados, então a
   leitura "a API está lenta e estoura" não se sustenta — o 500 é o modo de falha, não um
   timeout disfarçado.

Nada a consertar na busca. **A mensagem e a classe (`portal_fora`) já estavam certas.**

## O que mudou: o repo parou de dizer que o TCE-BA está operacional

O defeito real desta rodada era **de rótulo**, e é uma violação da invariante 3 do
`CLAUDE.md` — *"`cobertura/CLAUDE-FALHAS.md` deriva do catálogo interno; ausência da lista
significa caminho operacional"*. No nono dia de queda:

- `cobertura/build.js` tinha `TCEBA: status: 'ok'`, então o TCE-BA **não aparecia** em
  `CLAUDE-FALHAS.md` — e o agente que consultasse a lista, como o passo 2 do fluxo
  obrigatório do `jur/CLAUDE.md` manda, concluía "operacional";
- `CLAUDE-TCEBA.md` abria com **`Status: 🟢 OK`** três linhas acima do próprio aviso de que a
  busca estava fora do ar.

O custo não é teórico: com as 3 tentativas e o backoff, uma busca pela CLI leva **~16 min**
para desistir. O agente gastava isso para descobrir o que o catálogo já sabia.

O conserto é o do **TJMT**, precedente idêntico (503 em manutenção declarada desde
19/10/2026, marcado `instavel`): `Object.assign(JURISPRUDENCIA.TCEBA, { status: 'instavel',
nota: … })` com a medição, mais a linha em `MOTIVO_FALHA`. `npm run docs` regenera
`tribunais.json` (que passa a ter `working: false`) e `CLAUDE-FALHAS.md`. O badge do guia
virou `🔴 instável (busca fora do ar desde 27/11/2026)` e o aviso ganhou a tabela de medições
acima, os dois achados novos e a ressalva dos ~16 min.

Sair de `ok` fez o repo **cobrar mais duas coisas**, e as duas são exigências boas que eu
atendi em vez de enfraquecer:

1. `tests/capacidades.test.js` — todo tribunal fora de `ok` precisa de `resumo` curado em
   `cobertura/capacidades.json`, porque é o texto que aparece na ficha do tribunal na tela
   (e não pode mencionar CLI, comando ou flag). Escrito no mesmo tom do do TJMT.
2. `tests/kaizen-sentinela.test.js` — todo caso em `casos.json` tem de apontar para tribunal
   `ok`. O caso `tceba/numero` foi para `_pendentes` **com o motivo medido e os params
   originais**, exatamente como o TJMT está desde 19/10/2026. Não é desligar caso para
   "passar": é a fila fazendo o que já faz, e com o caminho de volta escrito.

## A ressalva honesta: quem vai perceber que voltou

Marcar `instavel` tem um **custo de observabilidade** que precisa estar escrito, porque eu o
medi e ele me surpreendeu: o tribunal sai da sentinela noturna **e também do smoke padrão**.
`tests/smoke.js` filtra `status: 'ok'` **antes** do alvo nomeado, então nem pedir
explicitamente funciona:

```
$ node tests/smoke.js tceba --dry-run
OK  reconciliacao catalogo x CLI
nenhum tribunal corresponde a: tceba
```

A reprova é `node tests/smoke.js --todos tceba`, que **espera falha** aqui — o **sucesso** é o
sinal de que voltou. Isso está escrito no `CLAUDE-TCEBA.md` e no `_pendentes`, junto com as
três coisas a desfazer quando voltar (status no `build.js` + `npm run docs`, o caso de volta
para `casos`, o `resumo` fora do `capacidades.json`).

⚠️ **Nada agenda `smoke --todos`.** O cron desta máquina roda o agente-fixer (05:30) e o
mapeamento de magistrados (05:10); a sentinela das 04:00 roda no H2. Então TCE-BA passa a
depender de uma rodada manual — e isso **não é novidade minha**: TJMT, TJGO, TCEPA, TJSC,
TJPB, TJAC e TJSP já estão nesse estado, o TJMT desde 19/10/2026. É uma lacuna pré-existente
do desenho, que eu não alarguei nem resolvi, e que levei ao Bruno no relatório: um
`smoke --todos` semanal fecharia o laço para os oito de uma vez. Mexer em cron/infra está
fora do escopo desta rodada.

**Não foi afrouxada a busca nem apagado caso nenhum.** O que mudou é só o repo contar a
verdade para quem lê o catálogo.

## Evidência de que morde

O teste novo em `tests/falhas-documentacao.test.js` foi **mutado** para confirmar que não é
decorativo — com `status: 'ok'` de volta no `build.js`:

```
The input did not match the regular expression /\| TCEBA \| instavel \| `jur tceba` \|/
# pass 1
# fail 1
```

e, restaurado, `# pass 2 # fail 0`. A linha gerada:

```
| TCEBA | instavel | `jur tceba` | Servidor do tribunal responde HTTP 500 em toda rota de
busca, inclusive consulta por número, desde 27/11/2026. | CLAUDE-TCEBA.md |
```

## Falha 267 — TJPA: voltou, nada a fazer

Fechada como `coberto` sem commit. O erro era do backend **deles**: um placeholder do Spring
que nunca foi resolvido, vazando literalmente para a resposta —
`Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found` — o que fazia
`/bff/api/decisoes/buscar` devolver HTTP 400 em **toda** busca. Corrigido pelo tribunal.

Conferido hoje pela CLI, inclusive o caso exato da sentinela:

```
$ ./bin/jur tjpa -q "dano moral" -m 1 --json
{"success":true,"totalResults":10000,"count":20,…}

$ ./bin/jur tjpa -q "dano moral" -dpi 01/05/2026 -dpf 31/05/2026 -m 1 --json
{"success":true,"totalResults":996,"count":20,…}
```

Resultados reais, com ementa, relator, órgão julgador e número CNJ (`0800462-53.2022.8.14.0044`).
Nada mudou no crawler do TJPA.
