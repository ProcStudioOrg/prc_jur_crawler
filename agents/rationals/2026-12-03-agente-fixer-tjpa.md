# TJPA — o índice de busca do tribunal sumiu, e a falha chegava como bug nosso

Agente fixer, rodada de 03/12/2026. Falha **260** do FFD, `acao: consertar`,
3 ocorrências na sentinela das 04:04 BRT, versão 1.5.6, revisão `156d1a1`.

## A falha da sentinela

Os **três** casos do TJPA caíram na mesma janela de 30 segundos — os dois de busca
(`periodoJulgamento` e `periodoPublicacao`) e o de consulta por número:

```
07:04:13Z  POST /bff/api/decisoes/buscar                     query=dano moral, 01-30/09/2025
07:04:27Z  POST /bff/api/decisoes/buscar                     query=dano moral, pub 01-31/05/2026
07:04:42Z  POST /bff/api/decisoes/buscar-por-numero-processo numero=0800462-53.2022.8.14.0044

HTTP 400 for https://jurisprudencia.tjpa.jus.br/bff/api/decisoes/buscar:
{"message":"Falha ao buscar decisões. Erro: Falha ao buscar decisões:
  Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found.","data":null}
```

Classe no painel: **`desconhecido`** — a única classe que a sentinela **não** retenta.
Nenhuma regra do `classificar.js` casa com um 400: `bloqueio_ip` quer 403, `timeout` quer a
palavra, `portal_fora` quer "fora do ar". Então uma queda do tribunal entrava no painel com
a cara de "o crawler do TJPA quebrou".

## Como reproduzi, e o que a medição separou

Reproduzido antes de editar qualquer linha (HARD-GATE da `jur-fixer`), em quatro camadas,
para separar "o site mudou" de "o site caiu":

| medição (03/12/2026) | resultado |
|---|---|
| `./bin/jur tjpa -q "dano moral" -m 1 --json` | o mesmo HTTP 400 da sentinela |
| `curl -X POST …/buscar -d '{"pesquisaLivre":"dano moral","pageSize":5,"page":0}'` | HTTP 400, mesma mensagem — **payload mínimo, sem nenhum filtro nosso** |
| idem, com os headers da própria tela (Origin, Referer, UA do Chrome) | HTTP 400, mesma mensagem |
| a **própria tela** do portal em Chromium: digitar "dano moral", clicar em Pesquisar | o navegador DELES recebe HTTP 400 em `/buscar` e a página fica **vazia, sem mostrar erro ao usuário** |
| `GET /bff/api/decisoes/filtros` na mesma hora | HTTP 200, 97 kB de relatores/órgãos/classes |
| layout da tela × prints de `human-codegen/TJPA/` | idêntico |

## A causa: é o deploy deles

`${elasticsearch.index.jurisprudencia:jurisprudencia-atual}` é um **placeholder do Spring
que não foi resolvido**: o backend do TJPA está procurando um índice do Elasticsearch cujo
nome é literalmente a expressão de configuração. Nenhum valor de filtro, data, origem ou
relator muda isso — e a tela do portal, que é o cliente oficial da mesma API, falha igual.
`/filtros` continua 200 porque não toca no índice, o que mostra que o serviço está no ar e
só a busca perdeu o acervo.

