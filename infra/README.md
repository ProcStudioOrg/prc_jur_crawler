# infra — imagem e execução do `jur`

## Imagem

`node:22-slim` + `playwright install --with-deps chromium`. Firefox e webkit não são
instalados: nenhum crawler do repo os usa.

`TMPDIR=/cache` existe por causa do STF — `STFNavigator.js:43` cacheia o cookie
`aws-waf-token` em `os.tmpdir()`, e ele vale ~4 dias. Sem volume em `/cache`, todo
recreate refaz o desafio do WAF.

Build nativo arm64 (host Apple Silicon), sem emulação — `docker image inspect jur:dev`
confirma `"Architecture": "arm64"`. Não foi preciso cair para `--platform=linux/amd64`.

Imagem final: **2.25 GB em disco** (`docker system df -v`, coluna SIZE/UNIQUE SIZE —
esse é o número que importa, quanto a imagem ocupa de fato no host). `docker images`
mostra a mesma coisa arredondada. Existe também um "content size" de **567 MB** que
aparece em `docker image inspect`/`docker images` em algumas versões do Docker Desktop:
esse número é a soma dos **blobs de camada comprimidos** (o que seria transferido num
`push`/`pull`), não o espaço em disco depois de descompactado — **não usar esse valor
para comparar com estimativas de tamanho de imagem**: o custo real de disco é o de
2.25 GB acima, não os 567 MB do content size.
Medido em 22/08/2026, depois da exclusão de `jur/human-codegen/**/*.png` (ver abaixo).
Antes dessa exclusão a imagem tinha 2.53 GB em disco.

A maior parte do peso é o próprio `--with-deps` (libs de sistema do Debian que o
Chromium do Playwright precisa: X11, Mesa, NSS, fontconfig, etc.) — sozinho esse layer
pesa **1.37 GB**, contra bem menos do Chromium/Chrome-headless-shell/ffmpeg baixados
pelo `playwright install` (~195 MB comprimidos na rede, mais expandidos em disco).
Reduzir mais isso exigiria trocar de estratégia — instalar só o subconjunto mínimo de
libs em vez de `--with-deps`, ou partir de `mcr.microsoft.com/playwright` (que já as
inclui de forma mais enxuta) — o que é decisão de arquitetura de base de imagem, fora
do escopo desta task.

### Dois defeitos do Dockerfile descobertos ao vivo (e corrigidos nesta task)

O rascunho original do Step 1 tinha dois problemas que só apareceram ao rodar os
comandos dos Steps 4 e 5 — nenhum dos dois é sandbox de Chromium, são bugs comuns de
imagem Node rodando como usuário não-root:

1. **`EACCES` ao gravar resultado.** Todo comando do `jur` grava por padrão em
   `resultados/results-<tribunal>.json`, caminho relativo ao `WORKDIR` (`/app`). O
   Dockerfile original só criava e dava `chown` em `/dados/resultados`, um caminho que
   nada no código usa — `/app` continuava dono de `root` do `COPY jur/ ./`, e o
   `USER node` seguinte apanhava `EACCES: permission denied, mkdir '/app/resultados'`
   no primeiro comando (Step 4, `tcepe`). Corrigido criando e dando `chown` também em
   `/app/resultados` (mantendo `/dados/resultados` reservado para quando a Task 13
   montar um volume externo).

2. **Chromium instalado num HOME que o runtime não usa.** `npx playwright install`
   roda como `root` (antes do `USER node`), e sem `PLAYWRIGHT_BROWSERS_PATH` fixo ele
   grava em `/root/.cache/ms-playwright`. Depois do `USER node`, `HOME` vira
   `/home/node` e o `chromium.launch()` procura o browser em
   `/home/node/.cache/ms-playwright` — que não existe. Erro observado no Step 5:
   `browserType.launch: Executable doesn't exist at
   /home/node/.cache/ms-playwright/chromium_headless_shell-1234/chrome-linux/headless_shell`.
   Corrigido fixando `ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright` antes do install e
   dando `chown -R node:node /ms-playwright` na mesma camada — install-time e run-time
   passam a apontar para o mesmo lugar.

Sem essas duas correções, o Step 4 (sem browser) e o Step 5 (com browser) falhavam por
permissão/path, não por causa do container recusar rodar Chromium — por isso vale
registrar como problema de imagem, não de sandbox.

## Sandbox do Chromium

Escada testada em 22/08/2026, nesta ordem:

