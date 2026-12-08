# CineSeat

Sistema distribuído de reserva e venda de ingressos de cinema, com garantia de que cada assento é vendido uma única vez.

Projeto Final de **Engenharia de Sistemas Distribuídos 2026.2** (UFPB).

> **Status:** Projeto 03. Os cinco serviços, a aplicação web e o painel de demonstração estão implementados e testados. Os seis critérios de sucesso foram medidos, e os resultados, inclusive os negativos, estão em [docs/results.md](docs/results.md).

## Equipe

- Antonio Augusto Dantas Neto
- Deivily Breno Silva Carneiro
- Everton Emanuel Llarena da Silva
- Kaique Bezerra Santos
- Lucas Gabriel Fontes da Silva

Responsabilidades de cada um em [docs/team.md](docs/team.md).

## Problema

Em estreias de grandes filmes, muitos clientes disputam as mesmas poltronas ao mesmo tempo. Sem coordenação, o sistema pode vender o mesmo assento duas vezes, e uma falha no pagamento pode deixar poltronas presas sem comprador. O CineSeat garante que cada assento seja vendido uma única vez e que reservas abandonadas ou com pagamento falho sejam desfeitas automaticamente.

## Solução

**Fluxo principal:**

1. O cliente escolhe a sessão e vê o mapa de assentos, que muda ao vivo quando outra pessoa reserva.
2. Reserva até 4 assentos, com 5 minutos para pagar.
3. Paga. O pagamento é simulado, com falhas injetadas.
4. Recebe a confirmação por e-mail.

| Serviço | Responsabilidade |
|---|---|
| Gateway | Entrada única: cadastro e login, JWT, rate limiting, proxy, rotas de administração, divisão de tráfego para canary e a aplicação web |
| Catálogo | Filmes e sessões; mapa de assentos com cache e atualização ao vivo por Server-Sent Events |
| Reservas | Dono do estado dos assentos; orquestra a SAGA de reserva, pagamento e confirmação; publica eventos pelo Outbox |
| Pagamento | Cobrança simulada e idempotente, com injeção de falhas |
| Notificações | E-mails de confirmação e cancelamento, com retry, DLQ e reprocessamento |

**Visão geral da arquitetura** (o detalhe está nos [diagramas C4](docs/architecture/c4.md)):

```mermaid
flowchart LR
    browser["Navegador<br/>(aplicação web)"] -->|HTTPS, JWT| gateway["Gateway"]
    gateway --> catalog["Catálogo"]
    gateway --> reservations["Reservas"]
    catalog -->|estado dos assentos| reservations
    reservations -->|HTTP, timeout e<br/>Circuit Breaker| payment["Pagamento"]
    reservations -->|Outbox| rabbit[("RabbitMQ")]
    rabbit --> notifications["Notificações"]
    rabbit -->|fanout| catalog
    catalog -.->|SSE| browser
    notifications --> mailpit["Mailpit"]
    gateway --- redis[("Redis")]
    catalog --- redis
    catalog --- postgres[("PostgreSQL<br/>(um banco por serviço)")]
    reservations --- postgres
    payment --- postgres
    notifications --- postgres
    gateway --- postgres
```

## Padrões arquiteturais

- **API Gateway** com autenticação JWT e rate limiting
- **SAGA orquestrada**, com compensação: anular a cobrança e liberar o assento
- **Transactional Outbox** para publicar eventos sem perda
- **Retry com filas de atraso e DLQ** nas notificações
- **Circuit Breaker** na chamada ao serviço de pagamento
- **Cache-Aside** (Redis) no mapa de assentos

Áreas técnicas cobertas: confiabilidade, desempenho e segurança. Padrões de apoio, como Messaging Fanout, API Composition, consumidor idempotente, tracing distribuído e canary release, e as mudanças desde a proposta estão em [docs/patterns.md](docs/patterns.md).

## Tecnologias

TypeScript e Node.js 22 com Fastify, PostgreSQL (um banco lógico por serviço), Redis, RabbitMQ, React com Vite, Docker Compose, GitHub Actions (Semgrep, Trivy e imagens assinadas com Cosign), k6, Prometheus, Grafana, OpenTelemetry e Jaeger. Justificativas em [docs/stack.md](docs/stack.md).

## Critérios de sucesso e resultados