**Não é o site que mudou** (o layout é o dos prints, e por isso os prints **não** foram
refeitos — refazê-los com a tela quebrada destruiria a referência de "como era quando
funcionava"), **não é bloqueio** (não há 403, captcha nem login) e **não é o nosso filtro**.
É o tribunal fora do ar, e nada no crawler conserta isso.

## O conserto: chamar a coisa pelo nome

O conserto possível é o mesmo de CARF e TCE-BA na 1.5.1, TCE-PR e TJDFT na 1.5.3, TJRO na
1.5.4 e TJAL na 1.5.5 — o Navigator dizer `TJPA fora do ar: …`, que o Kaizen classifica como
`portal_fora`:

```
TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 em 3 tentativas
(erro do servidor do tribunal; a tela do portal falha igual): Falha ao buscar decisões.
Erro: Falha ao buscar decisões: Index ${elasticsearch.index.jurisprudencia:…} not found.
```

Em `src/TJPANavigator.js`:

1. `_requestUmaVez` virou a camada burra: devolve `{status, text, json}` de qualquer resposta
   HTTP e só rejeita quando não houve resposta (prazo, rede). Quem julga é `_falhaDaResposta`,
   e é por isso que a decisão inteira pôde ser testada offline.
2. `_falhaDaResposta` marca `servidorDoTribunal` quando a falha só pode ser do lado deles:
   **5xx sempre**, e **4xx apenas** quando a mensagem do envelope traz evidência de
   infraestrutura (`FALHA_INTERNA`: índice ausente, placeholder não resolvido, nó do
   Elasticsearch fora).
   🔴 Essa é a linha que **não** podia ser frouxa: 4xx normalmente é contrato, isto é, pedido
   NOSSO errado, e tem de continuar aparecendo como bug nosso. Casar com a mensagem genérica
   "Falha ao buscar decisões" — que é o invólucro deles para qualquer exceção — teria sido
   "mudar o esperado para caber no bug": um 400 causado por um filtro nosso quebrado passaria
   a ser carimbado como culpa do tribunal, e ninguém investigaria. Um 400 por `sortBy`,
   relator ou data inválida continua subindo cru, como `desconhecido`.
3. `_request` repete prazo, rede e falha do servidor deles (3 tentativas, backoff 3 s/6 s —
   o deploy deles pode voltar), e **deixa de repetir** o 4xx de contrato, que antes gastava
   9 s para receber três vezes a mesma recusa. Esgotadas as tentativas, renomeia para
   `TJPA fora do ar: …`.
4. `buscarPorDocumento` engolia **toda** exceção no laço que tenta as duas formas do id
   (`83002` e `999983002`) e devolvia `[]` — ou seja, com a base fora do ar o Checker
   responderia `encontrado: false`. Isso é inventar ausência de julgado, exatamente o que a
   `jur-verificador` existe para impedir. Agora só a recusa de uma das formas do id é
   engolida; portal fora do ar sobe.

## Evidência de que voltou — e de que o que voltou foi a classe, não o acervo

🔴 **O TJPA continua sem busca**: o índice é deles, e enquanto o deploy não for corrigido
nenhuma consulta devolve julgado. O que este conserto entrega é a falha **com o nome certo**:

```
$ ./bin/jur tjpa -q "dano moral" -m 1 --json
{"success":false,"error":"TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 em 3
 tentativas (erro do servidor do tribunal; a tela do portal falha igual): …"}

$ ./bin/jur tjpa -n "0800462-53.2022.8.14.0044" --json      # sai com código 1
{"success":false,"error":"TJPA fora do ar: /bff/api/decisoes/buscar-por-numero-processo …"}

classificar(erro) = portal_fora      (antes: desconhecido)
```

Cinco testes novos em `tests/portal-fora.test.js`, todos offline, cobrindo o que a regra
precisa **separar**: índice ausente vira "fora do ar" e `portal_fora`; 500 passageiro é
repetido e a busca segue com o mesmo pedido; 400 de contrato sobe cru, sem retry e sem "fora
do ar"; portal fora do ar não vira "não encontrado" na consulta por documento; envelope com
`data:null` e mensagem de negócio segue sendo erro de API.

`npm test`: **835/835**.

## O que NÃO foi mexido, e por quê

- **Prints de `human-codegen/TJPA/`**: a tela não mudou. Print atualizado com a tela quebrada
  seria conserto às cegas no próximo incidente.
- **`cobertura/build.js` / `tribunais.json`**: o catálogo registra capacidade mapeada, não
  disponibilidade do dia — o TCE-BA segue `status: 'ok'` no sétimo dia fora do ar. Queda
  transitória do servidor do tribunal não vira "sem acesso".
- **Filtros, paginação e mapeamento do `TJPACrawler`**: nada neles está implicado; a API
  recusa antes de olhar qualquer parâmetro.

## Pendência

Enquanto o índice do TJPA não voltar, a sentinela vai seguir reportando os três casos — agora
como `portal_fora`, que **é** retentado e aparece no painel como queda do tribunal. Se isso
durar, vale escrever ao TJPA: a mensagem de erro deles entrega a causa (placeholder do Spring
sem resolver) e a tela pública está devolvendo resultado vazio sem avisar o usuário.
