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
| 3 | 100% compensado | 1.000 compras com 30% de recusas, erros do provedor, réplica morta e timeouts | 561 confirmadas, todas com cobrança aprovada; 439 desfeitas; 0 presas; invariante limpa nas 4 rodadas | Sim |
| 4 | Liberação em até 5 s | 300 reservas abandonadas, 3 réplicas | p95 de 1,08 s, máximo de 1,41 s; 300 de 300 em até 5 s | Sim |
| 5 | Circuit Breaker | Pagamento parado e depois lento | Abre após 10 falhas; 503 com p95 de 5,8 ms; mapa inalterado; fecha sozinho. **Não abre com tráfego baixo** | Sim, com ressalva |
| 6 | Idempotência | 50 reenvios simultâneos e 50 pagamentos simultâneos | 1 reserva e 1 cobrança | Sim |
| P1 | Outbox | RabbitMQ parado por 50 s durante as compras | 106 compras confirmadas com o broker fora; 480 eventos publicados depois; 240 de 240 e-mails | Sim |
| P2 | Retry e DLQ | Falha temporária e permanente do e-mail | Entrega após retry; DLQ após 3 tentativas; replay sem e-mail duplicado | Sim |
| P3 | Gateway | Tokens inválidos, rajadas e portas expostas | 401 e 403 corretos; 429 por usuário e por IP; só o gateway publicado | Sim |
| E1 | Estratégia de travamento | Atualização condicional, `SELECT FOR UPDATE` e lock no Redis, com a mesma carga | As três corretas; o lock no Redis teve a maior vazão (cerca de 20% acima). O experimento achou e corrigiu um defeito de prazo em Reservas | — |
| Tracing | Tracing distribuído | Uma compra pelo gateway | Um único trace com 28 spans nos 5 serviços, atravessando o RabbitMQ pelo Outbox | Sim |
| Supply chain | Imagens assinadas com SBOM | Job `publish` do CI na `main` | 5 imagens publicadas no GHCR, cada uma com assinatura e SBOM verificados; a do catalog precisou de uma segunda tentativa | Sim |
| Canary | Canary com rollback | 20% do tráfego numa segunda versão de Reservas, saudável e depois com 30% de erros | Saudável: peso mantido. Com defeito: peso zerado em 10 s, 4 requisições falharam | Sim |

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

## Critério 3: 100% compensado

**Scripts:** `tests/resilience/criterion3-saga.sh`, que roda as compras com `tests/load/purchases.js`, e `tests/resilience/saga-invariant.sh`, que confere os dois bancos.

**Cenário:** 3 réplicas de Reservas, `HOLD_SECONDS=30`, 1.000 compras em 4 rodadas de 250, a 10 por segundo, cada uma num assento diferente. O seed tem 360 assentos, então os dados são apagados entre as rodadas. Em todas, o pagamento recusa 30% das cobranças. Cada rodada começa com as réplicas reiniciadas, para nenhuma herdar o estado do Circuit Breaker da anterior. Ao fim de cada rodada, o script espera a SAGA resolver todas as reservas e confere a invariante:

- nenhuma reserva `CONFIRMED` sem cobrança `APPROVED`;
- nenhuma cobrança `APPROVED` sem reserva `CONFIRMED`;
- nenhuma reserva presa em `HELD` ou `PAYMENT_PENDING` depois do prazo;
- assentos coerentes com as reservas: `SOLD` só para `CONFIRMED`, `HELD` só para reservas em aberto.

| Rodada | O que acontece | Respostas do pagamento | Estado final |
|---|---|---|---|
| 1 | Só recusas | 171 aprovadas (200), 79 recusadas (402) | 171 confirmadas, 79 liberadas por recusa |
| 2 | Recusas e 10% de erros do provedor | 156 aprovadas, 65 recusadas, 29 sem resposta (202) | 156 confirmadas, 65 liberadas por recusa, 29 anuladas e liberadas |
| 3 | Recusas, cobrança de 1 s e `docker kill` da réplica com mais cobranças aos 8 s, religada aos 18 s | 184 aprovadas, 62 recusadas, 4 interrompidas pelo kill (5xx do gateway) | 187 confirmadas, 63 liberadas por recusa: as 4 interrompidas foram resolvidas pelas outras réplicas (3 aprovadas, 1 recusada) |
| 4 | Recusas e, dos 5 aos 13 s, cobrança de 2,5 s (timeout de 2 s) | 21 aprovadas, 15 recusadas, 40 sem resposta, 174 com circuito aberto (503) | 47 confirmadas, 29 liberadas por recusa, 174 vencidas e liberadas |
| **Total** | | | **561 confirmadas, 236 recusadas, 29 anuladas, 174 vencidas** |

