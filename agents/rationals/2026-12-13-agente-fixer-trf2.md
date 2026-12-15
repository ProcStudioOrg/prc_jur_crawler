# TRF2 — conexão aceita e não atendida entrava como defeito do crawler

- **Data**: 2026-12-13
- **Origem**: sentinela das 04:00 → falha **291** do FFD, assinatura
  `trf2|desconhecido|desconhecido|client network socket disconnected before secure tls connection was established`
- **Versão da falha**: 1.7.2 (`43700ae`) · 3 ocorrências em 13/12/2026 · 0 regressões
- **Ação do painel**: `consertar`
- **Conserto**: `src/TRF2Navigator.js` · teste `tests/trf2-portal-fora.test.js`

## A falha, como ela chegou

Três ocorrências em 20 minutos, todas com o **erro cru do Node**, em dois pedidos
diferentes — o que já descarta filtro ou seletor:

| Ocorrência | Em | Filtros |
|---|---|---|
| 293 | 13/12/2026 07:06 | consulta por número `5012650-88.2026.4.02.0000` |
| 292 | 13/12/2026 07:04 | `dano moral`, publicação 01/08–31/08/2026 |
| 291 | 13/12/2026 07:02 | (mesma assinatura) |

Nenhuma trouxe PNG nem HTML (`tem_png: false`, `tem_html: false`): só a mensagem.

## Reprodução — e o que ela mostrou

Às ~15h de 13/12/2026, do worktree:

```
./bin/jur trf2 -q "dano-moral" -m 1 --json
  → {"success":false,"error":"Client network socket disconnected before secure TLS
     connection was established"}        (reproduzida, idêntica à da sentinela)

curl https://eproc.trf2.jus.br/eproc/externo_controlador.php?acao=jurisprudencia@…
  → curl (35) TLS connect error: unexpected eof while reading
     connect=0,098 s · appconnect=0 · total=37,6 s
openssl s_client eproc.trf2.jus.br:443 → "Connecting to 177.47.101.170" e nada mais
openssl s_client www.trf2.jus.br:443   → idem (177.47.101.157, outro host do bloco)
cat < /dev/null > /dev/tcp/177.47.101.170/443 → TCP 443 ABRE
curl http://eproc.trf2.jus.br/eproc/  → porta 80 também muda (sem resposta)
```

E do **h2** (VPS em outro datacenter, rede sem relação nenhuma com esta máquina):

```
curl -v https://eproc.trf2.jus.br/
  → Connected to eproc.trf2.jus.br (177.47.101.170) port 443
    TLSv1.3 (OUT), TLS handshake, Client hello (1)  } [512 bytes data]
    …25 s de silêncio e nada mais
```

## A causa

**O site não mudou, e não nos bloqueou: o front-end dele está fora.** A leitura em
camadas é inequívoca:

- o **TCP abre** (SYN/ACK em ~0,1 s) — logo não é DNS, não é rota, não é firewall
  fechando a porta;
- o `ClientHello` sai e **nada volta** por 25–37 s, até o EOF. É exatamente isso que
  o Node chama de `Client network socket disconnected before secure TLS connection
  was established`;
- acontece em **dois hosts** (`eproc` e `www`, IPs diferentes do mesmo bloco
  177.47.101.x), nas **duas portas** (443 e 80), de **duas redes independentes**
  (banda larga no PR e VPS do h2).

Bloqueio por IP não tem essa cara: ele recusa na hora (RST imediato) ou devolve
página de WAF, e **não atingiria duas redes sem relação ao mesmo tempo, nem o site
institucional junto**. Meio minuto de silêncio em tudo é balanceador aceitando
conexão sem back-end atrás.

**O que estava quebrado era a nossa reação**, pelo mesmo mecanismo que o TJPR pagou
ontem: a mensagem crua do Node não casa padrão nenhum de
`servidor/kaizen/classificar.js` e caía em **`desconhecido`** — a única classe fora
de `RETENTAR` em `servidor/kaizen/sentinela.js`
(`['vazio_suspeito','timeout','portal_fora']`). Resultado: a sentinela não retentava,
o disjuntor não acionava, e as três ocorrências (que são **o mesmo minuto do TRF2**)
viraram card de conserto mandando procurar seletor que não existe. Note que o erro
nem contém a palavra "timeout" — é o mesmo buraco do `net::ERR_TIMED_OUT` do TRF4 na
1.5.8 e do `This operation was aborted` do TJAL na 1.5.5.

## O conserto