| # | Critério | Resultado medido | Passou? |
|---|---|---|---|
| 1 | 0 assentos vendidos em duplicidade com 1.000 tentativas concorrentes no mesmo assento | 1 sucesso e 999 respostas 409, com 3 réplicas; 1 reserva no banco | Sim |
| 2 | p95 abaixo de 300 ms no mapa de assentos com 200 usuários virtuais | p95 de 7,6 ms com cache e 12,7 ms sem cache | Sim |
| 3 | 100% das reservas compensadas com 30% de falhas no pagamento | 1.000 compras com recusas, erros, réplica morta e timeouts: 0 inconsistências entre os bancos | Sim |
| 4 | Assentos não pagos liberados em até 5 s após o prazo | Máximo de 1,41 s em 300 reservas abandonadas | Sim |
| 5 | Com o pagamento fora do ar, o Circuit Breaker abre e a API responde em menos de 1 s | 503 em 5,8 ms (p95) com o circuito aberto; fecha sozinho. Com tráfego baixo, o circuito não abre | Sim, com ressalva |
| 6 | Reenviar a mesma requisição não cria reservas nem cobranças duplicadas | 50 reenvios e 50 pagamentos simultâneos: 1 reserva e 1 cobrança | Sim |

Também foram testados:

- a perda zero de eventos com o broker fora do ar (P1);
- retry e DLQ (P2);
- as proteções do gateway (P3);
- o experimento E1, com três estratégias de travamento, que encontrou e corrigiu um defeito de prazo;
- o tracing, as imagens assinadas e o canary.

Detalhes, hardware e limitações em [docs/results.md](docs/results.md). Os trade-offs estão em [docs/tradeoffs.md](docs/tradeoffs.md).

## Como executar

Requer Docker com Docker Compose.

```bash
docker compose up --build --detach --wait
./scripts/smoke.sh
```

| Endereço | O que é | Acesso |
|---|---|---|
| http://localhost:3000 | Aplicação web | Cadastre um usuário na própria página |
| http://localhost:3000/admin | Painel de demonstração: circuito, Outbox, DLQ e injeção de falhas | `admin@cineseat.local` / `cineseat-admin` |
| http://localhost:8025 | Mailpit: os e-mails enviados | — |
| http://localhost:3030 | Grafana, com o painel CineSeat | `admin` / `cineseat` |
| http://localhost:16686 | Jaeger: traces | — |
| http://localhost:9090 | Prometheus | — |
| http://localhost:15672 | RabbitMQ | `cineseat` / `cineseat` |

As senhas padrão servem apenas para desenvolvimento local. Para trocá-las, copie `.env.example` para `.env`. Reiniciar o gateway invalida os tokens, porque as chaves são geradas a cada início.

**Variações:**

| Comando | O que faz |
|---|---|
| `docker compose up --detach --wait --scale reservations=3` | Sobe 3 réplicas de Reservas |
| `SEAT_LOCK_STRATEGY=redis docker compose up --detach --wait` | Troca a estratégia de travamento (`conditional`, `for_update` ou `redis`) |
| `RESERVATIONS_CANARY_URL=http://reservations-canary:3002 CANARY_WEIGHT=20 docker compose --profile canary up --detach --wait` | Manda 20% do tráfego de Reservas para uma segunda versão |
| `docker compose down --volumes` | Para tudo e apaga os dados |

As imagens dos serviços também são publicadas no GHCR a cada atualização da `main`, assinadas e com SBOM. Para verificá-las, use `./scripts/verify-images.sh`.

## Testes

| Nível | Comando | O que cobre |
|---|---|---|
| Unitários | `npm ci && npm run lint && npm test` | Contratos, seed, autenticação, senha, cliente de pagamento e componentes da web (39 testes) |
| Integração | `npm run test:infra:up && npm run test:int` | Os serviços contra PostgreSQL, Redis e RabbitMQ reais (88 testes) |
| Ponta a ponta | `./scripts/smoke.sh`, com o ambiente no ar | Cadastro, compra, mapa, e-mail e métricas, pelo gateway |
| Carga e resiliência | Scripts em `tests/load/` e `tests/resilience/` | Os 6 critérios, P1 a P3, E1 e canary |

Os testes de carga e resiliência apagam os dados de teste. Rode-os num ambiente sem dados que precisem ser mantidos. Como reproduzir cada um está em [docs/results.md](docs/results.md).

O CI (GitHub Actions) roda em todo PR e em todo push para a `main`: lint, build e testes unitários, testes de integração, smoke test no Compose, Semgrep e Trivy. Na `main`, depois de todos passarem, publica as imagens.

## Documentação

- [Diagramas C4 (níveis 1 e 2)](docs/architecture/c4.md)
- ADRs:
  - [001: fonte da verdade do assento](docs/adr/ADR-001-seat-source-of-truth.md)
  - [002: SAGA orquestrada](docs/adr/ADR-002-orchestrated-saga.md)
  - [003: pagamento síncrono e eventos assíncronos](docs/adr/ADR-003-sync-payment-async-events.md)
  - [004: Outbox por polling](docs/adr/ADR-004-outbox-polling.md)
  - [005: autenticação e proteção no gateway](docs/adr/ADR-005-gateway-auth.md)
  - [006: retry e DLQ](docs/adr/ADR-006-retry-dlq-topology.md)
  - [007: mapa ao vivo com SSE](docs/adr/ADR-007-sse-live-seat-map.md)