Nas 4 rodadas, as 7 verificações da invariante passaram, e as cobranças aprovadas somam exatamente as 561 reservas confirmadas.

**Leitura:**

- **Rodada 2:** o erro do provedor deixa a cobrança sem resposta. A reserva fica em `PAYMENT_PENDING` e, depois do prazo de 60 s, a varredura consulta o pagamento, não encontra a cobrança, anula e libera.
- **Rodada 3:** as cobranças interrompidas pelo kill ficaram em `PAYMENT_PENDING` sem dono, e as réplicas sobreviventes as resolveram pela varredura com lease: o pagamento tinha aprovado 3 delas, que foram confirmadas, e recusado 1, que foi liberada.
- **Rodada 4:** é o caso ambíguo do ADR-002. Das 40 cobranças sem resposta, 26 tinham sido aprovadas pelo pagamento depois do timeout e foram confirmadas pela varredura, e as outras 14 terminaram recusadas. O circuito abriu, e as 174 reservas recusadas com 503 voltaram ao estado anterior e venceram depois de 30 s.

**Observação:** numa execução anterior, sem o reinício das réplicas entre as rodadas, uma réplica herdou o circuito em meio-aberto da rodada 4 da execução de antes. No meio-aberto, o `opossum` deixa passar uma única chamada de teste por vez; com a cobrança de 1 s, os pedidos simultâneos que chegaram à mesma réplica durante esse teste receberam 503. Todas essas reservas foram compensadas, mas o efeito entra no critério 5.

## Critério 4: liberação em até 5 s

**Script:** `tests/resilience/criterion4-release.sh`.

**Cenário:** 3 réplicas de Reservas com `HOLD_SECONDS=10`. 300 reservas de um assento cada, criadas a 30 por segundo e abandonadas sem pagamento.

| Medida | Resultado |
|---|---|
| Reservas liberadas por prazo | 300 de 300 |
| Atraso entre o prazo e a liberação (banco) | p50 de 0,45 s, p95 de 1,08 s, máximo de 1,41 s |
| Liberações em até 5 s (histograma `seat_release_delay_seconds`, somado nas 3 réplicas) | 300 de 300 |
| Assentos livres depois | 360 de 360 |

**Leitura:** a varredura roda a cada 1 s, então o atraso esperado é de até cerca de 1 s mais o tempo da transação. As 3 réplicas varrem ao mesmo tempo, e a atualização condicional garante que cada reserva seja liberada uma única vez. O mapa de assentos já mostra uma reserva vencida como livre antes da varredura, porque a consulta compara o prazo com a hora atual.

## Critério 5: Circuit Breaker

**Script:** `tests/resilience/criterion5-breaker.sh`.

**Cenário:** 1 réplica de Reservas, porque cada réplica tem o seu próprio breaker. Configuração padrão: timeout de 2 s; abre com 50% de falhas em 10 s, com no mínimo 10 chamadas; tenta de novo depois de 15 s. Duas falhas, uma de cada vez: o pagamento parado (`docker compose stop payment`) e o pagamento lento (latência de 3.000 ms injetada, acima do timeout).

| Medida | Pagamento parado | Pagamento lento |
|---|---|---|
| 6 pagamentos em sequência, de um único usuário | 6 respostas 202 de 2,0 s cada; o circuito **continua fechado** | — |
| Rajada de 10 pagamentos simultâneos | 10 respostas 202 (timeout) | 10 respostas 202 (timeout) |
| Rajada seguinte | 10 respostas 503 em até 25 ms | 10 respostas 503 em até 37 ms |
| 20 pagamentos com o circuito aberto | 20 respostas 503, p95 de 5,8 ms, máximo de 6 ms | 20 respostas 503, p95 de 7,1 ms, máximo de 9 ms |
| p95 do mapa de assentos (linha de base: 5,9 ms) | 6,7 ms | 4,8 ms |
| Meio-aberto e recuperação | Pagamento de teste aprovado (200), circuito fechado | Pagamento de teste aprovado (200), circuito fechado |

