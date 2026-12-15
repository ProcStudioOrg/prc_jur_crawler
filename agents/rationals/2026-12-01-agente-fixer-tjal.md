# TJAL — a sentinela pegou o portal fora, e achou um `-r` que nunca filtrou

**Data:** 01/12/2026 · **Agente:** agente-fixer · **Versão de origem:** 1.5.4
**Falhas do FFD:** 251 (`tjal|vazio_suspeito`) e 252 (`tjal|desconhecido|this operation was aborted`)

## 1. A falha que originou o conserto

A sentinela de 01/12/2026 derrubou **três dos quatro casos do TJAL na mesma janela de cinco
minutos**:

| hora (UTC) | caso | classe | filtros |
|---|---|---|---|
| 07:04:41 | `periodoJulgamento` | `vazio_suspeito` | `dano moral`, 01–31/08/2026 |
| 07:06:53 | `magistrado` | `desconhecido` — `This operation was aborted` | + relator `Maria Lúcia de Fátima Barbosa Pirauá` |
| 07:09:39 | `numero` | `vazio_suspeito` | `0701003-66.2026.8.02.0046` |

## 2. Reprodução

Nenhuma das três reproduziu. Medido em 01/12/2026, entre 08h e 09h:

| caso da sentinela | hoje |
|---|---|
| `periodoJulgamento` ago/2026 | 1.416 julgados, **2,1 s** |
| `periodoPublicacao` ago/2026 | 1.571 julgados, **1,6 s** |
| `numero` `0701003-66.2026.8.02.0046` | `encontrado: true`, A=1, **4,3 s** |
| `magistrado` | respondeu (ver §4 — respondia **errado**) |

E, para separar "o site caiu" de "o site mudou", **12 buscas seguidas** com o mesmo recorte:
**1,3 s a 4,0 s**, nos dois nós do balanceador (`.cjsg1` e `.cjsg2`), `totais={"A":1416}`
idêntico nas 12 e 318.412 bytes de HTML nas 12. Nada de layout mudado, nada de bloqueio: o
portal estava fora naquela janela e voltou sozinho.

## 3. Causa — o que era do tribunal e o que era nosso

**Do tribunal:** a indisponibilidade das 07:04–07:09. Não há o que consertar nisso.

**Nosso**, e é o que o conserto ataca — o TJAL era o único jeito de uma queda do portal
chegar ao painel disfarçada de bug nosso:

1. `_fetch` **não tinha retentativa e não tinha nome**. Um único estouro do prazo de 90 s
   matava a busca, e o erro que subia era o cru do `AbortController` do Node:
   `This operation was aborted` — sem tribunal, sem rota e **sem a palavra "timeout"**. O
   `classificar.js` o jogava em `desconhecido`, que é justamente a **única classe que a
   sentinela não retenta** (`RETENTAR = vazio_suspeito, timeout, portal_fora`).
2. A **tela de consulta devolvida no lugar do resultado** virava `success: true` com zero
   julgado. Para a sentinela isso é `vazio_suspeito` — "o filtro quebrou" — quando a
   afirmação verdadeira é "o portal não respondeu à consulta". No `-n` isso é pior que
   ruído: o Checker é a **única** verificação de julgado do TJAL (não há permalink), e um
   "não encontrado" falso é exatamente o que a skill `jur-verificador` existe para impedir.

Separação medida, que é o que torna a regra segura:

```
processo inexistente / nº mal formado / termo sem resultado
    -> totais={"A":0}, tela de RESULTADO (69 KB)   = zero honesto, passa direto
busca SEM critério nenhum
    -> totais={}, tela de CONSULTA                 = recusa legítima ("não existe listar tudo")
intervalo > 1 ano
    -> totais={}, tela de CONSULTA + o aviso       = recusa conhecida (o crawler fatia)
```

## 4. O achado do caminho: `-r` do TJAL nunca filtrou nada

Ao reproduzir o caso `magistrado` o total veio **24.669** — para uma única relatora, num
recorte em que `dano moral` inteiro dá ~26.000. Medido, `dano moral`, ago/2026, acórdãos:

```
sem relator                           1.416
nmAgente = nome certo                 1.416
nmAgente = nome SEM acento            1.416
nmAgente = "Zzzz Nao Existe Xyz"      1.416   <- o nome inventado filtra igual ao certo
entidade codigoCr=11460 (popup)         190   <- 20/20 cards da relatora pedida
```

O cjsg **ignora texto livre em `nmAgente`**. Quem filtra é a entidade escolhida no popup
"Relatores" — `agenteSelectedEntitiesList` + contadores + `codigoCr`/`codigoTr` +
`dados.agentes[i].*`. É a **mesma armadilha do TJMS**, medida lá em 24/10/2026 e consertada
lá; TJAL, TJAC e TJAM ficaram com o texto livre.

Por que a sentinela não pegava: a conferência olha os resultados da página 1, e a página 1
vinha dominada por aquela relatora de qualquer jeito (**15 de 20**). O filtro passava por
sorte. Um `-r` que devolve o acervo inteiro *como se estivesse filtrado* é pior que um erro:
é a resposta errada com cara de certa, e nada no caminho acusa.

