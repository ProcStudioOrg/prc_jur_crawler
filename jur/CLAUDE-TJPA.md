# TJPA — Tribunal de Justiça do Pará

Sistema: https://jurisprudencia.tjpa.jus.br (SPA Angular com API JSON aberta em `/bff/api/decisoes`).
O crawler **não usa browser** — fala direto com a API. É rápido, estável e cada resultado
já vem com ementa **e inteiro teor**. Flags `-v`/`--headed` são ignoradas.

## Arquitetura (src/)

| Arquivo | Papel |
|---------|-------|
| `TJPACrawler.js` | Comanda as buscas (pesquisa livre + filtros, paginação, mapeamento) |
| `TJPANavigator.js` | Cliente da API: buscar, consultar por nº, filtros, salvar .txt/.html |
| `TJPAChecker.js` | Consulta por nº de processo/acórdão + validação CNJ + auditoria de resultados |
| `TJPATestes.js` | Suíte de integração: `node src/TJPATestes.js` (`--rapido` pula I/O em disco) |

## Exemplos

```bash
# Pesquisa livre (ementa, TJPA, acórdãos+monocráticas)
./bin/jur tjpa -q "dano moral" -di "01/01/2024" -df "30/06/2024" -m 5 --json -o /tmp/tjpa.json

# Só acórdãos, buscando no inteiro teor, ordenado por julgamento mais recente
./bin/jur tjpa -q "usucapião extraordinária" --escopo inteiroTeor -t acordao -ord recentes

# Turmas Recursais dos Juizados Especiais
./bin/jur tjpa -q "consumidor" --origem turmas

# Consulta direta por número (CNJ ou nº do acórdão) — usa o TJPAChecker
./bin/jur tjpa -n "0009553-49.2007.8.14.0006"
./bin/jur tjpa -n 83002

# Baixar inteiro teor em .txt + auditar 5 resultados contra a base
./bin/jur tjpa -q "feminicídio" --fetch-inteiro-teor --output-dir ./resultados-tjpa --verificar
```

## Flags específicas

| Flag | Valores | Notas |
|------|---------|-------|
| `-n, --numero` | CNJ ou nº doc | Consulta direta; dispensa `-q`. Sai com código 1 se não encontrar |
| `--origem` | `tjpa` (default), `turmas`, `ambas` | Base de julgados |
| `-t, --tipo` | `acordao`, `monocratica`, `ambos` (default) | |
| `--escopo` | `ementa` (default), `inteiroTeor` | Onde os termos são buscados |
| `--tipo-consulta` | `free` (default), `anywords` | "Formato Livre" vs "Qualquer Palavra" |
| `-ord` | `relevancia` (default), `recentes`, `antigos` | Datas são ordenadas client-side (limite da API) |
| `-r, --relator` | nomes exatos, vírgula | Nomes canônicos vêm de `GET /bff/api/decisoes/filtros` |
| `-oj, --orgao` | ex.: `"1ª Câmara Cível Isolada"` | Órgão Julgador Colegiado |
| `--full-text` | | Inclui o inteiro teor no JSON (arquivos ficam grandes) |
| `--verificar [N]` | default 5 | Reconsulta N processos da amostra e confirma os ids |

## Operadores de pesquisa (nativos do sistema)

`OU`, `E`, `NAO` e `"expressão exata"` dentro do próprio `-q`. Ex.: `-q 'furto E veículo'`.

## Ressalvas

- **Instabilidade intermitente**: a mesma consulta pode responder em 0,5s ou 100s, e o gateway
  às vezes devolve 504. O navigator já faz retry com backoff (3s, 6s, 9s...); em lote, prefira
  horários alternativos e `-m` baixo.
- **DV CNJ do acervo legado**: processos migrados do sistema Libra (± 2007-2011) têm numeração
  convertida cujo dígito verificador **não fecha**, mas existem na base. `cnj.validar()` falso é
  aviso, não veto — confirme com `jur tjpa -n <numero>`.
- A API limita qualquer busca a **10.000 resultados** (`excedeuLimiteTecnico`) — refine com datas/filtros.
- 20 resultados por página (default); `totalPages` pode ser enorme, use `-m`.
- `sortBy` só aceita `relevancia` no servidor; `recentes`/`antigos` reordenam só o que foi coletado.
- Campos crus da API são minúsculos (`numeroprocesso`, `datajulgamento` em YYYY-MM-DD); o crawler
  já converte para o padrão do repo (`numeroProcesso`, datas DD/MM/YYYY, `uf: "PA"`).
- Permalink de qualquer decisão: `https://jurisprudencia.tjpa.jus.br/documento/<id>`
  (id interno = `9999` + nº do acórdão exibido na interface).