Depois do teste, a invariante da SAGA passou: as 16 cobranças sem resposta do pagamento parado foram anuladas e as reservas liberadas; as 10 cobranças lentas, que o pagamento aprovou depois do timeout, foram confirmadas pela varredura; as 60 reservas recusadas com 503 voltaram ao estado anterior e venceram.

**Resultado negativo:** com tráfego baixo, o circuito não abre. Cada chamada que falha leva os 2 s do timeout, então um usuário sozinho faz no máximo 5 chamadas na janela de 10 s, abaixo do mínimo de 10. Nesse caso, cada pagamento espera 2 s e recebe 202, e a varredura resolve a cobrança depois. O sistema continua correto, mas o usuário não recebe a resposta rápida do critério. A calibração desse mínimo fica para o ADR-003.

**Outra observação, do critério 3:** no meio-aberto, só uma chamada de teste passa por vez. Se o pagamento estiver lento, os pedidos simultâneos que chegam à réplica durante esse teste recebem 503, mesmo sem nenhuma falha nova. Também é um ponto para o ADR-003.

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

## P1: RabbitMQ fora do ar durante as compras

**Script:** `tests/resilience/p1-broker-down.sh`.

**Cenário:** 2 réplicas de Reservas. 240 compras a 2 por segundo. Aos 20 s, `docker compose stop rabbitmq`; 50 s depois, `docker compose start rabbitmq`.

| Medida | Resultado |
|---|---|
| Compras durante a carga | 240 reservas e 240 pagamentos aprovados (200), sem erro |
| Compras confirmadas com o broker fora | 106 |
| Eventos pendentes no Outbox no fim da queda | 218 |
| Eventos publicados depois da volta | 480 de 480 |
| E-mails de confirmação enviados | 240 de 240, um por compra |

**Leitura:** o Outbox desacopla a venda da mensageria (ADR-004). Com o broker fora, as compras continuam e os eventos esperam no banco; quando ele volta, o publicador esvazia a fila e as notificações chegam sem perda e sem duplicata.

## P2: retry e DLQ

**Script:** `tests/resilience/p2-dlq.sh`.

**Cenário:** falha injetada no envio de e-mail (`failureRate`). Para o teste durar segundos, os atrasos de retry foram encurtados para 2, 4 e 8 s; o padrão é 5 s, 30 s e 2 min, e a topologia é a mesma.

| Caso | Resultado |
|---|---|
| A. Falha temporária | A primeira tentativa falhou e foi para a fila de retry; com o envio de volta, o e-mail chegou uma vez, e a DLQ ficou vazia |
| B. Falha permanente | 3 retries e depois a DLQ, com o cabeçalho `x-last-error: injected e-mail failure` e `x-attempt: 3`; nenhum e-mail enviado |
| B. Reprocessamento | Com o envio de volta, `POST /admin/dlq/replay` reprocessou 1 mensagem, e o e-mail chegou |
| B. Entrega duplicada | A mesma mensagem publicada de novo foi descartada (`notifications_total{result="duplicate"}`); continuou havendo um único e-mail |

## P3: gateway

**Script:** `tests/resilience/p3-gateway.sh`. Recria o gateway com limite de 20 requisições por minuto e tokens de 10 s, e restaura os padrões no fim.

| Verificação | Resultado |
|---|---|
| Sem token: criar reserva, listar reservas, rota de admin | 401, 401, 401 |
| Payload alterado para `role: admin` (rota de admin e de usuário) | 401, 401 |
| Assinatura alterada | 401 |
| Token sem assinatura (`alg: none`) | 401 |
| Token de usuário numa rota de admin | 403 |
| Token válido | 200 |
| Token depois de vencer | 401 |
| 25 requisições de um usuário, limite 20 | 20 respostas 200 e 5 respostas 429 |
| 25 requisições anônimas do mesmo IP | 429 depois do limite do IP, com `Retry-After` |
| Portas de Catálogo, Reservas, Pagamento, Notificações, Postgres, Redis e AMQP no host | Nenhuma publicada; só o gateway responde |