Confirmado contra a tela (Playwright, prints novos): o popup é `jsp/search/searchAgente.jsp`
em iframe, lista o cadastro inteiro (**459 registros**), filtra por trecho — `Pirau` deixa
duas entidades da **mesma pessoa** (11460 e 2048) — e, selecionadas, grava nos hiddens
exatamente o formato que o crawler agora emite.

## 5. O que mudou no código

- **`jur/src/TJALNavigator.js`**
  - `_fetch` virou envelope de retentativa de `_fetchUmaVez`: repete **uma vez** (5 s) e,
    estourando nas duas, lança `TJAL fora do ar: <rota> não respondeu em 90000ms em 2
    tentativas`, que o Kaizen lê como `portal_fora`. 🔴 **Repete só o prazo.** HTTP de erro
    sobe na primeira vez: status é contrato, não prazo. Mesmo tratamento de CARF e TCE-BA
    (1.5.1), TCE-PR e TJDFT (1.5.3) e TJRO (1.5.4).
  - `buscar()` repete e renomeia também a tela de consulta devolvida **com critério e
    intervalo dentro de 1 ano**. A mensagem diz a outra hipótese em voz alta: se persistir,
    é campo obrigatório novo no formulário, não instabilidade.
  - `resolverRelatores()` + `parsearGridAgentes()`: o trecho do nome vira entidade do
    cadastro. ⚠️ O autocomplete é obrigatório antes da grid (sem ele, HTTP 200 com zero
    linhas); ✅ acento **não** conta aqui, ao contrário do TJMS.
  - `corpo()` emite os campos da entidade quando há `agentes`; `nmAgente` solto fica só
    espelhando a tela, com o comentário dizendo que ele não filtra.
- **`jur/src/TJALCrawler.js`** — `resolverRelatores()` resolve `-r` antes de buscar e trata
  trecho sem entidade como **erro**, não como busca sem filtro.
- **`jur/tests/portal-fora.test.js`** — 7 testes ao lado dos irmãos: prazo passageiro é
  repetido; prazo persistente vira `TJAL fora do ar` **e** `classificar()` devolve
  `portal_fora` (com o contraste: o erro cru dava `desconhecido`); HTTP de erro sobe intacto;
  tela de consulta é repetida e, persistindo, vira `fora do ar`; **zero genuíno continua
  zero**; busca sem critério e intervalo > 1 ano continuam recusas conhecidas.
- **`jur/tests/tjal-relator.test.js`** (novo) — 8 testes do contrato da entidade: o que vai
  no corpo com e sem entidade, seleção múltipla, agente sem `codigoCr` descartado, leitura da
  grid, o crawler resolvendo antes de buscar e o trecho sem entidade virando erro.
- **Documentação** — `CLAUDE-TJAL.md` ganha as ressalvas **11** (relator por entidade) e
  **12** (fora do ar e a separação dos zeros); `human-codegen/TJAL/01-cjsg/01-formulario-busca.txt`
  §5 riscado e corrigido com a medição e os dois prints novos
  (`01.03-relator-popup-entidades.png`, `01.04-form-relator-selecionado.png`);
  `servidor/relator.js`, `servidor/kaizen/classificar.js` e `cobertura/build.js` atualizados.

## 6. Evidência de que voltou

```
./bin/jur tjal -q "dano moral" -di 30/08/2025 -df 30/08/2026 \
             -r "Maria Lúcia de Fátima Barbosa Pirauá" -m 1
  Relator "..." → 1 entidade(s) do cadastro: Juíza Conv. Maria Lúcia ... [11460]
  Total: 190 (era 24.669 "filtrado")   ·   20/20 cards da relatora pedida
./bin/jur tjal -q "dano moral" -di 01/08/2026 -df 31/08/2026 -m 1   -> 1.416, 20 cards
./bin/jur tjal -q "dano moral" -dpi 01/08/2026 -dpf 31/08/2026 -m 1 -> 1.571, 20 cards
./bin/jur tjal -n "0701003-66.2026.8.02.0046"                      -> encontrado: true, A=1
./bin/jur tjal -q "dano moral" -r "Zzzz Nao Existe Xyz" -m 1       -> erro explícito, não busca
npm test                                                           -> 829/829 (814 antes, +15)
```

## 7. O que fica registrado como NÃO medido

- **TJAC e TJAM mandam o mesmo texto livre em `nmAgente`** e provavelmente têm o mesmo no-op.
  Não foram medidos nesta rodada (estão fora da lista de falhas) e **não** se deve afirmar
  nem que funcionam nem que não. Vale uma rodada própria.
- O submit da **própria tela** do TJAL em Chromium headless, com a entidade selecionada,
  devolveu a tela de consulta em vez do resultado (duas tentativas). O caminho HTTP do
  crawler responde normalmente nas mesmas condições. Fica como **não explicado** — é por isso
  que não há print do resultado filtrado.
- Qual dos dois modos (prazo estourado ou tela de consulta) produziu cada `vazio_suspeito` de
  07:04 e 07:09. A captura de HTML do Kaizen só existe para crawler de navegador; o TJAL é
  HTTP puro. O conserto cobre os dois modos detectáveis; um `totais={"A":0}` vindo de um
  índice doente continua indistinguível de um zero honesto, e isso **não** foi inventado um
  detector para.
