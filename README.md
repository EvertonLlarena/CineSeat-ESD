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

**Ferramentas:** Claude Code (modelo Claude Opus 5.5), usado no VS Code durante o Projeto 02. 

**Onde atuou:**

| Parte | O que o Claude Code fez |
|---|---|
| Análise | Revisou a proposta do Projeto 01 em relação à especificação, quanto a qualidade, viabilidade e complexidade |
| Documentação | Redigiu os diagramas C4, os ADRs, a stack, os padrões e o plano de testes |
| Código | Gerou o monorepo, os esqueletos dos 5 serviços, o Dockerfile, o Docker Compose, a configuração de monitoramento e o pipeline de CI |
| Testes | Escreveu os testes automatizados e o `smoke.sh`, executou o ambiente e corrigiu as falhas apontadas pelo CI |
| Git | Executou os commits e os pushes, depois da autorização da equipe |

**Como foi orientada:** a IA recebeu a especificação do professor, a proposta da equipe e o repositório. A equipe pediu primeiro uma revisão crítica da proposta, e a IA só alterou arquivos depois que o plano foi aprovado. 

**Fluxo de trabalho:** A IA sugeriu a divisão por frentes, e a equipe a confirmou. O autor de cada commit é o integrante responsável pela tarefa. Os 15 commits iniciais foram autorizados em lote, com a informação de que cada integrante havia revisado a sua parte. 

**Avaliação honesta:**

- **O que funcionou:**
  - A revisão apontou lacunas que viraram decisões documentadas: o Redis não garantia a venda única, o estado do assento não tinha dono, um timeout no pagamento não prova que a cobrança falhou, faltava frontend e alguns padrões não tinham teste. As mudanças estão em [docs/patterns.md](docs/patterns.md).
  - Depois das correções abaixo, lint, testes, Docker Compose, Semgrep e Trivy passaram no CI.
- **O que precisou ser corrigido:** a primeira versão foi verificada sem Docker, e dois defeitos só apareceram na primeira execução real do ambiente. Ambos foram corrigidos pela IA, depois de autorizados:
  - O `smoke.sh` abortava enquanto o Prometheus ainda não tinha descoberto os serviços.
  - O Trivy reprovou a imagem por 10 vulnerabilidades altas, vindas de gerenciadores de pacotes que os serviços não usam. A solução foi removê-los da imagem final, sem silenciar alertas.
- **O que foi descartado:**
  - Nenhum artefato gerado foi rejeitado por inteiro: a equipe aprovou o plano e seguiu as recomendações da IA.
  - Do que estava previsto na proposta, saiu o bloqueio de assentos no Redis.
  - Entre as alternativas analisadas, ficaram de fora CDC com Debezium, Kubernetes, Service Mesh, Kafka, Event Sourcing e WebSocket.
  - Canary e Blue-Green foram sugeridos como opcionais e não foram adotados nesta etapa.
- **Limitações:**
  - Os serviços ainda são esqueletos, então as decisões de arquitetura e os critérios de sucesso, também propostos ou revisados com a IA, só serão validados no Projeto 03.
  - Os commits intermediários não foram testados um a um, apenas o resultado final.

## Cronograma

| Entrega | Data | Situação |
|---|---|---|
| Projeto 01: grupo e tema | 09/10/2026 | Entregue |
| Projeto 02: documentação inicial | 06/11/2026 | Entregue |
| Projeto 03: sistema, testes e documentação final | 11/12/2026 | Em andamento |
