# 2026-12-06 — TCE-SP: o orçamento do crawler não cabia no de quem o chama

## A falha da sentinela

Assinatura FFD **281** — `tcesp|timeout|desconhecido|timeout apos #ms`.
1 ocorrência, 0 regressões, sentinela de 05/12/2026 16:35 Z, versão 1.5.10, no caso
`numero` (`21197/989/25`). A mensagem inteira era `timeout apos 180000ms`: o prazo do
**executor**, sem tribunal, sem caminho, sem dono.

## Como reproduzi

O caso volta a responder hoje, e rápido:

```
$ node tests/sentinela.js tcesp
n/v   tcesp        numero                5s

$ ./bin/jur tcesp -n "21197/989/25" --json     # 4 s
{"success":true,"encontrado":true,"total":2,"parte1":"URBANIZADORA MUNICIPAL SA DE SAO JOSE DOS CAMPOS",…}

$ ./bin/jur tcesp -q "licitacao" -m 1 --json   # 3 s (2,7 s medido duas vezes)
{"success":true,"count":10,"totalResults":356803,…}
```

(O `n/v` do caso é outra coisa, antiga e conhecida: a conferência não acha número CNJ legível
no resultado de TC — vale para os TCs e o CARF desde a validação de 21/10/2026. Não é falha, e
não é esta.)

Não reproduzi o estouro — e **não precisava**, porque o defeito não estava na resposta do
portal: estava na aritmética do nosso lado, que é verificável em frio.

## A causa: **a conta, não o site**

`TCESPNavigator._comRetentativa` faz **3 tentativas**, e `requisitar` tinha prazo de
**60.000 ms** por pedido. 3 × 60 s = **180 s** — exatamente o orçamento com que a sentinela
chama o executor (`timeoutMs = 180e3`). Consequência: quando o portal trava, o executor mata o
processo **antes** de o Navigator ter chance de falar, e o que chega ao Kaizen é o
`timeout apos 180000ms` dele, classificado como `timeout` — "busca lenta nossa" — em vez de
`portal_fora`, "o portal não respondeu". Era a mesma armadilha que CARF e TCE-BA levaram na
1.5.1, TCE-PR e TJDFT na 1.5.3, TJRO na 1.5.4, TJAL na 1.5.5 e TRF4 na 1.5.8, só que aqui
disfarçada de coincidência de números.

E havia o segundo pedaço: o prazo estourado era `reject(new Error('timeout'))` — literalmente
a palavra "timeout", sem tribunal e sem caminho. Mesmo com orçamento sobrando, a falha não
dizia nada a quem lê o painel.

## O que mudou no código

- `src/TCESPNavigator.js`
  - `TIMEOUT_MS = 30000` (era 60 s embutido na chamada) e `TIMEOUT_PDF_MS = 45000` para o
    download, que é pesado e vem por redirect. Folga de 10x sobre o medido (2,7 s / 4,5 s), e
    pior caso de **~94 s** (3 × 30 s + esperas de 1,2 s e 2,4 s) — dentro dos 180 s.
  - O prazo estourado agora chega **marcado** (`timeoutDeRede`) e **com o caminho**, e
    `_comRetentativa`, depois de gastar as três tentativas, escreve
    **`TCE-SP fora do ar: /jurisprudencia/pesquisar não respondeu em 30000ms em 3 tentativas`**
    — a frase que o Kaizen classifica como `portal_fora` e que a sentinela retenta.
  - 5xx persistente na busca também passa a dizer "fora do ar" (antes: `HTTP 503 na busca do
    TCE-SP`, que soa como pedido nosso errado).
  - `esperaMs` parametrizável, só para o teste offline não gastar relógio de verdade.
  - `porta` em `requisitar`, só para o teste apontar para um servidor local.
- `tests/tcesp-portal-fora.test.js` (novo, sem rede): servidor mudo para provar que o prazo
  dispara marcado e com caminho; prazo passageiro que é repetido; prazo estourado nas três
  tentativas virando "fora do ar" + a classe `portal_fora`; 5xx persistente; **4xx que
  continua erro de contrato nosso** (o 400 de data em ISO); e um teste que trava a
  **aritmética do orçamento** — `tentativas × prazo + esperas < 180 s`, que é a regressão que
  causou a falha 281.
- `CLAUDE-TCESP.md`: seção nova com a medição, a conta e o que é e não é "fora do ar".

**O que deliberadamente não fiz:** aumentar o prazo do executor ou mexer na sentinela para o
caso "passar". O caso é o mesmo, com o mesmo mínimo; o que mudou foi o crawler caber no
orçamento e saber dizer de quem é a falha. Também não transformei 4xx em "fora do ar" — isso
seria mudar o esperado para caber no bug.

## Evidência de que voltou

Além das três execuções acima (todas verdes, 3–4 s), os testes novos **foram mutados para
confirmar que mordem**: voltando `TIMEOUT_MS` para 60.000, falham dois —
`o pior caso do crawler cabe no orcamento de 180 s do chamador` e o que trava a mensagem de
"fora do ar".

## Prints

Nada visual mudou: o TCE-SP é formulário clássico por GET, sem navegador, e nenhum seletor,
filtro ou rota foi tocado — a mudança é de prazo e de redação de erro.
`human-codegen/TCESP/` segue valendo como está.
