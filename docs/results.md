# Resultados dos testes

Execução do [plano de testes](test-plan.md) no Projeto 03. Os números são medidas reais de uma única máquina, incluindo os resultados negativos, e não valem como capacidade de produção: o sistema, o k6 e as ferramentas de observação disputam os mesmos recursos.

## Ambiente

| Item | Valor |
|---|---|
| Máquina | AMD Ryzen 7 7735HS (8 núcleos, 16 threads), Windows 11 com WSL 2 |
| Memória disponível para os contêineres | 6,6 GiB (limite padrão do WSL 2) |
| Sistema | Ubuntu 26.04 LTS no WSL 2, kernel 6.18 |
| Docker | Docker Desktop 29.7.2, Compose 5.4.0 |
| k6 | `grafana/k6:2.4.0`, rodando como contêiner na rede do Compose |
| Código | commit `b9dedb2` mais os scripts desta fase |
| Data | 02/12/2026 |

**Perfil de carga:** o gateway sobe com `RATE_LIMIT_MAX=1000000` nos testes de carga, para que nenhuma requisição seja barrada pelo rate limiting. Uma resposta 429 invalidaria a execução, como manda o plano. O limite real é testado à parte no P3.

**Isolamento entre execuções:** cada cenário começa com `reset_data` (`tests/lib/common.sh`), que libera os 360 assentos do seed e apaga reservas, cobranças e eventos processados. Os usuários são mantidos.

**Usuários:** a senha usa scrypt, que é lento de propósito. Por isso, o `setup()` do k6 cria os usuários em lotes de 10 em paralelo, e cada usuário é reutilizado por várias VUs, cada uma com a sua `Idempotency-Key`. Para a API, cada VU faz uma tentativa independente.

**Testes automatizados no mesmo commit:** 39 testes unitários passaram. Dos 70 testes de integração, 69 passaram na primeira execução; o do publicador do Outbox estourou o tempo uma vez, com o RabbitMQ recém-iniciado, e passou nas três repetições seguintes e na nova execução completa (70 de 70). O smoke test passou.

## Resumo

| # | Critério | Cenário | Resultado | Passou? |
|---|---|---|---|---|
| 1 | 0 vendas duplicadas | 1.000 tentativas simultâneas no mesmo assento, 3 réplicas | 1 sucesso, 999 respostas 409, 0 erros; 1 reserva no banco | Sim |
| 2 | p95 < 300 ms no mapa | 200 VUs por 5 min, com 1 compra por segundo | p95 de 7,6 ms com cache e 12,7 ms sem cache | Sim |
| E2 | Quanto o cache ajuda | Mesma carga, com e sem cache | Acerto de 98,9%; leituras em Reservas caem de 48.936 para 448 (-99%) | — |
| 6 | Idempotência | 50 reenvios simultâneos e 50 pagamentos simultâneos | 1 reserva e 1 cobrança | Sim |

## Critério 1: 0 vendas duplicadas

**Script:** `tests/load/criterion1-same-seat.sh` (k6: `criterion1-same-seat.js`).

**Cenário:** 3 réplicas de Reservas atrás do gateway. 1.000 VUs, 200 usuários, cada VU com a sua `Idempotency-Key`, pedem o assento E6 da sessão 3 no mesmo instante, logo depois do `setup()`.

| Medida | Resultado |
|---|---|
| Respostas 201 | 1 |
| Respostas 409 | 999 |
| Outras respostas (inclusive 5xx) | 0 |
| Reservas no banco para o assento | 1, e o assento está `HELD` por ela |
| Tentativas por réplica | 346, 327 e 327; a vencedora foi a primeira |
| Latência das tentativas | p50 de 1,60 s, p95 de 2,28 s, máximo de 2,35 s |

O cenário rodou duas vezes, com o mesmo resultado; na primeira, as réplicas receberam 480, 223 e 296 tentativas. A tabela mostra a segunda.

**Leitura:** a atualização condicional do ADR-001 decide a disputa no Postgres, então o número de réplicas não muda o resultado. A latência alta vem da rajada: 1.000 conexões abertas no mesmo instante contra um único gateway, todas disputando a mesma linha.

## Critério 2 e experimento E2: mapa de assentos

**Script:** `tests/load/criterion2-seat-map.sh` (k6: `criterion2-seat-map.js`).

**Cenário:** 200 VUs leem o mapa de uma sessão sorteada, com pausa de 0,5 a 1,5 s entre leituras, como uma página que se atualiza. Ao mesmo tempo, 1 compra por segundo (reserva e pagamento) em assentos diferentes, e cada uma invalida o mapa em cache. Duração de 5 minutos, rodada com `CACHE_ENABLED=true` e depois com `CACHE_ENABLED=false`.