Para testar o token vencido, o Compose passou a repassar `ACCESS_TOKEN_TTL_SECONDS` ao gateway (padrão de 3.600 s, sem mudança de comportamento).

## E1: estratégias de travamento do assento

**Scripts:** `tests/load/e1-lock-strategies.sh` (k6: `criterion1-same-seat.js` e `e1-contention.js`). Reservas escolhe a estratégia por `SEAT_LOCK_STRATEGY`:

- **`conditional` (padrão, ADR-001):** um único `UPDATE` com a condição de disponibilidade decide.
- **`for_update`:** `SELECT ... FOR UPDATE` na linha do assento, checagem na aplicação e depois o `UPDATE`.
- **`redis`:** um lock por assento no Redis (`SET NX PX`, na ordem fixa dos assentos), tomado antes da transação e liberado depois. Dentro do lock, o `UPDATE` não tem condição, então o lock é a única proteção. Um assento com lock ocupado recebe 409 na hora, sem esperar.

**Cenários:** 3 réplicas de Reservas.

- **Disputa extrema:** 1.000 tentativas simultâneas no mesmo assento (o critério 1).
- **Disputa contínua:** 100 VUs por 60 s pedindo pares de assentos vizinhos numa área de 20 assentos, com reservas de 2 s, para que os assentos voltem à disputa o tempo todo.

**Correção:** durante a disputa contínua, um trigger de teste grava o horário real (`clock_timestamp()`) de cada troca de dono de um assento. A verificação acusa qualquer troca que aconteceu antes do prazo do dono anterior.

| Estratégia | Disputa extrema | Disputa contínua: vazão | p95 / p99 | Trocas de dono | Trocas antes do prazo |
|---|---|---|---|---|---|
| `conditional` | 1 vence, 999 recebem 409; p95 de 2,64 s | 640 req/s | 221 / 279 ms | 538 | 0 |
| `for_update` | 1 vence, 999 recebem 409; p95 de 2,57 s | 682 req/s | 205 / 256 ms | 548 | 0 |
| `redis` | 1 vence, 999 recebem 409; p95 de 2,12 s | 774 req/s | 188 / 234 ms | 534 | 0 |

A tabela mostra a última execução. A vazão da disputa contínua nas três execuções foi:

| Estratégia | 1ª | 2ª | 3ª |
|---|---|---|---|
| `conditional` | 583 req/s | 622 req/s | 640 req/s |
| `for_update` | 504 req/s | 653 req/s | 682 req/s |
| `redis` | 632 req/s | 763 req/s | 774 req/s |

**Leitura:**

- **Correção:** as três estratégias garantiram um único dono por assento em todos os cenários.
- **Vazão:** o lock no Redis ficou à frente nas três execuções, porque recusa a disputa antes de abrir uma transação no Postgres. Entre `conditional` e `for_update` não há diferença consistente: a ordem mudou entre as execuções.
- **Disputa extrema:** a latência é dominada pelas 1.000 conexões abertas ao mesmo tempo, e a diferença entre as estratégias fica dentro da variação entre execuções.
- **Custo do Redis:** ele vira uma dependência a mais no caminho da venda. Se o Redis cair, as reservas falham, e um lock que vence (5 s) antes do fim da transação deixaria de proteger o assento. Por isso a estratégia padrão continua a `conditional`, que não depende de nada além do banco. Os números vão para o ADR-001.

**Defeito encontrado pelo experimento:** a primeira execução, ainda com uma verificação mais simples, acusou reservas sobrepostas em todas as estratégias. A causa estava no código de Reservas, e não nas estratégias:

- **O defeito:** o prazo do assento era gravado a partir do `Date` do JavaScript, com milissegundos, enquanto o prazo da reserva ficava com microssegundos no Postgres. O assento vencia até 1 ms antes da reserva.
- **O risco:** nesse intervalo, outra pessoa podia pegá-lo. Se a primeira reserva pagasse justamente ali, seria confirmada sem assento.
- **A correção:** o prazo passou a ser truncado em milissegundos no próprio `INSERT`, e um teste de integração garante que reserva e assento vencem no mesmo instante.
- **A sobreposição restante:** uma única ocorrência no `for_update` na segunda execução era um falso positivo da verificação simples. Ela comparava o início da transação, que pode esperar na fila de locks, e não o momento real da troca. Por isso a verificação passou a usar o trigger.