- [Stack e justificativas](docs/stack.md)
- [Padrões arquiteturais](docs/patterns.md)
- [Trade-offs](docs/tradeoffs.md)
- [Plano de testes](docs/test-plan.md) e [resultados](docs/results.md)
- [Divisão de responsabilidades](docs/team.md)
- [Roteiro da apresentação](docs/presentation.md)

## Ferramentas de IA utilizadas

**Ferramenta:** Claude Code, com o modelo Claude Opus 5.5, nos Projetos 02 e 03.
- **Projeto 02:** usado no VS Code.
- **Projeto 03:** usado no aplicativo desktop do Claude, na aba Code. As Fases 1 a 3 rodaram numa máquina Linux, e as Fases 4 a 6 num Windows com WSL (Ubuntu).

A IA executou Git, npm, Docker Compose, k6 (em contêiner), Semgrep, Trivy, `actionlint` e `shellcheck`. O painel de navegador do aplicativo foi usado para abrir os PRs e ler os logs do CI.

### Onde atuou

**Projeto 02 (documentação inicial):**

| Parte | O que o Claude Code fez |
|---|---|
| Análise | Revisou a proposta do Projeto 01 em relação à especificação, quanto a qualidade, viabilidade e complexidade |
| Documentação | Redigiu os diagramas C4, os ADRs, a stack, os padrões e o plano de testes |
| Código | Gerou o monorepo, os esqueletos dos 5 serviços, o Dockerfile, o Docker Compose, a configuração de monitoramento e o pipeline de CI |
| Testes | Escreveu os testes automatizados e o `smoke.sh`, executou o ambiente e corrigiu as falhas apontadas pelo CI |
| Git | Executou os commits e os pushes, depois da autorização da equipe |

**Projeto 03 (sistema, testes e documentação final):**

| Fase | O que o Claude Code fez |
|---|---|
| 1 a 3 | Implementou os serviços, o frontend e os testes de integração. Rodou o ambiente e testou a aplicação no navegador com Playwright |
| 4 | Escreveu os scripts do k6 e de resiliência, a verificação da invariante da SAGA e o painel do Grafana. Rodou todos os testes e redigiu [docs/results.md](docs/results.md) |
| 5 | Implementou as três estratégias de travamento do E1, o tracing, a publicação assinada das imagens e o canary. Rodou os benchmarks |
| 6 | Redigiu os ADRs, o C4, a stack, os padrões, os trade-offs, o roteiro da apresentação e o README. Esta seção ficou de fora |
| Todas | Montou os commits por autor, fez os pushes, abriu os PRs e avançou a `main`, sempre depois da autorização da equipe |

### Como foi orientada

- **Plano antes do código:** a IA propôs um plano do Projeto 03 em seis fases, com responsáveis e uma ordem de cortes. Nenhum arquivo mudou antes de a equipe aprovar o plano.
- **Regras fixas:**
  - nenhum commit, push, PR ou avanço da `main` sem autorização explícita;
  - um autor por commit: o integrante dono da frente;
  - antes de cada lote, a tabela de commits apresentada à equipe, com os arquivos, a mensagem e o responsável de cada um.
- **Commits validados um a um:** cada lote foi montado antes num clone isolado, e cada commit intermediário compila e passa nos testes unitários. Isso corrige a limitação registrada no Projeto 02, quando só o resultado final era testado.
- **Decisões que ficaram com a equipe:**
  - o plano e os diferenciais a implementar;
  - cada lote de commits, cada push e cada avanço da `main`;
  - a primeira publicação de imagens no GHCR, que é pública;
  - a divisão de frentes entre os integrantes;
  - os cortes de escopo para caber no prazo da disciplina;
  - a prioridade de manter a solução simples e verificável, sem abstrações desnecessárias.

**Revisão pela equipe:** antes de autorizar cada lote, o integrante responsável pela frente revisava a tabela de commits, lia os diffs dos arquivos alterados e conferia a aderência aos requisitos e aos ADRs. Quando necessário, o ambiente e os testes eram executados localmente para validar o comportamento, e a equipe pedia ajustes na organização dos commits, na documentação ou na implementação antes do push.

### Avaliação honesta

