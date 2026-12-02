# Padrões arquiteturais

A especificação exige pelo menos 3 padrões e 2 áreas técnicas. O CineSeat aplica 6 padrões principais e cobre **confiabilidade, desempenho e segurança**. Os resultados de cada validação estão em [docs/results.md](results.md).

| Padrão | Área | Onde é aplicado | Por quê | Validação |
|---|---|---|---|---|
| API Gateway (JWT e rate limiting) | Segurança | Serviço Gateway | Entrada única, autenticação centralizada e proteção contra abuso ([ADR-005](adr/ADR-005-gateway-auth.md)) | P3: 401, 403 e 429 corretos; só o gateway exposto |
| SAGA orquestrada | Confiabilidade | Serviço Reservas | Coordena reserva, cobrança e confirmação entre bancos separados ([ADR-002](adr/ADR-002-orchestrated-saga.md)) | Critérios 3 e 4: 1.000 compras sem inconsistência; liberação em até 1,41 s |
| Transactional Outbox | Confiabilidade | Reservas para RabbitMQ | Evita perder eventos entre o banco e o broker ([ADR-004](adr/ADR-004-outbox-polling.md)) | P1: 480 de 480 eventos publicados depois de 50 s de broker fora |
| Retry e DLQ | Confiabilidade | Notificações | Absorve falhas temporárias e isola as permanentes ([ADR-006](adr/ADR-006-retry-dlq-topology.md)) | P2: retry, DLQ depois de 3 tentativas e replay sem duplicata |
| Circuit Breaker | Confiabilidade | Chamada de Reservas para Pagamento | Evita travar a API quando Pagamento falha ([ADR-003](adr/ADR-003-sync-payment-async-events.md)) | Critério 5: 503 em 5,8 ms (p95) com o circuito aberto |
| Cache-Aside | Desempenho | Catálogo, no mapa de assentos | Absorve o pico de leitura em estreias ([ADR-007](adr/ADR-007-sse-live-seat-map.md)) | Critério 2 e E2: p95 de 7,6 ms; 99% menos leituras em Reservas |

**Padrões de apoio:**

| Padrão | Onde |
|---|---|
| Database per Service | Um banco lógico por serviço |
| API Composition | O Catálogo junta o layout com os estados de Reservas para montar o mapa |
| Idempotency Key | `Idempotency-Key` na criação da reserva; `reservation_id` na cobrança |
| Idempotent Consumer | Tabela de eventos processados em Notificações |
| Messaging Fanout | Uma fila exclusiva por instância do Catálogo, para que todas recebam as mudanças de assento |
| Server-Sent Events | O mapa muda ao vivo no navegador ([ADR-007](adr/ADR-007-sse-live-seat-map.md)) |
| Distributed Tracing | OpenTelemetry e Jaeger, com o contexto do trace atravessando o Outbox |
| Canary Release | Divisão de tráfego por peso no gateway, com rollback automático |

**Segurança no pipeline:**

- SAST (Semgrep).
- SCA, segredos e configuração (Trivy).
- Imagens assinadas com Cosign keyless, com o SBOM em CycloneDX anexado como atestado.

## Mudanças desde a proposta do Projeto 01

| Tema | Proposta | Agora | Motivo |
|---|---|---|---|
| Bloqueio do assento | Redis com TTL | Atualização condicional no PostgreSQL | O Redis pode perder o bloqueio em failover ([ADR-001](adr/ADR-001-seat-source-of-truth.md)); o E1 confirmou a escolha |
| Estado do assento | Sem dono definido | Serviço Reservas | Evita o mesmo estado em dois serviços |
| Compensação | Liberar o assento | Anular ou estornar a cobrança e depois liberar | Timeout não significa que a cobrança falhou |
| Frontend | Não mencionado | Aplicação React com mapa ao vivo por SSE e polling como reserva | A demonstração precisa mostrar o mapa mudando |
| Testes | Sem teste para Outbox, DLQ e gateway | Um teste para cada padrão, com resultados registrados | A especificação pede validação das decisões |
| Painel de administração | Fora do escopo | Painel de demonstração, só para administradores | Mostrar ao vivo o circuito abrindo, a DLQ e as falhas injetadas |

## Escopo

- **Compra:** até 4 assentos por reserva, tudo ou nada, com travamento em ordem fixa para evitar deadlock.
- **Painel de demonstração:** mostra o estado do sistema e injeta falhas; não cadastra filmes nem sessões, que vêm do seed.
- **Fora do escopo:** Kubernetes, Service Mesh, Kafka, Event Sourcing, WebSocket e cadastro de filmes pela interface.
