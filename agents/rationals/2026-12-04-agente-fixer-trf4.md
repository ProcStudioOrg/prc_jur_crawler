# 2026-12-04 — TRF4: o pool 503 deles virava card de conserto nosso

## As falhas da sentinela

Duas assinaturas do FFD, a mesma causa, na versão 1.5.7, na sentinela de 03/12/2026:

| ID | Classe | Erro |
|---|---|---|
| **265** | `timeout` | `TRF4 indisponível após 3 tentativas: page.goto: Timeout 18000ms exceeded. O pool de backends do TRF4 responde 503 de forma intermitente` |
| **264** | `desconhecido` | `TRF4 indisponível após 3 tentativas: page.goto: net::ERR_TIMED_OUT at …/externo_controlador.php O pool de backends do TRF4 responde 503…` |

## Como reproduzi

Não reproduziu — e **é esse o achado**:

```
$ ./bin/jur trf4 -q "dano moral" -m 1 --json
Total results on server: 87816
{"success":true,"totalResults":87816,"count":10,…}
```

A busca passa normalmente hoje, com os mesmos seletores e a mesma URL. As ocorrências 264 e
265 caíram em 03/12 às 09:01 e 09:05 Z e a mesma busca passava minutos depois. Combina com o
`png_sha256` idêntico nas duas ocorrências e com um HTML de **39 bytes** na 264 — resposta
vazia de gateway, não página mudada.

## A causa: **o site caiu (um minuto), e o nosso rótulo é que estava errado**

O pool de backends do TRF4 é defeituoso **do lado deles**, diagnosticado em 26/07/2026 e já
documentado: `eproc-jur.trf4.jus.br` resolve para um único IP mas responde diferente a cada
conexão (backend são em 0,4s, backend degradado em HTTP 503 pendurando 76s, backend com
certificado expirado). O crawler já trata isso com 3 tentativas e já **diz a verdade** na
mensagem: "é defeito de infraestrutura do tribunal, não do crawler".

O defeito, então, não está no conserto da busca — está na **classificação**. A mensagem nunca
disse a expressão que `servidor/kaizen/classificar.js` procura (`fora do ar`), então:

| Mensagem do `goto` | Classe ANTES | Consequência |
|---|---|---|
| `Timeout 18000ms exceeded` | `timeout` | card de **conserto** para falha que não é nossa |
| `net::ERR_TIMED_OUT` | `desconhecido` ⚠️ | **nem retentativa** |

A segunda linha é a pior e é a mesma armadilha que o classificador **já documenta** para o
`AbortController` do TJAL: **`ERR_TIMED_OUT` não contém a palavra "timeout"**
(`TIMEOUT_DE_NAVEGADOR = /\btimeouts?\b/i` não casa com `TIMED_OUT`), então caía em
`desconhecido` — a única classe que a sentinela **não retenta** (`RETENTAR`, em
`servidor/kaizen/sentinela.js`). A falha mais transitória que temos era justamente a que
passava direto, sem retentativa e sem alimentar o disjuntor.

## O que mudou no código

- `src/TRF4Crawler.js`: `gotoComRetry()` escolhe o prefixo por
  `TRF4Crawler.prefixoIndisponivel(msg)` — `TRF4 fora do ar` nos modos provados como do
  servidor deles, `TRF4 indisponível` no resto. O texto explicativo (de quem é o defeito, e o
  aviso de não desligar verificação de certificado) permanece inteiro.
- `servidor/kaizen/classificar.js`: só o comentário, que mantém o elenco desta classe
  (CARF, TCE-BA, TJRO, TJAL) — agora com o TRF4 e o motivo.
- `tests/trf4-portal-fora.test.js` (novo, **sem rede**), com as mensagens **reais** das
  ocorrências 264/265.
- `CLAUDE-TRF4.md`: seção nova sob a ressalva do pool.

Com `portal_fora` as três coisas certas acontecem: a sentinela **retenta**, o **disjuntor**
evita repetir o card em todos os casos do TRF4, e a falha vira **`anotar`** em vez de
`consertar`.

### Não é catch-all — e o que ficou de fora, ficou de propósito

| Mensagem | Classe | Por quê |
|---|---|---|
| HTTP 5xx, `Timeout …ms exceeded`, `ERR_TIMED_OUT`, `ERR_CERT_DATE_INVALID` | `portal_fora` | 5xx e não-resposta medidos: o TRF4 são responde em 0,4s, logo três estouros seguidos são não-resposta dele |
| `ERR_CONNECTION_*`, HTTP 403 | `bloqueio_ip` | é a assinatura de IP bloqueado, e `classificar` checa `bloqueio_ip` **antes** de `portal_fora`; chamar de "fora do ar" esconderia bloqueio |
| `ERR_NAME_NOT_RESOLVED`, modo novo | `desconhecido` | DNS que sai do ar pode ser **host aposentado** — "o site mudou", não "o site caiu". Foi assim que se descobriu a migração da jurisprudência do TRF2 |

Esta é a parte que mais importa no HARD-GATE: o risco de "consertar" uma falha de portal
renomeando-a é **passar a engolir quebra real**. Por isso a regra é uma lista fechada de modos
medidos, e não um `catch` que chama tudo de queda. Um 404 ou um seletor sumido continua no
caminho de sempre (`waitForSelector` → classe `seletor`), intocado.

## Evidência

- Busca do TRF4 verde depois da mudança (mesma saída acima, `totalResults` 87.816).
- `tests/trf4-portal-fora.test.js`: as mensagens reais de 264 e 265 classificam `portal_fora`;
  `ERR_NAME_NOT_RESOLVED`, `ERR_CONNECTION_*` e HTTP 404 **não** viram "fora do ar".
- Um dos testes amarra `portal_fora ∈ RETENTAR`: se alguém tirar a classe de lá, este conserto
  viraria regressão (queda de um minuto passaria a falhar de primeira) e o teste quebra.
- Outro trava a ausência de `ignoreHTTPSErrors: true` no arquivo — a tentação óbvia diante do
  backend com certificado expirado, e que abriria MITM numa ferramenta que confirma
  autenticidade de julgado.

## Prints

Nada visual mudou: a falha é de conexão, antes de qualquer página. Os 6 seletores do crawler
seguem os mesmos (verificados em 26/07/2026 e novamente pela busca verde de hoje). `npm run
docs` rodado, sem diferença em arquivo gerado. Cobertura do TRF4 **não** mexida — o tribunal
está operacional; o que era instável continua instável, só com o rótulo certo.

## Gate

`npm test` 845/845 · `npm run test:browser` 116/116 · `npm run aceite --rapido` APROVADO ·
`node sync-plugin.js --check` sincronizado.
