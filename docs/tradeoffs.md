# Trade-offs

Os principais trade-offs do CineSeat em um só lugar: o que se ganha, o que se aceita em troca e a evidência medida. Cada linha aponta para a decisão que a justifica.

## Consistência e disponibilidade

| Decisão | Ganho | Custo aceito | Evidência |
|---|---|---|---|
| Estado do assento só em Reservas, decidido no PostgreSQL ([ADR-001](adr/ADR-001-seat-source-of-truth.md)) | Venda única garantida pelo banco, sem depender do Redis | O banco de Reservas é ponto único de falha da escrita: sem ele, não se vende | Critério 1: 1 sucesso em 1.000 tentativas com 3 réplicas |
| Atualização condicional em vez de lock no Redis (E1) | Nenhuma dependência a mais no caminho da venda | Cerca de 20% menos vazão sob disputa contínua | E1: 640 contra 774 req/s; as três estratégias corretas |
| Mapa de assentos com consistência eventual ([ADR-007](adr/ADR-007-sse-live-seat-map.md)) | Leitura rápida e barata | O mapa pode mostrar um assento já ocupado; a tentativa recebe 409 | Critério 2: p95 de 7,6 ms com cache |
| Um PostgreSQL com um banco lógico por serviço | Poupa recursos na máquina de desenvolvimento | O isolamento é lógico; a instância é um ponto único de falha do ambiente | — |

## Compra e pagamento

| Decisão | Ganho | Custo aceito | Evidência |
|---|---|---|---|
| SAGA orquestrada em Reservas ([ADR-002](adr/ADR-002-orchestrated-saga.md)) | O fluxo e a recuperação ficam num só lugar | Reservas concentra responsabilidade e depende do contrato de Pagamento | Critério 3: 1.000 compras, 0 inconsistências |
| Timeout não é falha | Nenhuma cobrança aprovada fica sem assento | O cliente espera até 60 s pela resolução de um pagamento sem resposta | Critério 3: 26 cobranças aprovadas depois do timeout foram confirmadas |
| Pagamento síncrono com Circuit Breaker por réplica ([ADR-003](adr/ADR-003-sync-payment-async-events.md)) | Resposta imediata ao cliente e queda rápida | Com tráfego baixo, o circuito não abre; no meio-aberto, pedidos simultâneos recebem 503 | Critério 5: 503 em 5,8 ms (p95) depois de abrir |

## Eventos e mensageria

| Decisão | Ganho | Custo aceito | Evidência |
|---|---|---|---|
| Outbox por polling ([ADR-004](adr/ADR-004-outbox-polling.md)) | Nenhum evento perdido, mesmo com o broker fora | Até um intervalo de atraso (200 ms) e carga de polling no banco | P1: 106 compras com o broker parado e 480 de 480 eventos publicados depois |
| Entrega pelo menos uma vez, com consumidor idempotente | Simplicidade no publicador | Cada consumidor guarda os eventos processados | P2: a entrega duplicada não gerou segundo e-mail |
| Retry com filas de TTL e DLQ ([ADR-006](adr/ADR-006-retry-dlq-topology.md)) | Falhas temporárias se resolvem sozinhas; as permanentes ficam isoladas | Uma fila por atraso; o reprocessamento da DLQ é manual | P2: retry, DLQ depois de 3 tentativas e replay |
| SSE com uma fila exclusiva por instância do Catálogo ([ADR-007](adr/ADR-007-sse-live-seat-map.md)) | Mudanças chegam ao navegador em cerca de 100 ms, por HTTP comum | Uma conexão aberta por navegador; uma fila por instância | Teste no navegador: 104 ms entre dois navegadores |

## Segurança

| Decisão | Ganho | Custo aceito | Evidência |
|---|---|---|---|
| JWT RS256 com chaves geradas no start e JWKS ([ADR-005](adr/ADR-005-gateway-auth.md)) | Os serviços validam tokens sem poder emiti-los, e não há segredo guardado | Reiniciar o gateway invalida todos os tokens; não há revogação antes da expiração (1 h) | P3: tokens alterados, sem assinatura e vencidos recebem 401 |
| Rate limit que deixa passar se o Redis cair | O Redis não vira dependência da disponibilidade | Durante a queda do Redis, não há limite | P3: 429 por usuário e por IP com o Redis no ar |
| Só o gateway publicado | Superfície de ataque mínima | A operação usa as rotas de admin do gateway | P3: nenhuma porta interna acessível do host |

## Operação e entrega

| Decisão | Ganho | Custo aceito | Evidência |
|---|---|---|---|
| Tracing ligado por padrão no Compose | A SAGA aparece como um único trace | Custo de latência não medido; um contêiner a mais | Um trace de 28 spans nos 5 serviços |
| Canary por peso no gateway, com análise externa | Rollback em segundos, sem reiniciar nada | O peso fica na memória do gateway: com várias instâncias, cada uma teria o seu | Canary com defeito revertido em 10 s, com 4 requisições falhas |
| Imagens assinadas keyless com SBOM atestado | Nenhuma chave a proteger; qualquer um verifica a origem | Depende do Sigstore e do OIDC do GitHub; publicação mais lenta | 5 imagens verificadas com `verify-images.sh` |
| Docker Compose em vez de Kubernetes | Ambiente inteiro numa máquina, com `--scale` para réplicas | Sem orquestração, auto-recuperação ou rede de produção | Todos os testes rodaram numa única máquina |

## Limites dos próprios testes

Os números vêm de uma única máquina, com o sistema, o k6 e a observação disputando recursos. Eles servem para comparar cenários e para mostrar que os critérios se sustentam, não para prever capacidade de produção. Os detalhes estão em [docs/results.md](results.md).
