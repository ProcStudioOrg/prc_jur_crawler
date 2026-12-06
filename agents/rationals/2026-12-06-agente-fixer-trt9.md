# 2026-12-06 — TRT9 / Falcão: o 500 dele vinha vestido de 400 (e a recusa nossa, de 403)

## A falha da sentinela

Assinatura FFD **280** — `trt9|desconhecido|pagina:jurisprudencia.jt.jus.br/jurisprudencia-nacional/pesquisa|http # em pesquisa: {"usermessage":"erro ao tentar processar a sua solicitacao! entre em contato com o suporte.","dev…`.
1 ocorrência, 0 regressões, sentinela de 05/12/2026 09:10 Z, versão 1.5.9, caso
`periodoJulgamento` (`dano moral`, 01/10/2025–31/10/2025). O erro completo:

```
HTTP 400 em pesquisa: {"userMessage":"Erro ao tentar processar a sua solicitação!
  Entre em contato com o suporte.","developerMessage":"Request execution cancelled"}
```

Rodou pela rota remota (Steel + proxy), que é obrigatória na família Falcão desde 02/12/2026
— o CloudFront recusa a faixa de IP do servidor.

## Como reproduzi

Os mesmos filtros do caso, hoje, pelo egresso direto:

```
$ ./bin/jur trt9 -q "dano moral" -di "01/10/2025" -df "31/10/2025" -m 1 --json
{"success":true,"tribunal":"TRT9","totalResults":2265,"totaisPorColecao":{"acordaos":2265},"count":10,…}
```

Ou seja: o pedido está correto e a base responde. Então fui medir **como o Falcão recusa**,
para saber se um 400 é recusa de pedido ou falha dele. Quatro pedidos espaçados de 2,5 s,
TRT9, egresso direto:

| Pedido | Resposta | `developerMessage` |
|---|---|---|
| `size=7` (anônimo só aceita 5 ou 10) | **403** "Seu usuário não tem autorização para realizar pesquisas com páginas de tamanho 7!" | vazio |
| `page=99` (teto é 19) | **403** "...além da página 20! Adicione mais filtros..." | vazio |
| `sessionId=x` (formato inválido) | **403** "Tentativa inválida de acesso ao sistema" | vazio |
| rajada | **429** "Too Many Requests" | vazio |

(A rajada me pôs na janela de estrangulamento dele — mais de 20 minutos, como a ressalva 6 já
registrava. Foi efeito das minhas próprias sondagens, não do tribunal piorando.)

## A causa: **é falha do servidor dele, e o crawler não sabia distinguir**