| Nível | Como | Resultado |
|---|---|---|
| 1 — usuário não-root, seccomp padrão | `docker run jur:dev` | **Passou.** `tcu -q "licitacao" -m 1 --json` devolveu `{"success":true,"count":20,...}`. Mesma contagem (20) rodando o mesmo comando fora do container (`cd jur && node bin/jur tcu -q "licitacao" -m 1 --json`), confirmando que não foi coincidência de rede. |
| 2 — perfil seccomp da Playwright | `--security-opt seccomp=infra/chrome-seccomp.json` | Não testado — Step 5 passou no nível 1, então os Steps 6/7 do plano foram pulados (instrução explícita do brief: "Se passar, pule os Steps 6 e 7"). |
| 3 — `--no-sandbox` | `-e JUR_BROWSER_ARGS="--no-sandbox --disable-dev-shm-usage"` | Não testado, pelo mesmo motivo. `BaseCrawler.js` **não foi alterado** — o hook de `JUR_BROWSER_ARGS` do Step 7 não foi implementado porque nunca foi necessário. |

**Nível em uso: 1 (usuário não-root `node`, seccomp padrão do Docker Desktop, sem
flags extras).** Motivo: o Chromium do Playwright sobe headless dentro do container
sem nenhuma barreira adicional — nem perfil seccomp customizado nem `--no-sandbox`
foram necessários. O sandbox nativo do Chromium permanece ligado.

## Tribunais não suportados em container

- **`trf3`** — `TRF3Crawler.js:10` passa `useSystemChrome: true`, que vira `channel: 'chrome'`
  e exige o Google Chrome proprietário, ausente da imagem. Já estava `instavel`.
- **`crps`** — exige login Gov.br com validação de dispositivo; container é, por definição,
  dispositivo desconhecido. Ver `CLAUDE-CRPS.md`.

## Exposição na rede — `JUR_BIND` e a porta publicada

**Default: o serviço só responde em loopback**, e as rotas de API exigem chave.

`POST /api/v1/chat` gasta a chave da Anthropic do operador (Opus 5, `max_tokens: 64000`),
e `POST /api/v1/buscas` enfileira crawl real contra os portais dos tribunais usando o IP
dele. Publicado em `0.0.0.0` sem nada na frente, quem alcança a porta enfileira jobs,
lê o acervo de resultados já baixado e gasta o dinheiro do operador no chat. Isso foi
**medido** na revisão final: com `ports: "3000:3000"` o serviço respondia da LAN em
`http://192.168.0.78:3000`.

⚠️ **Um turno de chat não morre junto com a conexão.** Desde a mudança de continuidade,
fechar o navegador (ou perder a rede) **não** aborta a chamada à Anthropic nem cancela as
buscas daquela conversa: o turno vai até o fim, é persistido, e reabrir a conversa
reconecta ao que já chegou (`GET /api/v1/conversas/{id}/stream`). Foi uma troca
deliberada — buscas de jurisprudência levam minutos, e perder o crawl custa mais que
terminar a chamada. Operacionalmente isso significa que **um POST que ninguém está mais
ouvindo continua gastando a chave**, limitado pelo teto de passos do turno
(`MAX_ITERACOES` em `servidor/llm.js`). Vale só quando há onde voltar: sem `conversaId`
(persistência desligada) a política antiga continua valendo, e a desconexão aborta.
Os turnos vivos ficam **em memória** — reiniciar o container mata todos.

Duas travas de exposição, em camadas diferentes:

| Onde | Variável / linha | Default | O que controla |
|---|---|---|---|
| Processo Node | `JUR_BIND` | `127.0.0.1` | em qual endereço o `servidor.listen()` escuta |
| Docker | `ports:` no `compose.yml` | `127.0.0.1:3000:3000` | em qual interface do **host** a porta é publicada |

No `compose.yml` o `JUR_BIND` vale `0.0.0.0` **de propósito**: dentro do container o
processo precisa escutar em todas as interfaces para o Docker conseguir encaminhar a
porta. Quem limita a exposição ali é o prefixo `127.0.0.1:` do `ports`.

**Para expor de propósito** (ex.: outro computador da casa vai usar a interface), mude
as duas pontas conscientemente:

    # docker: publica na LAN
    ports:
      - "3000:3000"          # ou "192.168.0.78:3000:3000" para uma interface só

    # fora do container:
    JUR_BIND=0.0.0.0 node jur/servidor/index.js

Antes de fazer isso, configure SSO e HTTPS conforme a seção seguinte. A porta 3000 local deve continuar limitada ao loopback.

## Autenticação ProcStudio e chaves pessoais

A aplicação exige login ProcStudio e um cofre configurado. Veja [configuração, armazenamento
e ordem de publicação](../docs/procstudio-llm.md). Configure as variáveis do Compose a partir
de `infra/.env.example` em um arquivo privado, fora do Git. O Compose recusa variáveis ausentes.

A interface usa sessão HttpOnly, SameSite=Lax e Secure em HTTPS. Mutações exigem Origin exato.
Scripts e MCP usam Bearer pessoal; o servidor armazena somente hash dessas chaves.
O Rails valida usuário/equipe a cada requisição. Streams são revalidados a cada 30 segundos.
As chaves dos provedores são criptografadas com AES-256-GCM e vinculadas ao proprietário.

