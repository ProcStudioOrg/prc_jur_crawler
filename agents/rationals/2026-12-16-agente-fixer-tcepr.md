# TCE-PR — o zero declarado que a 1.7.3 deixou passar, e a sonda que o desmente

Agente fixer, rodada de 16/12/2026. Falha **289** do FFD, `acao: consertar`, 6 ocorrências,
**1 regressão**, versão 1.7.4. É a terceira rodada desta assinatura: 12/12 (consertada em
1.7.3), e de novo **14/12 e 15/12**, ~04:10 BRT, nos dois casos do tribunal.

## O que a recorrência prova, e é esse o ponto

A 1.7.3 separou "a listagem veio vazia" de "veio outra coisa com 200" (casca: corpo vazio,
tela de login do SSO). Se a madrugada de 14 e 15/12 tivesse sido casca, a falha teria chegado
como `portal_fora`. Ela chegou como **`vazio_suspeito`** — logo a resposta daquela janela
**era** a página de resultados, com `var totalRegistros`, declarando:

- **0** para `dano moral` em 01–31/07/2026 — que devolve **25** julgados horas depois;
- **não encontrado** para o processo `784072/2025`, cujo acórdão **2034/2026** existe
  (Tribunal Pleno, Rel. Fabio de Souza Camargo, j. 03/08/2026).

Uma base de Tribunal de Contas não perde e recupera 25 documentos entre 04:10 e 06:00. O que
responde naquela janela é um índice vazio ou a meio caminho — e o conserto da 1.7.3, correto
no que fazia, deixava esse zero sair como "nenhum julgado", com `success: true`.

## Reprodução e medição (16/12/2026)

A falha **não é reproduzível de dia** — os dois casos voltaram inteiros, como em 13/12:

```
./bin/jur tcepr -q "dano moral" -di 01/07/2026 -df 31/07/2026 -m 1 --json
  → success:true · count 20 · totalResults 25
./bin/jur tcepr -n "784072/2025" --json
  → encontrado:true · acórdão 2034/2026, Tribunal Pleno, j. 03/08/2026
```

A sentinela de **16/12 não pegou o TCE-PR** (última ocorrência: 15/12 07:13Z). O sintoma é
noturno e intermitente, e a ocorrência de `vazio_suspeito` **não guarda HTML nem PNG** (não
há navegador neste tribunal, e o payload do Kaizen manda `erro: null` nessa classe). Ou seja:
sem mudar o crawler, a madrugada seguinte voltaria a chegar sem uma única medição.

### A hipótese que a medição derrubou

Truncamento (200 completo no começo, cortado no fim) explicaria "marcador presente, cards
ausentes". **Está descartado:**

| medição (16/12/2026) | resultado |
|---|---|
| posição de `var totalRegistros` na resposta real | **543.076 de 558.995 bytes — 97,2% do corpo, depois dos cards** |

Resposta cortada perde o marcador e cai na casca da 1.7.3; nunca chega como zero. Então o que
veio na madrugada foi uma página **completa** declarando zero.

### A sonda, que é a invariante do repo aplicada a zero

A `jur-fixer` manda, diante de zero: *teste sem filtro*. A página 99999 de um termo genérico
devolve o total do acervo em 618 bytes, sem card nenhum:

| sonda (16/12/2026) | bytes | `var totalRegistros` | cards | tempo |
|---|---|---|---|---|
| `licitação`, página 99999 | 618 | **18.199** | 0 | 20 s |
| sem termo, página 99999 | 619 | 149.960 | 0 | 41 s |
| termo inexistente (`zzqqxyw9`) | 610 | 0 | 0 | 1,9 s |
| número inexistente (`9999991/2025`) | 610 | 0 | 0 | 2,7 s |

## O conserto

`TCEPRNavigator.confirmarZero(rota)`: chamado por quem leu **zero** na listagem, antes de
repassar esse zero adiante.

- **acervo vivo** → devolve quantos registros ele declarou; o zero segue sendo zero, sem erro
  e sem retentativa (termo que de fato não existe continua saindo como zero);
- **acervo também zerado, ou sem total** → lança
  `TCE-PR fora do ar: <Busca|Consulta> declarou 0 registros e a sonda de acervo ("licitação",
  pagina 99999) declarou 0 (erro do servidor do tribunal: a base respondeu sem acervo, nao e a
  busca que nao achou)` → classe `portal_fora`, que a sentinela retenta e o disjuntor conta.

Ligado em dois pontos: `TCEPRCrawler.search` (listagem sem card e total 0) e
`TCEPRChecker.consultarProcesso`/`consultarAcordao` (`encontrado: false` só sai com o acervo
vivo — negar um acórdão que a base não mediu é o que a `jur-verificador` existe para impedir).

**Custo**: a sonda só roda quando a resposta foi zero, e o acervo vivo fica lembrado **10
minutos em memória de processo** — mesmo padrão da chave do DataJud —, para que zero em série
(usuário refinando termo, a sentinela com dois casos) não pague ~20 s cada vez. Acervo zerado
**nunca** é lembrado: é ele que decide chamar de queda. A sonda passa pela retentativa de
casca que já existia, então casca na sonda também vira `fora do ar`, não zero.

**O que não mudou:** formulário, ordem dos campos, parser dos cards, paginação, janela de
data, detalhe e PDF. E, de novo, o invariante: **zero declarado com acervo vivo continua
zero** — a sonda só desmente o zero quando o próprio portal se desmente.

## Evidência

Contra o portal de verdade, com o código novo:

```
./bin/jur tcepr -q "zzqqxyw9kk" -m 1 --json   → success:true · count 0 · totalResults 0
./bin/jur tcepr -n "9999991/2025" --json      → encontrado:false · total 0
./bin/jur tcepr -q "dano moral" -di 01/07/2026 -df 31/07/2026 -m 1 --json
                                              → success:true · count 20 · totalResults 25
./bin/jur tcepr -n "784072/2025" --json       → encontrado:true · acórdão 2034/2026
```

Isto é: os dois casos da sentinela seguem passando, e os dois zeros legítimos seguem saindo
como zero — com a sonda no caminho.

6 testes novos em `tests/portal-fora.test.js` (56 no arquivo, 970 na suíte, 0 falhas): zero com
acervo vivo continuando zero e sondando a página 99999; acervo zerado virando `portal_fora`
(com `classificar()` confirmando a classe, e o lembrete de que antes a ocorrência chegava sem
erro nenhum); a consulta por número não dizendo "não encontrado" com a base sem acervo; número
realmente inexistente seguindo "não encontrado"; o acervo vivo lembrado (duas buscas, **uma**
sonda); e casca na própria sonda virando queda. `node src/TCEPRTestes.js` não foi rodado:
`CLAUDE.md` proíbe `test:<court>` nesta rodada.

## Limite declarado

Se o que acontece às 04:10 BRT for a base inteira zerada, a madrugada de 17/12 chega como
`portal_fora` **com a medição do acervo na mensagem** — e aí a causa estará provada, sem
depender de o sintoma sobreviver até de manhã. Se chegar ainda como `vazio_suspeito`, então o
acervo estava **vivo** e declarando zero só para estes dois pedidos: aí a hipótese passa a ser
o filtro (janela de data e `NUMERO_PROCESSO`) e o conserto será outro, no formulário — não
neste caminho. Nos dois casos, a rodada de amanhã começa sabendo algo que as três anteriores
não sabiam. Fora do escopo desta rodada, fica anotado de novo: `vazio_suspeito` não transporta
nenhuma medição ao FFD (`erro: null`), e isso é melhoria do Kaizen, não do crawler.