- **O que funcionou:**
  - Os testes que a IA escreveu e rodou encontraram defeitos reais do sistema:
    - **Prazo do assento** ([ADR-001](docs/adr/ADR-001-seat-source-of-truth.md)): o assento vencia até 1 ms antes da reserva. O E1 encontrou o defeito, que foi corrigido e ganhou um teste de regressão.
    - **Testes intermitentes:** o do relay do Outbox esperava um tempo fixo pela fila; o primeiro teste do cliente de pagamento falhava em cerca de 1 de cada 7 rodadas, por um timeout de 200 ms. Depois da correção, este passou 30 vezes seguidas.
    - **Publicação no GHCR:** a imagem do Catálogo falhou uma vez de forma transitória. Agora o CI repete o push e publica no máximo 2 imagens por vez.
  - Resultados que contrariaram a expectativa entraram nos ADRs como ressalvas, sem ser escondidos: o Circuit Breaker não abre com tráfego baixo, e no meio-aberto só passa uma chamada de teste por vez ([ADR-003](docs/adr/ADR-003-sync-payment-async-events.md)).
  - **Ganho prático para a equipe:** a IA acelerou significativamente a escrita de código repetitivo (estrutura do monorepo, Dockerfiles, pipelines de CI e scripts de carga), permitiu iterar rápido sobre cenários de falha e resiliência e ajudou na revisão crítica da arquitetura e na documentação estruturada dos trade-offs.
- **O que precisou ser corrigido:** a IA errou e corrigiu, antes dos commits:
  - **Critério 5:** a primeira versão do teste pagava em sequência e nunca abria o circuito. O teste passou a usar rajadas, e o resultado virou uma das ressalvas do ADR-003.
  - **Critério 3:** na primeira versão, o `docker kill` não interrompia nenhuma cobrança. Numa execução seguinte, apareceram 503 inesperados, causados pelo meio-aberto herdado de uma rodada anterior.
  - **Critério 6:** o helper do k6 mandava `content-type: application/json` sem corpo, e o Fastify recusava a requisição.
  - **OpenTelemetry:** a instalação misturou as linhas 2.x e 3.x do SDK, o que desligava as instrumentações em silêncio. O problema foi diagnosticado com uma reprodução mínima.
  - **E1:** uma verificação de sobreposição dava falso positivo e foi trocada por uma auditoria por trigger.
  - **Teste P3:** acusou o Postgres e o Redis como expostos, porque o `docker compose port` responde `:0` para portas não publicadas.
  - **Grafana:** fixar o `uid` do datasource derrubava um Grafana já existente.
  - **Supply chain:** a primeira versão do workflow foi bloqueada pelo Semgrep do próprio CI. A IA redesenhou a publicação como um job do CI, em vez de silenciar o alerta.
  - **Ajustes apontados pela equipe:** em alguns momentos, a IA sugeriu escopo ou complexidade acima do necessário para os critérios avaliados. A equipe também precisou corrigir a atribuição de arquivos por autor antes da montagem dos lotes de commits.
- **O que foi descartado:**
  - Propostas de refatorações amplas sem impacto direto nos requisitos da disciplina e adições de infraestrutura fora do plano aprovado foram descartadas. Nas entregas aceitas, a estrutura geral proposta foi mantida, com ajustes pontuais.
  - Ficaram fora do escopo: Kubernetes, Service Mesh, Kafka, Event Sourcing e WebSocket, substituído por SSE ([ADR-007](docs/adr/ADR-007-sse-live-seat-map.md)).
- **Limitações:**
  - Os números de carga e resiliência vêm de uma única máquina, que rodava ao mesmo tempo o sistema e o k6.
  - As Fases 1 a 3 e as Fases 4 a 6 rodaram em máquinas diferentes.
  - O custo do tracing na latência não foi medido.
  - Um teste de SSE do Catálogo falhou uma vez e não se repetiu, sem causa identificada.
  - A IA escreveu a maior parte do código e dos testes. A revisão humana de cada commit foi declarada pela equipe a cada lote, e a IA não tem como verificar a profundidade dessa revisão.
  - **Aprendizado e domínio da equipe:** delegar a escrita inicial à IA reduziu a prática manual em tarefas operacionais e de boilerplate (como sintaxe de workflows de CI e configuração de ferramentas), mas liberou tempo para focar no entendimento de arquitetura distribuída, invariantes de consistência, observabilidade e análise de trade-offs. Para a apresentação, cada integrante estudou os fluxos, os ADRs e os resultados dos testes da sua frente, garantindo domínio técnico para explicar as decisões e responder perguntas sem depender da ferramenta.

## Cronograma

| Entrega | Data | Situação |
|---|---|---|
| Projeto 01: grupo e tema | 09/10/2026 | Entregue |
| Projeto 02: documentação inicial | 06/11/2026 | Entregue |
| Projeto 03: sistema, testes e documentação final | 11/12/2026 | Entregue |
