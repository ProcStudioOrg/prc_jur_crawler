# jur_crawler — jurisprudência dos tribunais brasileiros

<!-- MANDATORY-BLOCK:START (same text in every repository; reading it is mandatory) -->
## RATIONAL -> THE WORK COMES LINEAR, AGENTS or STRAIGHT PROMPTS FROM USER
< HARD GATE : IMPORTANT >

Work will come from LINEAR or AGENTS, or cards or directly from user prompts. This will be the rational of the work. If it's directly from user, no need to create new cards or issues. This is straight prompt from user. What you will need to do only is follow the git rules and additionaly ALWAYS save the rational at ./agents/rationals this will help during review and other users to understand the rules of the business, this will include the first prompts in witch the rational will be clear and the decisions made along with the original session. This will be the guidelines for code review follow the business rules prompted directly by the user.

< /HARD GATE >

## FFD, MF and SSH
Reading this section is mandatory.

**FFD - Full Fucker Dashboard**: the system that manages all the others. It is where ProcStudio is connected to the important business metrics, where Google and YouTube are connected, where the content is created. Practically everything that is needed lives here. Every computer (macmini, macbook, debian, debian2) needs practically unlimited access to the FFD. It lives on a home NAS server.

**MF - MasterFucker**: the user's personal clone, which manages Google, email, passwords, tokens and API keys. Anything you need in order to execute, you can ask it and it can answer. Need a Google login? It solves it. Need a specific screenshot? Need a search? It holds the SERPAI and Perplexity keys.

**SSH**: every machine needs access to every other one, to share resources. The macMini disk is full? Move it to debian2. debian2 is out of memory? Move it to debian. ProcStudio needs CI? Move it to debian. There are also h1 and h2 (see MasterFucker), which are our servers: H1 is the one that runs the code review, for example.

## Mandatory reading
- `CLAUDE-GIT.md` -> git rules, the same in every repository.
- `CLAUDE-LINEAR-ISSUES.md` -> Linear cards, the same in every repository.
- `agents/Reviewer_Agent.md` -> what the code review of this repository checks.
- `agents/Merger_Agent.md` -> how a reviewed PR gets merged.
<!-- MANDATORY-BLOCK:END -->

## Tarefas no terminal (piloto)

Leia [CLAUDE-TAREFAS.md](CLAUDE-TAREFAS.md) para usar `./agents/backlog` e consultar o histórico PRC. O Linear continua oficial até o corte coordenado; não execute as duas filas em paralelo.

## Repo facts
- Repository: `ProcStudioOrg/prc_jur_crawler`
- Base branch (`<base>`): `main`
- Promotion branch (`<promotion>`): none
- Linear team: `PRC`
- Stack: Node >= 22 (CommonJS), npm, Playwright (Chromium), SQLite outbox, Docker + nginx on h2.
- Install: `cd jur && npm ci && npx playwright install chromium`
- Validation:
    - cd jur && npm test   (unit, no network)
    - cd jur && npm run test:browser
    - cd jur && node sync-plugin.js --check   (generated plugin mirror is in sync)
    - Do NOT run `npm run smoke`, `npm run sentinela` or `npm run test:<court>`: they hit the real courts. Judge them from the PR's own evidence.
- Deploy: Manual immutable release to h2 (`infra/deploy-h2.sh`). `agente-fixer` pushes to `main` and deploys by itself.
- Merger deploys: no
- Rationales: `agents/rationals/` (one file per piece of work: `<YYYY-MM-DD>-<slug>.md`)

CLI + Skills para buscar jurisprudência nos tribunais brasileiros, construída com Playwright. Feito para ser usado por agentes de IA: cada busca é verificável contra a base
oficial do tribunal, e cada tribunal tem o mapeamento humano da sua navegação versionado.


## Instalar como plugin do Claude Code
TODO

## Skills
`jur-improve-user-prompt`: Pedido vago → plano de busca (tribunal, query, objetivo, período)
`jur-browser`: Roteia o tribunal, refina, executa, baixa inteiro teor, analisa
`jur-verificador`: Confirma que cada julgado citado existe na base oficial (anti-alucinação)
`jur-fixer`: Conserta crawler quebrado comparando a tela atual com os prints do mapeamento
`jur-codegen`: Mapeia um tribunal novo e monta o crawler

## Usar a CLI

```bash
cd jur
npm install
npx playwright install chromium

./bin/jur trf4 -q "Direito Previdenciario" -di "01/01/2024" -df "31/12/2024"
./bin/jur tjgo -q '"auxílio-acidente"' -m 2 --json
./bin/jur <comando> --help
```

Checkers que consultam o DataJud (CNJ) usam a chave pública de `jur/src/datajudKey.js`. Quando o
CNJ rotaciona a chave (401 "api key has been invalidated"), o processo busca a atual em
<https://datajud-wiki.cnj.jus.br/api-publica/acesso/> (no máximo uma vez a cada 10 min, só em
memória) e repete a consulta uma vez. `DATAJUD_API_KEY` sobrescreve a chave e desliga essa
renovação; a opção `apiKey` de um checker também.

## Versão Web: Rodar em container (com browser, API, MCP e interface)

Ambiente fechado: Node 22, Chromium travado pelo `package-lock` e todas as dependências
dentro da imagem. Funciona igual em macOS, Linux e Windows/WSL.

    cd infra && docker compose up -d --build