`_request()` já era o **único** ponto por onde passam as seis rotas do módulo
(`listar_resultados`, `ajax_paginar_resultado`, os dois `ajax_` de combos,
`download_inteiro_teor` e a página de pesquisa). A decisão sobre o desfecho entra lá:

- **não-resposta** (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`, EOF no handshake TLS,
  `socket hang up`, prazo nosso estourado) → retenta (3 tentativas, espera de 2 s e
  4 s) e, persistindo, levanta
  `TRF2 fora do ar: eproc.trf2.jus.br aceitou a conexão e não respondeu em 3 tentativas (<causa crua>)`.
  O prefixo "fora do ar" é o que `classificar.js` lê como `portal_fora` — igual a
  CARF, TCE-BA, TCE-PR, TJDFT e TJPR.
- **HTTP 5xx** → mesmo caminho, nomeando a rota:
  `TRF2 fora do ar: listar_resultados respondeu HTTP 503 em 3 tentativas (erro do
  servidor do tribunal)`.
- **4xx** → sobe na **primeira** tentativa, sem retentativa e sem "fora do ar"
  (antes era repetido duas vezes à toa). É contrato, e tem de aparecer como bug nosso.
- **`ECONNREFUSED` e `ENOTFOUND` ficam de fora, de propósito.** Recusa imediata tem a
  cara de bloqueio do nosso egresso, e DNS que some pode ser **host aposentado** —
  foi assim que `juris.trf2.jus.br` saiu do ar em 2026. Chamar os dois de queda do
  tribunal esconderia um bloqueio e a próxima migração. É a mesma linha que
  `classificar.js` já documenta para o TRF4.

Formulário, charset ISO-8859-1, seletores, `normalizarQuery()` (a ressalva do hífen)
e parser **intocados**: o comportamento esperado não foi mexido para caber no bug.

## Evidência de que voltou

O portal continuava fora às 15h40 de 13/12/2026 — **não há busca real verde para
mostrar hoje**, e inventar uma seria mentir. O que está provado:

- contra o portal de verdade (fora), **com o código novo**, a mesma busca que abriu o
  card agora sai nomeada:

  ```
  ./bin/jur trf2 -q "dano-moral" -m 1 --json
  → {"success":false,"error":"TRF2 fora do ar: eproc.trf2.jus.br aceitou a conexão e
     não respondeu em 3 tentativas (Client network socket disconnected before secure
     TLS connection was established)"}
  ```

  que `classificar.js` lê como `portal_fora` — antes era `desconhecido`.

- `tests/trf2-portal-fora.test.js` — **9 testes, offline** (`https.request` trocado
  por uma sequência de desfechos): EOF de TLS persistente nomeado com host e causa;
  a classificação saindo `portal_fora` **e** o texto antigo verificado caindo em
  `desconhecido` (a regressão que isto fecha); queda passageira retentada com a busca
  seguindo e o **mesmo** pedido repetido; 5xx nomeando a rota; prazo estourado como
  não-resposta; 4xx não repetido e não renomeado; `ECONNREFUSED`/`ENOTFOUND`
  explicitamente **fora** do "fora do ar"; a consulta por número do `TRF2Checker`
  (a rota por onde a sentinela entrou) nomeando a mesma queda; e a espera crescendo.
- `npm test`, `npm run test:browser` e `npm run aceite -- --rapido` — ver o commit de
  release.
- `npm run test:trf2` **não pôde rodar**: bate no portal, que está fora. Quando ele
  voltar, é essa suíte que prova que a tela é a mesma — e, se não for, o conserto é
  outro (seletor), não este.

## Prints do mapeamento: não foram trocados, e por quê

`human-codegen/TRF2/` continua como está. O HARD-GATE manda atualizar print depois de
conserto porque o conserto costuma ser "o site mudou" — aqui **nunca chegamos a ver
tela nenhuma**: o TLS morre antes do HTTP. Não há o que fotografar, e substituir print
válido por print de portal fora destruiria a referência que o próximo conserto precisa
íntegra.

## Ressalva registrada

`CLAUDE-TRF2.md` §13 — a medição em camadas das duas redes, as três tentativas, o
prefixo `portal_fora`, o que fica de fora (`ECONNREFUSED`, DNS, 4xx) e o porquê.

## O que fica pendente

A assinatura **291 fica em `em_analise`, não `coberto`**: o conserto é a reação, e a
confirmação de que o TRF2 voltou a responder só vem quando ele voltar. A sentinela de
14/12 dirá — e agora a falha chega como `portal_fora` (retentada, alimentando o
disjuntor) em vez de `desconhecido`.