- Verificação de resultados: ver `skills/TJPA-VERIFICACAO.md`.

## ⚠️ "TJPA fora do ar" — quando a falha é do servidor deles

Desde a **1.5.7**, o Navigator chama pelo nome a falha que vem do lado do tribunal:

```
TJPA fora do ar: /bff/api/decisoes/buscar respondeu HTTP 400 em 3 tentativas
(erro do servidor do tribunal; a tela do portal falha igual): Falha ao buscar decisões.
Erro: Falha ao buscar decisões: Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found.
```

O Kaizen lê "fora do ar" como `portal_fora` — "não é o crawler". Antes isso subia como
`HTTP 400 for …` cru, que caía em `desconhecido`, a única classe que a sentinela **não**
retenta (falha 260 do FFD, 03/12/2026).

**O caso que originou a regra:** em 03/12/2026 o nome do índice do Elasticsearch do TJPA
ficou com o **placeholder do Spring sem resolver** no deploy deles, e nenhuma busca existe
enquanto isso durar — com qualquer filtro, em `/buscar`, `/buscar-por-numero-processo` e
`/buscar-por-numero-documento`. Medido no mesmo dia:

| medição | resultado |
|---|---|
| `curl -X POST …/buscar -d '{"pesquisaLivre":"dano moral"}'` | HTTP 400, mesma mensagem |
| idem com os headers da tela (Origin/Referer/UA do Chrome) | HTTP 400, mesma mensagem |
| a **própria tela** do portal (Chromium, "dano moral" + Pesquisar) | HTTP 400 no DevTools; a página fica **vazia, sem avisar o usuário** |
| `GET /bff/api/decisoes/filtros` | HTTP 200, 97 kB |

Layout idêntico aos prints de `human-codegen/TJPA/` — nada mudou na tela, e por isso os
prints **não** foram refeitos.

**A segunda queda, 15–16/12/2026 (falha 298 do FFD, 1.7.6):** mesma moldura, outra mensagem —
`Falha ao buscar decisões. Erro: Falha ao buscar decisões: Request execution cancelled`, em
**~0,42 s** (rápido demais para ser prazo nosso): a busca é cancelada no backend deles antes de
responder. Vale para `/buscar` e `/buscar-por-numero-processo`. Medido em 16/12 antes de editar:

| medição | resultado |
|---|---|
| `curl -X POST …/buscar -d '{"query":"dano moral"}'` | HTTP 400, `Request execution cancelled`, 0,43 s |
| idem com `{}` e com o payload **exato** que a tela manda (`origem`/`tipo` minúsculos, `size:25`) | HTTP 400, a mesma mensagem — **nenhum filtro nosso a provoca** |
| a **própria tela** (Chromium, "dano moral" + Pesquisar) | `POST /buscar` → 400 no DevTools; a página fica vazia, sem avisar |
| `GET /bff/api/decisoes/filtros` | HTTP 200, 97 kB (não toca no índice) |

🔴 **Separação medida — nem todo 4xx é "fora do ar":** 4xx costuma ser contrato, isto é,
pedido NOSSO errado, e tem de continuar aparecendo como bug nosso. Só vira `portal_fora`
com evidência de infraestrutura na mensagem do envelope (índice ausente, placeholder não
resolvido, nó do Elasticsearch fora, busca cancelada) — nenhum valor de filtro consegue
provocá-la. Um 400 por `sortBy`/relator/data inválidos sobe cru, **sem retentativa**, porque
repetir o mesmo pedido não muda a resposta; 5xx e prazo/rede repetem (3 tentativas, backoff
3 s/6 s).

**A fronteira tem forma, e ela foi medida:** o 400 de contrato desta API existe e fala outra
língua — `{"numeroprocesso":""}` responde, na mesma moldura, `… Erro: Falha ao buscar decisões:
O número de processo deve seguir o padrão CNJ` (16/12/2026). **Validação deles fala português e
nomeia o campo; falha de infraestrutura vaza a exceção do backend em inglês.** Por isso
`FALHA_INTERNA` é uma lista de exceções conhecidas (índice ausente, placeholder, nó fora,
cancelamento, prazo do cliente de busca), e **não** "qualquer mensagem dentro da moldura".
JSON malformado nem chega nela: o Spring responde o envelope padrão dele
(`{"timestamp":…,"status":400,"error":"Bad Request","path":"/bff/api/decisoes/buscar"}`).

🔴 `buscarPorDocumento` tenta as duas formas do id (`83002` e `999983002`) e engole a recusa
de **uma** delas; portal fora do ar agora **sobe**. Dizer "não encontrado" porque a base não
respondeu seria inventar ausência de julgado — o que a `jur-verificador` existe para impedir.
