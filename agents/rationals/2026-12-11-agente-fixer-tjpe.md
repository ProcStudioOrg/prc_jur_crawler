# 2026-12-11 — agente-fixer — TJPE: página inteira em HTTP 500 é a busca caída, não 100 documentos ilegíveis

## A falha que originou o conserto

Falha **286** do FFD, assinatura
`tjpe|portal_fora|desconhecido|tjpe fora do ar: /api/v#/jurisprudencias respondeu http # em # tentativas …`,
vista uma vez pela sentinela das 04:00 de **10/12/2026** (09:15 UTC), na **1.6.1**, revisão `83b6e95`.
Filtros do caso: `query="dano moral"`, `dataInicio=30/08/2025`, `dataFim=30/08/2026`.

Classe `portal_fora`, ação **`anotar`**: a 1.6.1 já havia dado nome a essa queda
(503 do roteador OpenShift, racional de 10/12). Não havia, em princípio, conserto a fazer —
só conferir se o portal voltou.

## Como reproduzi

O portal **voltou**, e foi justamente aí que apareceu uma falha diferente. Medições de
11/12/2026, do worktree, contra a base oficial:

| Rota | Status | Corpo |
|---|---|---|
| `/` (SPA) | **200** | — |
| `/api/v1/relatores` | **200** | JSON com os relatores |
| `/api/v1/classes` | **200** | JSON com as classes CNJ |
| `/api/v1/jurisprudencias?page=0&size=1` | **500** | `Erro ao processar a consulta.` (`text/plain`) |
| idem, com `pesquisaLivre.contains=dano moral` + `tipoSentenca.in=A,D` | **500** | idem |
| idem, **sem filtro nenhum** | **500** | idem |

Repetido 3×, com `/api/v1/relatores` em 200 nas três: **determinístico**, não janela de segundos.

E pela CLI, antes do conserto:

```
./bin/jur tjpe -q "dano moral" -m 1 --json
{"success":true,"count":0,"totalTJPE":0,"documentosIlegiveis":100,
 "avisos":["AVISO: 100 documento(s) do TJPE sao ilegiveis … E defeito da base, nao da busca."]}
```

Cem avisos `documento no offset N e ilegivel`, um por offset, e `success:true` com `count:0`.

## A causa

**O site não mudou e não nos bloqueou: o servidor do tribunal erra do lado dele.** O
roteador do OpenShift voltou e a aplicação JHipster está de pé — ela responde os combos em
200 e valida parâmetros (`page`/`size` ausentes → 400 com a mensagem dela). O que caiu é o
**índice de busca**: `/api/v1/jurisprudencias` responde 500 para *qualquer* consulta,
inclusive sem filtro. O `content-type: text/plain` confirma que quem responde é a
aplicação, não a página HTML do roteador — ou seja, é um caso **distinto** da falha 285/286.

O que era nosso é a leitura desse 500. A bissecção da ressalva 8 existe para o "documento
envenenado": um registro que derruba a página que o contém, com as páginas vizinhas verdes.
Ela supõe que o 500 é de um registro. Com o índice caído, a suposição vira uma conclusão
falsa — e a busca saía **`success:true, count:0`**, um zero silencioso com cara de acervo
vazio, exatamente o que os invariantes do repo proíbem. Pior que o erro: o usuário leria
"não há jurisprudência de dano moral no TJPE".

A distinção que separa os dois casos é verificável, e é só uma: **registro envenenado
derruba a página que o contém, não cada documento lido um a um.** Quando os `size`
documentos da página falham todos, individualmente, não sobrou documento bom para a
hipótese do registro ruim explicar.

## O que mudou no código

`jur/src/TJPECrawler.js` — `_buscarPaginaTolerante`, e **só** ele:

- a bissecção passa a contar as leituras bem-sucedidas (`lidos`);
- se `lidos === 0 && perdidos === size` — nenhuma leitura passou e a página inteira
  falhou —, sobe `TJPE fora do ar: a busca /api/v1/jurisprudencias respondeu HTTP 500 nos
  N documentos da pagina P, lidos um por um (…)`, com `portalFora = true`. O Kaizen lê
  isso como **`portal_fora`** (conferido: `classificar({erro}) === 'portal_fora'`), a
  classe que a sentinela retenta e que alimenta o disjuntor;
- nesse caminho **nada** é somado a `documentosIlegiveis`: não se perdeu documento, não se
  leu documento.

Deliberadamente **não** mexi no Navigator. A regra "o 500 do TJPE sobe cru e na primeira
tentativa" é contrato de que a bissecção depende, e o comentário de `STATUS_DE_GATEWAY`
explica por quê (`size=200`, busca sem `tipoSentenca.in`, documento ilegível). Quem decide
se um 500 é queda é o Crawler, **depois** de bisectar e com a evidência na mão. O
`quedaDoTribunal` continua intacto.

`lidos === 0` é o que mantém o fim do acervo fora daqui: o acervo vazio sai pelo `break`,
que só é alcançado após uma leitura bem-sucedida.

**Limite honesto, registrado:** uma página cujos `size` registros sejam *todos*
envenenados, em bloco e incluindo o offset 0, seria chamada de queda da busca. Nunca foi
medido — o envenenamento conhecido é de registros isolados (offset 186 com `usucapiao`) —
e o erro cai para o lado seguro: falhar alto em vez de devolver zero silencioso.

## Evidência de que voltou

```
./bin/jur tjpe -q "dano moral" -m 1 --json
{"success":false,"error":"TJPE fora do ar: a busca /api/v1/jurisprudencias respondeu
 HTTP 500 nos 100 documentos da pagina 1, lidos um por um (erro do servidor do tribunal:
 registro ilegivel derruba a pagina que o contem, nao todos os documentos
 individualmente — o que caiu e o indice de busca)"}
```

Contra o portal real, ainda quebrado do lado do TJPE. A busca agora **falha alto e com
nome**, em vez de mentir um acervo vazio.

Testes offline novos em `jur/tests/portal-fora.test.js` (41 passam, 0 falham):

1. página inteira em 500, lida uma por uma → `TJPE fora do ar`, `portalFora: true`,
   `status: 500`, `_perdidos` intacto, e `classificar` devolvendo `portal_fora`;
2. fim do acervo com o último registro ilegível **não** é queda — continua acervo vazio;
3. o teste de 10/12 que prova que o documento ilegível isolado **continua** sendo
   bisectado segue verde: a bissecção não foi morta.

`jur/CLAUDE-TJPE.md`: ressalva 8 ganha a regra da página inteira com a medição de 11/12;
ressalva 12 ganha o parágrafo que reconcilia as duas (quem decide é o Crawler, depois de
bisectar; o Navigator segue entregando todo 500 cru) e registra que o 503 de 10/12 deu
lugar a este 500.

**Prints não foram atualizados, e isso é proposital:** o TJPE é acesso HTTP direto, sem
browser, e não houve mudança de tela — nenhum seletor, filtro ou campo da API mudou. O
mapeamento de `human-codegen/TJPE/` continua descrevendo a tela de hoje. Atualizar print
aqui seria registrar uma mudança que não houve.

## O que fica pendente

A busca do TJPE **continua fora do ar pelo lado do tribunal** em 11/12/2026 — não há
conserto nosso para isso. A falha 286 fica com a medição na nota, e a sentinela das 04:00
confere de novo na madrugada seguinte: `portal_fora` é classe retentada.