Configure primeiro as variáveis de SSO e cofre conforme [integração ProcStudio](docs/procstudio-llm.md).
Abra `http://localhost:3000` e entre com a conta ProcStudio. A interface usa cookie HttpOnly;
REST/MCP usam chaves pessoais geradas em Configurações → Integrações. Dados, resultados,
conversas e credenciais são isolados por emissor, usuário e equipe. A API revalida a identidade
no Rails e falha fechada se ele estiver indisponível.

Configurações → IA permite Anthropic, OpenAI, OpenRouter, Gemini e endpoints HTTPS públicos
compatíveis com OpenAI Chat Completions. As chaves são criptografadas no servidor; não ficam
no localStorage nem voltam nas respostas. Não existe chave de LLM global ou bypass de login
na aplicação de produção. `criarApp` é roteador interno para testes; iniciar produção usa `criarAplicacao`.

Saúde, OpenAPI e documentação são públicas. Mantenha a porta Docker em loopback atrás do
proxy HTTPS. A documentação da API fica em `http://localhost:3000/docs`.

A mesma API serve três clientes:

O painel opcional **Navegadores** mostra vagas globais e posição na fila, acompanha a
tela e permite intervenção humana em CAPTCHA de STJ/TJSP. Padrão: três vagas,
acompanhamento desligado. Consulte [operação e testes](docs/navegadores.md).

| Superfície | Endereço |
|---|---|
| REST | `http://localhost:3000/api/v1` |
| MCP | `http://localhost:3000/mcp` (`claude mcp add --transport http jur http://localhost:3000/mcp --header "Authorization: Bearer SUA_CHAVE"`) |
| Interface | `http://localhost:3000` |

Exemplo de busca por REST:

    curl -X POST localhost:3000/api/v1/buscas \
      -H "Authorization: Bearer SUA_CHAVE" \
      -H 'content-type: application/json' \
      -d '{"tribunal":"trf4","query":"auxilio-acidente","dataInicio":"01/01/2024"}'

Parâmetros opcionais da busca: `dataInicio`, `dataFim`, `dataPubInicio`, `dataPubFim`, `relator`, `juizados` (true/false). `GET /api/v1/tribunais` traz `capacidades` dizendo o que cada tribunal aceita.

Ressalvas do container estão em [`infra/README.md`](infra/README.md) — em especial `trf3`
(exige Chrome proprietário) e `crps` (exige login Gov.br, que valida dispositivo).


## Estrutura

```
prc_jur_crawler/
├── .claude-plugin/marketplace.json   catálogo do marketplace
├── plugins/jur-tribunais/            plugin empacotado (skills espelhadas de jur/skills/)
└── jur/                              o crawler
    ├── CLAUDE.md                     roteamento: qual tribunal / qual doc
    ├── CLAUDE-CODEGEN.md             como mapear um tribunal novo (doc-mestre)
    ├── CLAUDE-<TRIBUNAL>.md          flags e ressalvas de cada tribunal
    ├── bin/jur                       a CLI
    ├── src/                          crawlers, navigators, checkers
    ├── cobertura/                    catálogo interno + lista humana de falhas
    ├── human-codegen/                mapeamento humano da navegação + prints
    ├── skills/                       fonte das skills
    ├── tests/                        smoke recorrente + testes
    └── resultados/                   outputs de busca
```

## Manutenção

### Kaizen (falhas, sentinela e relatos)

Captura de falha, conferência de filtros, sentinela diária e botão Relatar: [`docs/kaizen.md`](docs/kaizen.md).

### Ambiente local sem ProcStudio

`cd jur && npm run dev:local` inicia uma conta de desenvolvimento em
`http://127.0.0.1:4317`; `JUR_CONCORRENCIA=5` ajusta as vagas. A entrada `jur/dev/local.js`
usa a aplicação real e oferece pesquisa direta sem chave LLM. Dados em `.local/jur/`;
o chat exige chave própria. Esse diretório de código é excluído do Docker de produção.
Veja [operação e testes](docs/ambiente-local.md). Não substituir a autenticação do
entrypoint de produção por esse emissor local.

### Comandos de manutenção

```bash
cd jur
npm run docs              # regenera CLAUDE-FALHAS.md e os INDEX.md
npm run smoke             # detecta novas falhas externas
node sync-plugin.js       # espelha jur/skills/ no plugin
```

O `smoke` é o que detecta mudança de site antes do usuário — foi ele que apontou que o TRF2
migrou a jurisprudência de `juris.trf2.jus.br` para o módulo do e-Proc.

## Como isso se sustenta

Três invariantes, e nenhuma é decorativa:

1. **Nada é citado sem verificação.** Todo julgado que entra numa resposta passou por
   consulta por número na base oficial. Ementa é citada do texto retornado, nunca de memória.
2. **Todo tribunal tem seus prints.** É o que permite descobrir *o que* mudou quando o site
   muda. Print desatualizado = conserto às cegas.
3. **As falhas humanas são geradas, não duplicadas.** `cobertura/CLAUDE-FALHAS.md`
   deriva do catálogo interno; ausência da lista significa caminho operacional.

## Fontes

- Planilha de cobertura Digesto (sistema processual por tribunal/instância) — `jur/cobertura/base/`
- [brpl20/tribunais_brasileiros](https://github.com/brpl20/tribunais_brasileiros) — URLs de
  consulta processual e screenshots, vendorizado em `jur/cobertura/base/tribunais-brasileiros/`