A tabela dá a regra, e ela é nítida: **quando a culpa é nossa, o Falcão diz O QUE está errado
e deixa `developerMessage` vazio.** Na falha 280 ele mandou a mensagem genérica de "entre em
contato com o suporte" e, no campo de desenvolvedor, o estado interno — `Request execution
cancelled`. É o 500 dele vestido de 400.

O crawler tratava tudo que não era 200 pelo mesmo caminho (`HTTP <status> em <endpoint>: …`),
e o Kaizen classificava `desconhecido` — a única classe que a sentinela **não** retenta. Uma
falha passageira do tribunal virava falha permanente no painel, pedindo conserto de crawler.

E, medindo isso, caiu um segundo defeito, mais sutil: **a recusa de contrato mudou de 200 para
403** (as ressalvas 2 e 3 diziam "erro de negócio vem com HTTP 200"). O 403 é exatamente o
status que o classificador lê como `bloqueio_ip` — ou seja, um erro **nosso** de parâmetro
chegaria ao painel como "bloquearam nosso IP", e o CloudFront, que é o bloqueio de verdade,
ficaria indistinguível dele.

## O que mudou no código

- `src/FalcaoNavigator.js`
  - `_lerEnvelope(text)` (novo): reconhece o envelope `{userMessage, developerMessage}`
    independentemente do status — é ele, não o número, que diz de quem é a falha.
  - `_falhaDeleNoEnvelope(envelope, status)` (novo): é dele quando o status é 5xx, quando a
    `userMessage` é a genérica de suporte, ou quando `developerMessage` não está vazio (nas
    quatro recusas medidas, está). Nesse caso a mensagem vira
    **`Falcão fora do ar: pesquisa respondeu HTTP 400 com o erro genérico dele (…)`** —
    `portal_fora` no Kaizen, retentado pela sentinela, e retentado também aqui (o 400 dele
    passa pelo orçamento normal de 2 tentativas, como já acontecia).
  - Recusa de contrato continua `Falcão recusou a consulta: <userMessage>`, sem retry — e
    **sem o status na mensagem**, de propósito: "403" ali dentro vira `bloqueio_ip`.
  - 403 **sem** o envelope dele (`{"message":"Request blocked"}`, o CloudFront) segue pelo
    caminho antigo e continua `bloqueio_ip`, que é o certo.
  - `FORA_DO_AR = 'Falcão fora do ar'`: vale para os 26 acervos, porque a Justiça do Trabalho
    tem uma base só — quando ela falha, falha para TST, 24 TRTs e CSJT juntos.
  - Ressalvas 2, 3 e a nova 7 do cabeçalho reescritas com a medição de hoje.
- `tests/falcao-portal-fora.test.js` (novo, sem rede): o erro genérico dele passageiro (que é
  repetido) e persistente (que vira "fora do ar" + `portal_fora`), o 5xx com e sem envelope,
  as duas recusas de contrato (que **não** retentam, não dizem "fora do ar" e não viram
  `bloqueio_ip`), o 403 do CloudFront que **continua** `bloqueio_ip`, o 429 com orçamento
  próprio e a resposta boa passando intacta.
- `CLAUDE-TRT9.md`: ressalva 3 reescrita com a tabela acima e as duas armadilhas do 403.

**O que deliberadamente não fiz:** não inventei URL nova, não mexi no caso da sentinela, não
transformei recusa nossa em "fora do ar" (seria mudar o esperado para caber no bug) e não
mexi na rota remota — o 400 veio do servidor do Falcão, não do fornecedor de navegador.

## Evidência de que voltou

Antes do conserto, provando que o pedido está correto e a base responde (egresso direto, desta
máquina):

```
$ ./bin/jur trt9 -q "dano moral" -di "01/10/2025" -df "31/10/2025" -m 1 --json
{"success":true,"tribunal":"TRT9","totalResults":2265,"totaisPorColecao":{"acordaos":2265},"count":10,…}
```

Depois do conserto, **na release 1.5.11 já no ar no h2 e pela rota que a sentinela usa de
verdade** (Steel + proxy) — os dois casos do TRT9, inclusive o exato da falha 280:

```
$ docker exec -e JUR_DADOS=/tmp/verif-trt9 jur-jur-1 node tests/sentinela.js trt9 --remoto
ok    trt9         periodoJulgamento    18s  0 de 10 fora do filtro
ok    trt9         numero               29s  0 de 1 fora do filtro
2 rodados · 2 ok · 0 falhas · 0 não verificáveis · 0 pulados
```

Essa é a verificação melhor, e não só a possível: a falha veio da rota remota, e foi nela que
conferi. Daqui não dava — as minhas quatro sondagens de recusa me puseram na janela de 429 do
Falcão, que depois de 25 min de silêncio total ainda barrava este IP (ver o fecho da rodada em
`agente-fixer/reports/2026-12-06.md`).

E a leitura da falha, que é o entregável: o corpo exato da falha 280 agora produz
`Falcão fora do ar: …` e classe `portal_fora` (`tests/falcao-portal-fora.test.js`), em vez de
`desconhecido`.

## Prints

Nada visual mudou: o Falcão é API JSON (`no-auth`), sem navegador quando o egresso é direto, e
nenhum seletor, parâmetro ou rota foi tocado. O print que a sentinela capturou é da página que
a rota remota abre para o `fetch` sair da mesma origem — a tela em si não é parte do conserto.
`human-codegen/TRT9/` segue valendo como está.