Não existe modo público `JUR_EXIGIR_CHAVE=0` nem `ANTHROPIC_API_KEY` global nesta aplicação.
A porta 3000 continua em loopback atrás do proxy HTTPS. Não use `down -v` para atualizar.

## Comandos

    docker build -f infra/Dockerfile -t jur:dev .
    docker run --rm jur:dev node bin/jur tcu -q "licitacao" -m 1 --json
# Navegadores assistidos

O pool global respeita `JUR_CONCORRENCIA` (padrão 3), em uma única instância da aplicação.

## Tetos de admissão da fila

A fila recusa com **HTTP 429 + `Retry-After`** (e o chat avisa o modelo para esperar)
quando um destes tetos é atingido. `0` desliga o teto correspondente.

| Variável | Padrão | O que limita |
|---|---|---|
| `JUR_ATIVAS_POR_CONTA` | `12` | buscas enfileiradas + rodando de uma mesma conta (uma pergunta do chat nos 9 TJs do Nordeste cria 9) |
| `JUR_FILA_GLOBAL` | `30` | jobs aguardando vaga no pool local, somando todas as contas (~15 min de espera com 3 vagas) |
| `JUR_BUSCAS_POR_HORA` | `60` | admissões por conta em janela deslizante de uma hora |

Os valores foram escolhidos para o h2 (3 vagas, 2 GiB) e para o custo dos navegadores
remotos; o envelope medido sob carga sintética ainda não existe (ver BRU-87).
O Docker inclui Xvfb para STJ com janela e usa `init: true` para gerir os processos
filhos. Ao executar a imagem diretamente com seu comando padrão, use `docker run
--init --shm-size=1g ...`; sem init, `xvfb-run` pode bloquear a partida como PID 1.
O diretório de sockets X11 é preparado na imagem para o usuário não-root.
Não há porta VNC/CDP exposta. Browserbase é
opcional via `BROWSERBASE_API_KEY`/`BROWSERBASE_PROJECT_ID`; só é usado por opção da conta.
Veja [configuração, privacidade e validação](../docs/navegadores.md).

## Kaizen: falhas, sentinela e relatos

Como funciona de ponta a ponta: [`docs/kaizen.md`](../docs/kaizen.md). Todas as envs abaixo
são repassadas pelo `compose.yml`; nenhuma é obrigatória, e sem elas o servidor funciona
como antes (a captura de falha local continua, mas nada sai do servidor).

| Env | O que faz | Padrão | Sem ela |
|---|---|---|---|
| `KAIZEN_WEBHOOK_URL` | Base dos webhooks do FFD (`https://ffd.belzinhos.com.br/api/webhooks`); recebe `/jur-diagnostico`, `/user-issues` e `/jur-processos` | vazio | Outbox desligada: nada é guardado nem enviado, a captura é apagada |
| `KAIZEN_WEBHOOK_TOKEN` | Endpoint key `jurcrawler` do FFD (sources `jur-diagnostico,user-issues,jur-processos`), no cabeçalho `x-webhook-token` | vazio | Outbox desligada (URL ou token vazio basta): nada é guardado nem enviado, a captura é apagada |
| `KAIZEN_ALVOS_BUSCA` | `1` manda também os números das buscas de usuário ao banco de processos (`/jur-processos`); a sentinela manda sempre | `0` | Só a sentinela alimenta o banco de processos |
| `KAIZEN_SALT` | Sal do `usuario_hash` = SHA256(`usuario_id` + sal). `openssl rand -base64 32` | vazio | `usuario_hash` vai `null` |
| `LINEAR_API_KEY` | Chave de API do Linear para o card do botão Relatar | vazio | Relato não vira card: vai só ao FFD. Sem Linear e sem outbox ligada, o botão Relatar some |
| `LINEAR_TEAM_ID` | Id do time BRU (BrunoDev) | vazio | Idem |
| `JUR_SENTINELA` | `1` liga a sentinela diária (04:00 de São Paulo) | `0` | Sem sentinela |
| `JUR_SENTINELA_MAX_REMOTO` | Teto de sessões remotas (pagas) por rodada | `6` | Usa o padrão |
| `JUR_SENTINELA_PRAZO_MIN` | Prazo total da rodada, em minutos | `180` | Usa o padrão |

`JUR_FALHA_DIR` e `JUR_CAPTURA` também existem, mas são **internas**: o executor as define para
o processo filho de cada busca (onde gravar a captura e se ela vale para aquela busca). Não as
configure no `.env`.

O container de validação pré-troca (o teste de `/api/v1/saude` antes do `ln -sfn`) roda com
`-e KAIZEN_WEBHOOK_URL= -e JUR_SENTINELA=0 -e LINEAR_API_KEY=`: ele compartilha `.env` e
volumes com a produção e não pode mandar falha nem abrir card, nem rodar a sentinela.