| Medida | Com cache | Sem cache |
|---|---|---|
| Leituras do mapa | 59.544 | 59.526 |
| Leituras com sucesso | 100% | 100% |
| p50 / p95 / p99 no k6 | 3,7 / 7,6 / 15,0 ms | 6,9 / 12,7 / 20,4 ms |
| Máximo no k6 | 779 ms | 832 ms |
| p95 no Catálogo (Prometheus) | 4,8 ms | 8,5 ms |
| Acerto do cache | 98,9% | — |
| Leituras de estado que chegaram a Reservas | 448 | 48.936 |
| Compras confirmadas durante a carga | 301 | 301 |

**Leitura:** o critério passa com folga nas duas configurações, porque cerca de 200 leituras por segundo cabem bem num Catálogo e num Reservas locais. O cache quase dobra a velocidade do mapa, mas o ganho principal é outro: tira 99% das leituras de Reservas, que é o serviço que decide a venda. Sem cache, cada leitura do mapa vira uma consulta em Reservas.

## Critério 6: idempotência

**Script:** `tests/load/criterion6-idempotency.sh` (k6: `criterion6-idempotency.js`).

**Cenário:** 3 réplicas de Reservas. 50 VUs enviam ao mesmo tempo o mesmo pedido de reserva (mesmo usuário, mesmos assentos, mesma `Idempotency-Key`). 15 s depois, 50 VUs pagam essa reserva ao mesmo tempo.

| Medida | Resultado |
|---|---|
| Reenvios | 1 resposta 201 e 49 respostas 200 com a mesma reserva |
| Reservas com a chave no banco | 1 |
| Pagamentos simultâneos | 31 respostas 200 (confirmada) e 19 respostas 202 (cobrança em andamento) |
| Cobranças no banco de Pagamento | 1, `APPROVED` |
| Estado final da reserva | `CONFIRMED` |

**Leitura:** a reserva é protegida pela chave única `(user_id, idempotency_key)`, e o pagamento pela transição condicional de `HELD` para `PAYMENT_PENDING`: só um pedido consegue fazer a cobrança, e os demais recebem o estado atual.

## Painel do Grafana

O painel **CineSeat** é provisionado automaticamente em http://localhost:3030 (pasta CineSeat), lendo o Prometheus:

| Painel | Métrica |
|---|---|
| Latência p95 por rota, com a linha de 300 ms | `http_request_duration_seconds` |
| Requisições por status | `http_request_duration_seconds_count` |
| Reservas por resultado | `reservations_total` |
| Acerto do cache do mapa | `seatmap_requests_total` |
| Estado do Circuit Breaker | `circuit_breaker_state` |
| Eventos pendentes no Outbox | `outbox_pending` |
| Filas de retry e DLQ | `rabbitmq_detailed_queue_messages_ready`, do plugin Prometheus do RabbitMQ |
| Clientes SSE | `sse_clients` |
| Atraso na liberação (p95), com a linha de 5 s | `seat_release_delay_seconds` |
| Pagamentos, chamadas ao pagamento e notificações por resultado | `payments_total`, `payment_calls_total`, `notifications_total` |

Para isso, o Prometheus passou a coletar as filas do RabbitMQ (`rabbitmq:15692`), e o datasource ganhou o `uid` fixo `prometheus`. O provisionamento recria o datasource a cada início, para que um Grafana já existente também receba esse `uid`.

## Como reproduzir

Com o Docker e o `python3` instalados, a partir da raiz do repositório:

```bash
docker compose up --build --detach --wait
./tests/load/criterion1-same-seat.sh
./tests/load/criterion2-seat-map.sh            # cerca de 12 min: com e sem cache
./tests/load/criterion6-idempotency.sh
```

Cada script sobe o ambiente no perfil de que precisa (réplicas, cache, prazos), apaga os dados de teste e confere o resultado no banco, nas métricas ou no Mailpit. O resumo do k6 fica em `tests/results/`, que não é versionado. Para usar outro projeto do Compose, defina `COMPOSE_PROJECT_NAME`.

**Atenção:** os scripts apagam reservas e cobranças. Não os rode num ambiente com dados que precisam ser mantidos.

## Limitações

- **Uma única máquina:** carga, sistema e observação disputam CPU e memória. As latências servem para comparar cenários entre si, não para prever produção.
- **Rede local:** sem latência de rede real entre os serviços.
- **Carga do critério 2:** com a pausa entre leituras, 200 VUs geram cerca de 200 leituras por segundo. É uma carga de navegação realista, mas não mostra o ponto de saturação.