## Tracing distribuído

**Onde:** `packages/service-kit/src/otel.ts` e `tracing.ts`, com o Jaeger no Compose (http://localhost:16686).

- **Ativação:** os serviços sobem com `node --import @cineseat/service-kit/otel`. Sem `OTEL_EXPORTER_OTLP_ENDPOINT`, nada é ativado. No Compose, o endpoint aponta para o Jaeger.
- **O que é instrumentado:**
  - HTTP de entrada, com o span nomeado pela rota;
  - `fetch` e o proxy do gateway, ambos via undici;
  - Postgres e Redis.
- **RabbitMQ:** o `AmqpClient` cria os spans de publicação e consumo e leva o `traceparent` nos cabeçalhos da mensagem.
- **Outbox:** grava o contexto do trace junto com o evento (migração `002_outbox_trace_context.sql`), e o publicador publica dentro desse contexto. Sem isso, o trace terminaria na resposta HTTP.

**Evidência:** uma compra feita pelo smoke test gerou um único trace com 28 spans nos 5 serviços:

| Tempo | Serviço | Span |
|---|---|---|
| 0 ms | gateway | `POST /api/reservations/*` (35 ms) |
| 3 ms | reservations | `POST /reservations/:id/pay` (30 ms) |
| 16 ms | payment | `POST /payments` (8 ms) |
| 252 ms | reservations | `publish reservation.confirmed`, feito pelo publicador do Outbox |
| 254 ms | catalog | `process reservation.confirmed`, que invalida o cache |
| 255 ms | notifications | `process reservation.confirmed` (63 ms), que envia o e-mail |

Os outros 22 spans são consultas ao Postgres e chamadas ao Redis. Os 250 ms entre o pagamento e a publicação são o intervalo de polling do Outbox (200 ms).

**Testes automatizados nesta fase:** 39 testes unitários e 88 de integração. A suíte de integração passou cinco vezes seguidas, depois de duas correções:

- **Teste do publicador do Outbox:** era intermitente, porque esperava um tempo fixo pela fila. Agora espera a fila ser criada.
- **Teste de SSE do Catálogo:** falhou uma única vez numa das execuções e não se repetiu.

**Não medido:** o custo do tracing na latência. Os critérios 1 a 6, os testes P1 a P3 e a primeira execução do E1 rodaram sem tracing. A segunda e a terceira execuções do E1 e o Canary rodaram com tracing ligado, que agora é o padrão do Compose. Por isso, as latências desses dois grupos não devem ser comparadas entre si.

## Supply chain

**Onde:** job `publish` do `.github/workflows/ci.yml` e `scripts/verify-images.sh`.

**Fluxo:** o job só roda em push na `main`, depois que os 5 jobs do CI passam. Para cada um dos 5 serviços, ele:

1. publica a imagem em `ghcr.io/evertonllarena/cineseat-<serviço>`, com as tags `sha-<commit>` e `latest`;
2. gera o SBOM em CycloneDX com o Trivy;
3. assina a imagem com Cosign em modo keyless, pela identidade OIDC do GitHub, sem chave guardada;
4. anexa o SBOM como atestado assinado.

`scripts/verify-images.sh` confere a assinatura e o atestado usando só Docker, e exige que a identidade seja a do workflow de CI na `main`.

**Validado localmente:**

- `actionlint` sem erros.
- O Semgrep com a configuração do CI está limpo. A primeira versão usava um workflow separado, disparado por `workflow_run`, e foi bloqueada pela regra `workflow-run-target-code-checkout`. Em vez de silenciar o alerta, a publicação virou um job do próprio CI.
- Trivy sem achados HIGH ou CRITICAL, no repositório e na imagem.

**Publicação na `main` (commit `aa5bb37`, 02/12/2026):**

- **Primeira tentativa:** 4 das 5 imagens foram publicadas. Na do catalog, todas as camadas subiram, mas o GHCR recusou o manifesto (`error from registry: denied`).
- **Segunda tentativa:** só o job do catalog rodou de novo, sem nenhuma mudança, e passou. A falha foi transitória.
- **Causa provável:** os 5 jobs da matriz enviam as mesmas camadas base ao mesmo tempo.
- **Correção:** desde então, o push é repetido até 3 vezes, com 15 s de intervalo, e a matriz publica no máximo 2 imagens por vez.

**Verificação com `scripts/verify-images.sh sha-aa5bb37`:**

| Imagem | Assinatura | SBOM atestado |
|---|---|---|
| `ghcr.io/evertonllarena/cineseat-gateway` | Do `ci.yml` na `main` | CycloneDX, 178 componentes |
| `ghcr.io/evertonllarena/cineseat-catalog` | Do `ci.yml` na `main` | CycloneDX, 178 componentes |
| `ghcr.io/evertonllarena/cineseat-reservations` | Do `ci.yml` na `main` | CycloneDX, 178 componentes |
| `ghcr.io/evertonllarena/cineseat-payment` | Do `ci.yml` na `main` | CycloneDX, 178 componentes |
| `ghcr.io/evertonllarena/cineseat-notifications` | Do `ci.yml` na `main` | CycloneDX, 178 componentes |

As 5 imagens compartilham a mesma árvore de dependências, por isso o SBOM tem o mesmo número de componentes. Uma verificação com outra identidade de workflow foi recusada, como deve ser. Os pacotes nasceram públicos, herdando a visibilidade do repositório, então qualquer pessoa pode verificá-los.

## Canary

**Scripts:** `tests/resilience/canary.sh`. O perfil `canary` do Compose sobe `reservations-canary`, uma segunda versão de Reservas com `RELEASE=canary` e o mesmo banco.

**Como funciona:**

- **Divisão:** o gateway manda `CANARY_WEIGHT` por cento do tráfego de `/api/reservations` para essa versão. O peso muda em tempo de execução, por `PUT /api/admin/canary`, só para administradores.
- **Métrica:** o gateway conta as respostas por versão em `gateway_reservations_responses_total{release, code_class}`.
- **Análise:** o script compara a taxa de 5xx das duas versões a cada 5 s e zera o peso quando a canary fica 5 pontos percentuais acima da estável, com pelo menos 10 requisições na janela.
- **Versão com defeito:** é simulada com `FAULT_ERROR_RATE`, que faz o serviço responder 500 de propósito numa fração das requisições, exceto `/health` e `/metrics`.

| Fase | Peso | Requisições (estável / canary) | 5xx da canary | Resultado |
|---|---|---|---|---|
| A. Canary saudável | 20% | 248 / 52 | 0 | Peso mantido; 150 compras confirmadas |
| B. Canary com 30% de erros | 20% | 280 / 20 | 4 | Rollback na segunda janela, 10 s depois de o peso subir, com 36% de 5xx na canary contra 0% na estável |
| Depois do rollback | 0% | 50 compras novas | — | 0 requisições para a canary |

Nas duas fases, a invariante da SAGA passou. As 4 compras que falharam na canary venceram e foram liberadas.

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
./tests/resilience/criterion3-saga.sh          # cerca de 15 min: 4 rodadas de 250 compras
./tests/resilience/criterion4-release.sh
./tests/resilience/criterion5-breaker.sh
./tests/load/criterion6-idempotency.sh
./tests/resilience/p1-broker-down.sh
./tests/resilience/p2-dlq.sh
./tests/resilience/p3-gateway.sh
./tests/resilience/saga-invariant.sh           # só a verificação, a qualquer momento
./tests/load/e1-lock-strategies.sh             # cerca de 10 min: as três estratégias
./tests/resilience/canary.sh
./scripts/verify-images.sh                     # imagens publicadas no GHCR (tag latest por padrão)
```

Cada script sobe o ambiente no perfil de que precisa (réplicas, cache, prazos), apaga os dados de teste e confere o resultado no banco, nas métricas ou no Mailpit. O resumo do k6 fica em `tests/results/`, que não é versionado. Para usar outro projeto do Compose, defina `COMPOSE_PROJECT_NAME`.

**Atenção:** os scripts apagam reservas e cobranças. Não os rode num ambiente com dados que precisam ser mantidos.

## Limitações

- **Uma única máquina:** carga, sistema e observação disputam CPU e memória. As latências servem para comparar cenários entre si, não para prever produção.
- **Rede local:** sem latência de rede real entre os serviços.
- **Carga do critério 2:** com a pausa entre leituras, 200 VUs geram cerca de 200 leituras por segundo. É uma carga de navegação realista, mas não mostra o ponto de saturação.