## DataJud (CNJ)

| Env | O que faz | Padrão |
|---|---|---|
| `DATAJUD_API_KEY` | Fixa a chave pública da API do DataJud usada pelos checkers (`--datajud`). Com ela, a renovação automática fica desligada | vazio: chave publicada no commit, renovada sozinha |

Sem a env, um 401 do DataJud faz o processo buscar a chave atual na
[wiki do CNJ](https://datajud-wiki.cnj.jus.br/api-publica/acesso/) (no máximo uma vez a cada
10 min, só em memória) e repetir a consulta uma vez. Ver `jur/src/datajudKey.js`. O
`compose.yml` não repassa essa env: para fixar a chave no container, acrescente-a lá.

## Conexão ProcStudio (saldo compartilhado)

Fluxo e estados de erro em [`docs/procstudio-llm.md`](../docs/procstudio-llm.md). Todas as envs são
repassadas pelo `compose.yml`; sem `PROCSTUDIO_LLM_API_KEY` a conexão não existe e o resto funciona como antes.

| Env | O que faz | Padrão |
|---|---|---|
| `PROCSTUDIO_LLM_API_KEY` | Chave do provedor do operador (OpenRouter) | vazio (sem conexão ProcStudio) |
| `PROCSTUDIO_LLM_ENDPOINT` | URL base compatível com OpenAI | `https://openrouter.ai/api/v1` |
| `PROCSTUDIO_LLM_MODELO` | ID do modelo enviado ao provedor | `z-ai/glm-5.3-flash` |
| `PROCSTUDIO_LLM_MODELO_CATALOGO` | ID do modelo no catálogo de preços do Rails | `glm-5.3-flash` |
| `PROCSTUDIO_LLM_UPSTREAM` | Provedor fixado no OpenRouter, sem fallback | `z-ai` |
| `PROCSTUDIO_LLM_ROTULO` | Nome mostrado na interface | `GLM-5.3 Flash` |

`PROCSTUDIO_LLM_UPSTREAM` aceita valor **vazio de propósito** (não fixar provedor): o `compose.yml`
usa `${PROCSTUDIO_LLM_UPSTREAM-z-ai}`, sem `:`, então variável ausente vira `z-ai` e
`PROCSTUDIO_LLM_UPSTREAM=` no `infra/.env` continua vazia. Nas demais, vazio volta ao padrão.
Publique o PR do Rails (`service_access/ai_balance` e `ai_usage`) antes de ligar a chave, e confira
no Rails o preço de `glm-5.3-flash`. O container de validação pré-troca roda com
`-e PROCSTUDIO_LLM_API_KEY=` para não gastar a chave nem cobrar o time. O motivo que pesa é
outro: ele compartilha `.env` e volumes com a produção, e com a chave o varredor de cobrança do
boot dele zeraria o `em_voo` e reenviaria os recibos que a produção ainda está registrando.

## Releases em produção

Use `JUR_IMAGE=jur:<commit>` no `infra/.env` privado de cada release para manter a
imagem anterior disponível. `JUR_MEM_LIMIT` controla o teto de RAM do container
(padrão `2g`), independentemente de `JUR_CONCORRENCIA`. Ajuste os dois conforme o
servidor; aumentar vagas não aumenta automaticamente a memória disponível.

Antes de trocar `current`, construa e valide a nova imagem com dados separados,
guarde a release anterior em `.previous-release` e faça backup dos volumes. Suba
com `docker compose -p jur ... up -d --no-build`. O rollback usa a imagem anterior
já construída, sem apagar volumes. As credenciais e a chave do cofre são preservadas
entre releases. O acesso de deploy atual está em `AGENTS.md`.

`infra/deploy-h2.sh <sha7> <versão>` faz tudo isso. O `.env` da release nova é o da anterior
com `JUR_IMAGE` trocado; variável nova entra por `~/apps/prc_jur_crawler/env.extra` no H2
(`KEY=valor` por linha, `chmod 600`): o script acrescenta só as chaves que o `.env` ainda não
tem e guarda o arquivo dentro da release como `env.extra.applied`. O container de validação
(`jurpre`) roda sempre com `PROCSTUDIO_LLM_API_KEY` vazia.

Toda release leva versão nova em `jur/package.json` (regra em [`CHANGELOG.md`](../CHANGELOG.md)).
Com `USAGE_WEBHOOK_URL` no `infra/.env`, o primeiro boot de cada versão+revisão manda
`{"service":"jurcrawler","event":"deploy","version":...,"revision":...}` ao FFD; restart
da mesma release não repete o aviso (marcador em `/dados/.ultimo-deploy-avisado`). O log
do container mostra `aviso de deploy: enviado|repetido|falhou`.
